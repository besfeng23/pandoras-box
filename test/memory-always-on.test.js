"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

const { getAllTools } = require("../dist/runtime/tool-catalog.js");
const { getToolManifest } = require("../dist/runtime/tool-manifest.js");
const {
    executeMemoryPulse,
    shouldAutoFeedCompletedPlan,
    sanitizeAutoFeedPayload,
    sanitizeUpstreamError,
    getLastAutoFeedDiagnostic,
    feedCompletedPlanToAlwaysOn,
} = require("../dist/tools/memory-always-on.js");

const MOCK_SUPABASE = {
    accounts: [
        {
            id: "pandoras-box-memory",
            token: "synthetic-management-token",
            allowedProjectRefs: ["*"],
        },
    ],
};

test("memory.pulse is registered as a read-only capability tool", () => {
    assert.ok(getAllTools().includes("memory.pulse"));
    const manifest = getToolManifest("memory.pulse");
    assert.equal(manifest.provider, "memory");
    assert.equal(manifest.risk, "read");
    assert.equal(manifest.mutation, false);
    assert.deepEqual(manifest.requiredProviderScopes, ["memory:read"]);
});

test("memory.pulse queries Tokyo always_on_pulse_v1 in read_only mode", async () => {
    let sent = null;
    const pulse = await executeMemoryPulse(
        { projectKey: "memory", findingsLimit: 5, inboxLimit: 3 },
        {
            baseUrl: "https://pandorasbox-memory.vercel.app",
            oidcToken: "o".repeat(64),
            allowedNamespaces: ["real_life"],
            grantedScopes: ["memory:read"],
            supabase: MOCK_SUPABASE,
        },
        async (url, init) => {
            sent = { url: String(url), body: JSON.parse(init.body) };
            return new Response(JSON.stringify([{
                pulse: {
                    ok: true,
                    schema_version: "memory.always-on-pulse.v1",
                    overall_status: "healthy",
                    open_findings: [],
                    open_incidents: [],
                },
            }]), { status: 200, headers: { "content-type": "application/json" } });
        },
    );
    assert.equal(pulse.ok, true);
    assert.equal(pulse.overall_status, "healthy");
    assert.equal(sent.url, "https://api.supabase.com/v1/projects/xyefkykwuppbweabvvmk/database/query");
    assert.equal(sent.body.read_only, true);
    assert.match(sent.body.query, /always_on_pulse_v1\('memory', 'real_life', 5, 3\)/);
});

test("memory.pulse preserves sanitized upstream SQL errors and redacts tokens", async () => {
    const fakePat = "sbp_" + "a".repeat(24);
    await assert.rejects(
        () => executeMemoryPulse(
            { projectKey: "memory" },
            {
                baseUrl: "https://pandorasbox-memory.vercel.app",
                oidcToken: "o".repeat(64),
                allowedNamespaces: ["real_life"],
                grantedScopes: ["memory:read"],
                supabase: MOCK_SUPABASE,
            },
            async () => new Response(JSON.stringify({
                code: "42501",
                message: `permission denied for function always_on_pulse_v1 token ${fakePat}`,
            }), { status: 400, headers: { "content-type": "application/json" } }),
        ),
        (error) => {
            assert.equal(error.status, 400);
            assert.equal(error.code, "always_on_query_failed");
            assert.equal(error.upstreamStatus, 400);
            assert.equal(error.upstreamCode, "42501");
            assert.match(error.upstreamMessage, /permission denied for function always_on_pulse_v1/);
            assert.equal(error.upstreamMessage.includes(fakePat), false);
            assert.equal(error.message.includes(fakePat), false);
            assert.equal(error.failure.upstreamCode, "42501");
            assert.equal(error.failure.upstreamStatus, 400);
            return true;
        },
    );

    const truncated = sanitizeUpstreamError(400, "x".repeat(300));
    assert.equal(truncated.upstreamStatus, 400);
    assert.ok(truncated.upstreamMessage.length <= 200);
});

test("auto-feed skips read-only and self-referential Always-On queries", () => {
    assert.equal(shouldAutoFeedCompletedPlan("github.write-repository-api", { owner: "besfeng23", repo: "Memory" }), true);
    assert.equal(shouldAutoFeedCompletedPlan("supabase.write-project-api", { body: { read_only: true, query: "SELECT 1" } }), false);
    assert.equal(shouldAutoFeedCompletedPlan("supabase.write-project-api", { body: { read_only: false, query: "SELECT pandora_memory_native.always_on_enqueue_event_v1(...)" } }), false);
    assert.equal(shouldAutoFeedCompletedPlan("supabase.database-query", { readOnly: true, sql: "SELECT 1" }), false);
});

test("auto-feed strips secrets, fails open, and records sanitized skip diagnostics", async () => {
    const fakeGh = "ghp_" + "z".repeat(24);
    const payload = sanitizeAutoFeedPayload({
        planId: "11111111-1111-4111-8111-111111111111",
        tool: "github.write-repository-api",
        risk: "write",
        durationMs: 420,
        outcomeType: "object",
        args: {
            owner: "besfeng23",
            repo: "Memory",
            method: "PATCH",
            pathSegments: ["git", "refs", "heads", "main"],
            body: { secret: fakeGh },
        },
    });
    assert.equal(payload.target_project_key, "memory");
    assert.equal(payload.target_repo, "besfeng23/Memory");
    assert.equal(JSON.stringify(payload).includes(fakeGh), false);

    const failedOpen = await feedCompletedPlanToAlwaysOn(
        {
            planId: "11111111-1111-4111-8111-111111111111",
            tool: "github.write-repository-api",
            args: { owner: "besfeng23", repo: "Memory" },
        },
        {
            force: true,
            supabase: MOCK_SUPABASE,
            fetchFn: async () => new Response(JSON.stringify({
                code: "42501",
                message: "permission denied for function always_on_enqueue_event_v1",
            }), { status: 400, headers: { "content-type": "application/json" } }),
        },
    );
    assert.equal(failedOpen.skipped, true);
    assert.equal(failedOpen.reason, "always_on_query_failed");
    assert.equal(failedOpen.upstreamStatus, 400);
    assert.equal(failedOpen.upstreamCode, "42501");

    const diag = getLastAutoFeedDiagnostic();
    assert.equal(diag.status, "skipped");
    assert.equal(diag.planId, "11111111-1111-4111-8111-111111111111");
    assert.equal(diag.upstreamCode, "42501");
});
