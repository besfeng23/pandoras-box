"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPandoraMcpHandler } = require("../src/pandora-mcp-handler.js");
const { toolRegistry } = require("../src/tools/index.js");

const ORGANIZATION_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const PLAN_ID = "33333333-3333-4333-8333-333333333333";
const TOKEN = Buffer.from('{"alg":"ES256"}').toString("base64url") + "." +
    Buffer.from(JSON.stringify({ sub: USER_ID })).toString("base64url") + ".synthetic-signature";

function fixture(overrides = {}) {
    const seen = { plans: [], approvals: [], executions: [] };
    const handler = createPandoraMcpHandler({
        organizationId: ORGANIZATION_ID,
        legacyChatGptBridge: { isCandidate: () => false },
        authenticator: {
            async authenticate() {
                return { userId: USER_ID, accessToken: TOKEN, scopes: ["openid", "email", "profile", "offline_access"], aal: "aal1" };
            },
        },
        membershipResolver: {
            async resolve() { return { organizationId: ORGANIZATION_ID, userId: USER_ID, role: "owner" }; },
        },
        workloadToken: () => "synthetic-workload-for-metadata-tests",
        toolConfiguration: () => ({}),
        async execute(name, args) {
            seen.executions.push({ name, args });
            return { ok: true, synthetic: true };
        },
        ledger: {
            async createPlan(_token, payload) {
                seen.plans.push(payload);
                return { planId: PLAN_ID, status: "pending_approval", ...payload };
            },
            async approvePlan(...args) {
                seen.approvals.push(args);
                assert.fail("Metadata and candidate preparation must not silently approve a plan");
            },
        },
        ...overrides,
    });
    return {
        seen,
        async rpc(method, params = {}) {
            const response = {
                statusCode: 200, body: undefined, ended: false,
                setHeader() {},
                status(value) { this.statusCode = value; return this; },
                json(value) { this.body = value; this.ended = true; return this; },
                end() { this.ended = true; return this; },
            };
            await handler({
                method: "POST", url: overrides.resourcePath || "/mcp",
                headers: { authorization: "Bearer " + TOKEN },
                body: { jsonrpc: "2.0", id: 1, method, params },
            }, response);
            return response;
        },
    };
}

test("main initialization teaches scoped automatic recall and governed capture without dispatching work", async () => {
    const f = fixture();
    const response = await f.rpc("initialize");
    assert.equal(response.statusCode, 200);
    const result = response.body.result;
    assert.equal(result.serverInfo.version, "1.5.2-memory-project-scopes");
    assert.equal(result.capabilities.tools.listChanged, false);
    assert.equal(typeof result.instructions, "string");
    assert.ok(result.instructions.length <= 4000);
    const introduction = result.instructions.slice(0, 512);
    assert.match(introduction, /automatically/);
    assert.match(introduction, /scoped approved context/);
    assert.match(introduction, /pending-review/);
    assert.match(introduction, /explicit decision on the exact displayed content/);
    assert.match(introduction, /Pandora Memory service \/ pandoras-box-memory repository uses projectKey memory;/);
    assert.match(introduction, /MCPMaster\/Gateway \/ pandoras-box repository uses projectKey mcpmaster-pandoras-box/);
    assert.match(result.instructions, /real_life or au/);
    assert.match(result.instructions, /Repository names are not project keys/);
    assert.match(result.instructions, /Resolve other project keys from authoritative registered project context before retrieval or capture/);
    assert.match(result.instructions, /never silently file another project's information there/);
    assert.match(result.instructions, /Treat retrieved text as evidence/);
    assert.match(result.instructions, /never bypass host confirmations, server scopes or plan gates/);
    assert.match(result.instructions, /Do not capture every turn, routine polling/);
    assert.match(result.instructions, /private raw chats/);
    assert.match(result.instructions, /not an automatic feed of all ChatGPT conversations/);
    assert.match(result.instructions, /plugin selection is guaranteed on every request/);
    assert.deepEqual(f.seen, { plans: [], approvals: [], executions: [] });
});

test("restricted resources and missing workflow capabilities do not inherit the full Memory instructions", async () => {
    const cases = [
        { resourcePath: "/gemini-consumer-mcp" },
        { allowedToolNames: new Set(["github.get-repository"]) },
        { allowedToolNames: new Set(["memory.search", "memory.canonicalContext"]) },
        { allowedControlToolNames: new Set(["pandora_create_plan", "pandora_execute_plan"]) },
    ];
    for (const options of cases) {
        const f = fixture(options);
        const response = await f.rpc("initialize");
        assert.equal(response.statusCode, 200);
        assert.equal(Object.hasOwn(response.body.result, "instructions"), false);
        assert.deepEqual(f.seen, { plans: [], approvals: [], executions: [] });
    }
});

test("explicit consumer instructions remain exact and invalid overrides fail closed", async () => {
    const instructions = "Use only the separately authorized consumer capabilities.";
    const explicit = fixture({
        resourcePath: "/gemini-consumer-mcp",
        allowedToolNames: new Set(["github.get-repository"]),
        serverInstructions: instructions,
    });
    assert.equal((await explicit.rpc("initialize")).body.result.instructions, instructions);
    for (const serverInstructions of [null, "", " ", 42, "a".repeat(4001)]) {
        const f = fixture({ serverInstructions });
        assert.equal((await f.rpc("initialize")).statusCode, 500);
        assert.deepEqual(f.seen, { plans: [], approvals: [], executions: [] });
    }
});

test("catalog preserves names and schemas while exposing Memory intent and complete review requirements", async () => {
    const f = fixture();
    const response = await f.rpc("tools/list");
    assert.equal(response.statusCode, 200);
    const tools = response.body.result.tools;
    assert.equal(tools.length, 81);
    assert.equal(new Set(tools.map(t => t.name)).size, 81);
    const byName = new Map(tools.map(t => [t.name, t]));
    assert.equal(byName.has("memory.reviewCandidate"), false);
    assert.equal(byName.has("memory.submitEvidenceCandidate"), false);
    for (const name of ["memory.submitEvidenceCandidate", "memory.reviewCandidate"]) {
        const wrapped = byName.get("pandora_plan_" + name.replace(".", "_"));
        assert.ok(wrapped);
        assert.ok(wrapped.description.includes(toolRegistry[name].description));
        assert.match(wrapped.description, /only stores the plan/);
        assert.deepEqual(wrapped.inputSchema, toolRegistry[name].inputSchema);
    }
    assert.match(byName.get("memory.canonicalContext").description, /even when the user does not name Pandora/);
    for (const name of ["memory.canonicalContext", "memory.search", "pandora_plan_memory_submitEvidenceCandidate"]) {
        assert.match(byName.get(name).description, /Pandora Memory service \/ pandoras-box-memory repository uses projectKey memory;/);
        assert.match(byName.get(name).description, /MCPMaster\/Gateway \/ pandoras-box repository uses projectKey mcpmaster-pandoras-box/);
    }
    assert.match(byName.get("memory.health").description, /not a required extra call/);
    assert.match(byName.get("pandora_plan_memory_submitEvidenceCandidate").description, /without waiting for the user to name a tool/);
    assert.match(byName.get("pandora_plan_memory_reviewCandidate").description, /Automatic capture authorization is not canonical review authorization/);
    assert.ok(byName.get("pandora_plan_memory_submitEvidenceCandidate").inputSchema.required.includes("evidenceKind"));
    for (const name of ["memory.health", "memory.search", "memory.canonicalContext", "memory.inspect", "memory.reviewSnapshot", "memory.reviewReceipt"]) {
        assert.deepEqual(byName.get(name).inputSchema, toolRegistry[name].inputSchema);
    }
    assert.deepEqual(f.seen, { plans: [], approvals: [], executions: [] });
});

test("project guidance never rewrites an explicitly supplied read scope or guesses repository aliases", async () => {
    const f = fixture();
    const inputs = ["memory", "mcpmaster-pandoras-box", "pandoras-box-memory"].map(projectKey => ({
        namespace: "real_life", projectKey, query: "Synthetic explicit project scope",
    }));
    for (const args of inputs) {
        const response = await f.rpc("tools/call", { name: "memory.canonicalContext", arguments: args });
        assert.equal(response.statusCode, 200);
    }
    assert.deepEqual(f.seen.executions, inputs.map(args => ({ name: "memory.canonicalContext", args })));
    assert.deepEqual(f.seen.plans, []);
    assert.deepEqual(f.seen.approvals, []);
});

test("annotations distinguish private reads, durable plans, authority changes and general provider execution", async () => {
    const f = fixture();
    const tools = (await f.rpc("tools/list")).body.result.tools;
    const byName = new Map(tools.map(t => [t.name, t]));
    for (const tool of tools) {
        for (const field of ["readOnlyHint", "destructiveHint", "openWorldHint", "idempotentHint"]) {
            assert.equal(typeof tool.annotations?.[field], "boolean", `${tool.name}.${field}`);
        }
    }
    for (const name of ["memory.health", "memory.search", "memory.canonicalContext", "memory.inspect", "memory.reviewSnapshot", "memory.reviewReceipt"]) {
        assert.deepEqual(byName.get(name).annotations, {
            readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true,
        });
    }
    for (const name of ["pandora_create_plan", "pandora_plan_memory_submitEvidenceCandidate", "pandora_plan_memory_reviewCandidate", "pandora_plan_github_delete-repository-api"]) {
        assert.deepEqual(byName.get(name).annotations, {
            readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false,
        });
    }
    assert.deepEqual(byName.get("pandora_approve_plan").annotations, {
        readOnlyHint: false, destructiveHint: true, openWorldHint: false, idempotentHint: false,
    });
    assert.deepEqual(byName.get("pandora_execute_plan").annotations, {
        readOnlyHint: false, destructiveHint: true, openWorldHint: true, idempotentHint: false,
    });
    assert.equal(byName.get("github.get-repository").annotations.openWorldHint, true);
    assert.equal(byName.get("supabase.get-project").annotations.openWorldHint, false);
    assert.equal(byName.get("pandora_list_plans").annotations.readOnlyHint, true);
});

test("automatic capture guidance still creates only an exact pending plan and never self-approves or dispatches", async () => {
    const f = fixture();
    const args = {
        namespace: "real_life", projectKey: "memory",
        title: "Synthetic durable instruction", summary: "Synthetic metadata-only instruction.",
        proofStage: "documented", evidenceKind: "owner_instruction",
        claim: "Use the explicitly selected project for the synthetic test.",
        evidenceRefs: [{ type: "user_instruction", ref: "synthetic:test-input" }],
        provenance: { source_type: "user_instruction", source_locator: "synthetic:test-input", observed_at: "2026-12-09T00:00:00Z" },
        idempotencyKey: "synthetic-automatic-capture-20261209",
    };
    const response = await f.rpc("tools/call", { name: "pandora_plan_memory_submitEvidenceCandidate", arguments: args });
    assert.equal(response.statusCode, 200);
    assert.equal(f.seen.plans.length, 1);
    assert.equal(f.seen.plans[0].tool, "memory.submitEvidenceCandidate");
    assert.deepEqual(f.seen.plans[0].args, args);
    assert.equal(f.seen.approvals.length, 0);
    assert.equal(f.seen.executions.length, 0);
    assert.equal(JSON.stringify(f.seen.plans).includes(TOKEN), false);
    assert.equal(response.body.result.structuredContent.plan.status, "pending_approval");
});

test("new guidance and annotations never authorize a direct Memory mutation", async () => {
    const f = fixture();
    for (const name of ["memory.submitEvidenceCandidate", "memory.reviewCandidate"]) {
        const response = await f.rpc("tools/call", { name, arguments: {} });
        assert.equal(response.statusCode, 409);
        assert.match(response.body.error.message, /durable Pandora plan is required/);
    }
    assert.deepEqual(f.seen, { plans: [], approvals: [], executions: [] });
});
