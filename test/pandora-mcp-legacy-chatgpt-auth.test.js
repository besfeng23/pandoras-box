"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createPandoraMcpHandler } = require("../dist/pandora-mcp-handler.js");
const {
    createPandoraLegacyChatGptBridge,
    legacyChatGptMembership,
} = require("../dist/runtime/pandora-legacy-chatgpt-auth.js");

// Synthetic subjects; the owner binding is held only in the auth database.
const LEGACY_SUBJECT = "20fde65e-4bf9-4013-98b5-aa00cce17418";
const CANONICAL_SUBJECT = "97f11428-d8d7-42a3-a6c5-3cd19ae5e26d";
const ORGANIZATION_ID = "2270b266-59da-4c39-bfd9-9f8d08352af0";
const LEGACY_ISSUER = "https://jcyqixttuebxqqfkjonq.supabase.co/auth/v1";
const MODERN_ISSUER = "https://ezevdupejriywcwqaskl.supabase.co/auth/v1";
const LEGACY_CLIENT = "e96182a8-4253-4ecb-b380-2521b17556d1";
const WORKLOAD_TOKEN = "server-issued-production-workload-test-token";
const BRIDGE_URL = "https://ezevdupejriywcwqaskl.supabase.co/functions/v1/pandora-mcp-legacy-auth";

function jwt(claims = {}) {
    const header = Buffer.from(JSON.stringify({ alg: "ES256", typ: "JWT", kid: "fixture" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({
        iss: LEGACY_ISSUER,
        sub: LEGACY_SUBJECT,
        client_id: LEGACY_CLIENT,
        ...claims,
    })).toString("base64url");
    return `${header}.${payload}.unverified-fixture-signature`;
}

function bridgeRecord(overrides = {}) {
    return {
        authentication: "legacy_chatgpt_migration",
        userId: CANONICAL_SUBJECT,
        organizationId: ORGANIZATION_ID,
        role: "owner",
        legacySubject: LEGACY_SUBJECT,
        legacyClientId: LEGACY_CLIENT,
        scopes: ["openid", "email", "profile"],
        scopeClaimsPresent: true,
        aal: "aal1",
        ...overrides,
    };
}

const context = {
    organizationId: ORGANIZATION_ID,
    workloadToken: async () => WORKLOAD_TOKEN,
};

function successfulBridge(record = bridgeRecord(), observe = () => {}) {
    return createPandoraLegacyChatGptBridge({
        enabled: true,
        async fetchFn(url, options) {
            observe(url, options);
            return Response.json(record);
        },
    });
}

function recorder() {
    return {
        statusCode: 200,
        headers: {},
        body: undefined,
        ended: false,
        setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
        status(value) { this.statusCode = value; return this; },
        json(value) { this.body = value; this.ended = true; return this; },
        end() { this.ended = true; return this; },
    };
}

function handler(overrides = {}) {
    return createPandoraMcpHandler({
        organizationId: ORGANIZATION_ID,
        legacyChatGptBridge: successfulBridge(),
        authenticator: { async authenticate() { throw Object.assign(new Error("Modern bearer rejected"), { status: 401 }); } },
        membershipResolver: { async resolve() { throw new Error("Legacy bearer must not query modern membership RLS"); } },
        ledger: { async listPlans() { return []; } },
        workloadToken: async () => WORKLOAD_TOKEN,
        ...overrides,
    });
}

async function invoke(mcp, name, options = {}) {
    const response = recorder();
    const { authorization = `Bearer ${jwt()}`, args = {}, request = {} } = options;
    await mcp({
        method: "POST",
        url: "/mcp",
        headers: { authorization },
        body: name
            ? { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }
            : { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
        ...request,
    }, response);
    return response;
}

test("legacy bridge is default off and routes only the exact former issuer and client", async () => {
    const token = `Bearer ${jwt()}`;
    for (const enabled of [undefined, false, "true", 1]) {
        const bridge = createPandoraLegacyChatGptBridge({ enabled });
        assert.equal(bridge.isCandidate(token), false);
        await assert.rejects(bridge.authenticate(token, context), { status: 401 });
    }
    const bridge = successfulBridge();
    assert.equal(bridge.isCandidate(token), true);
    for (const authorization of [
        "Basic abc", "Bearer short", `Bearer ${"a".repeat(8193)}`,
        `Bearer ${jwt({ iss: MODERN_ISSUER })}`,
        `Bearer ${jwt({ iss: `${LEGACY_ISSUER}/` })}`,
        `Bearer ${jwt({ iss: "https://attacker.example/auth/v1" })}`,
        `Bearer ${jwt({ client_id: "unknown-client" })}`,
        `Bearer ${jwt({ sub: "not-a-subject" })}`,
        `Bearer ${jwt({ sub: undefined })}`,
    ]) assert.equal(bridge.isCandidate(authorization), false, authorization.slice(0, 24));
});

test("bridge uses only fixed TLS endpoint and production workload with legacy bearer in separate header", async () => {
    const token = jwt({ scope: "openid email profile" });
    let requests = 0;
    const bridge = successfulBridge(bridgeRecord(), (url, options) => {
        requests += 1;
        assert.equal(url, BRIDGE_URL);
        assert.equal(options.method, "POST");
        assert.equal(options.redirect, "error");
        assert.equal(options.cache, "no-store");
        assert.equal(options.body, "{}");
        assert.equal(options.headers.authorization, `Bearer ${WORKLOAD_TOKEN}`);
        assert.equal(options.headers["x-pandora-legacy-authorization"], `Bearer ${token}`);
    });
    const identity = await bridge.authenticate(`Bearer ${token}`, context);
    assert.equal(requests, 1);
    assert.equal(identity.userId, CANONICAL_SUBJECT);
    assert.deepEqual(identity.scopes, ["openid", "email", "profile"]);
    assert.deepEqual(legacyChatGptMembership(identity), {
        userId: CANONICAL_SUBJECT, organizationId: ORGANIZATION_ID, role: "owner",
    });
    assert.equal(legacyChatGptMembership({ ...identity }), undefined);
    assert.equal(legacyChatGptMembership(bridgeRecord()), undefined);
    assert.equal(Object.isFrozen(identity), true);
    assert.equal(Object.isFrozen(identity.scopes), true);
    assert.equal(JSON.stringify(identity).includes(token), false);
});

test("unverified routing claims alone never authorize a legacy identity", async () => {
    for (const status of [401, 403, 429, 500]) {
        const bridge = createPandoraLegacyChatGptBridge({
            enabled: true,
            fetchFn: async () => Response.json({ secret: "upstream-detail-must-not-escape" }, { status }),
        });
        await assert.rejects(bridge.authenticate(`Bearer ${jwt({ scope: "openid pandora:*" })}`, context), (error) => {
            assert.equal(error.status, status < 429 ? status : 503);
            assert.doesNotMatch(error.message, /upstream-detail/);
            return true;
        });
    }
});

test("missing server workload fails before disclosing any legacy bearer", async () => {
    let calls = 0;
    const bridge = successfulBridge(bridgeRecord(), () => { calls += 1; });
    for (const value of [undefined, "", "   ", "injected\nheader"]) {
        await assert.rejects(bridge.authenticate(`Bearer ${jwt()}`, {
            ...context, workloadToken: async () => value,
        }), { status: 503 });
    }
    assert.equal(calls, 0);
});

test("bridge fails closed for mismatched or malformed verification responses", async () => {
    for (const patch of [
        { authentication: "unverified" },
        { legacyClientId: "wrong-client" },
        { legacySubject: CANONICAL_SUBJECT },
        { organizationId: CANONICAL_SUBJECT },
        { userId: "invalid" }, { role: "superadmin" },
        { scopes: "openid email profile" }, { scopes: ["openid", "bad scope"] },
        { scopes: Array(65).fill("openid") },
        { scopeClaimsPresent: "true" }, { aal: "aal3" },
    ]) {
        await assert.rejects(successfulBridge(bridgeRecord(patch)).authenticate(`Bearer ${jwt()}`, context), { status: 503 });
    }
    const huge = createPandoraLegacyChatGptBridge({
        enabled: true, fetchFn: async () => new Response("x".repeat(17000)),
    });
    await assert.rejects(huge.authenticate(`Bearer ${jwt()}`, context), { status: 503 });
    const malformed = createPandoraLegacyChatGptBridge({
        enabled: true, fetchFn: async () => new Response("not json"),
    });
    await assert.rejects(malformed.authenticate(`Bearer ${jwt()}`, context), { status: 503 });
    const offline = createPandoraLegacyChatGptBridge({
        enabled: true, fetchFn: async () => { throw new Error("sensitive-network-detail"); },
    });
    await assert.rejects(offline.authenticate(`Bearer ${jwt()}`, context), (error) => {
        assert.equal(error.status, 503);
        assert.doesNotMatch(error.message, /sensitive-network/);
        return true;
    });
});

test("legacy verification is request scoped and does not cache a revoked binding", async () => {
    let calls = 0;
    const bridge = createPandoraLegacyChatGptBridge({
        enabled: true,
        fetchFn: async () => ++calls === 1 ? Response.json(bridgeRecord()) : new Response(null, { status: 403 }),
    });
    const mcp = handler({ legacyChatGptBridge: bridge });
    assert.equal((await invoke(mcp, "projectos_list_plans")).statusCode, 200);
    assert.equal((await invoke(mcp, "projectos_list_plans")).statusCode, 403);
    assert.equal(calls, 2);
});

test("modern authentication and membership use their original path without legacy retry", async () => {
    let bridgeCalls = 0;
    let membershipCalls = 0;
    let rejectModern = false;
    const modernToken = jwt({ iss: MODERN_ISSUER, client_id: "new-client", sub: CANONICAL_SUBJECT });
    const mcp = handler({
        legacyChatGptBridge: successfulBridge(bridgeRecord(), () => { bridgeCalls += 1; }),
        authenticator: {
            async authenticate(header) {
                assert.equal(header, `Bearer ${modernToken}`);
                if (rejectModern) throw Object.assign(new Error("Modern bearer rejected"), { status: 401 });
                return { userId: CANONICAL_SUBJECT, accessToken: modernToken, scopes: ["openid", "email", "profile"] };
            },
        },
        membershipResolver: {
            async resolve(org, user, token) {
                membershipCalls += 1;
                assert.deepEqual([org, user, token], [ORGANIZATION_ID, CANONICAL_SUBJECT, modernToken]);
                return { organizationId: org, userId: user, role: "owner" };
            },
        },
    });
    assert.equal((await invoke(mcp, "pandora_list_plans", { authorization: `Bearer ${modernToken}` })).statusCode, 200);
    assert.equal((await invoke(mcp, "projectos_list_plans", { authorization: `Bearer ${modernToken}` })).statusCode, 400);
    rejectModern = true;
    assert.equal((await invoke(mcp, undefined, { authorization: `Bearer ${modernToken}` })).statusCode, 401);
    assert.equal(membershipCalls, 2);
    assert.equal(bridgeCalls, 0);
});

test("Gemini consumer resource never inherits the legacy issuer or cached aliases", async () => {
    let calls = 0;
    const mcp = handler({
        resourcePath: "/gemini-consumer-mcp",
        legacyChatGptBridge: successfulBridge(bridgeRecord(), () => { calls += 1; }),
    });
    const response = await invoke(mcp, "projectos_list_plans");
    assert.equal(response.statusCode, 401);
    assert.equal(calls, 0);
});

test("legacy control and generated plan aliases use the existing durable plan path exactly once", async () => {
    let plans = 0;
    let executes = 0;
    const args = { owner: "besfeng23", repo: "pandoras-box", title: "Fixture" };
    const mcp = handler({
        ledger: {
            async listPlans() { return [{ planId: "existing" }]; },
            async createPlan(workload, plan) {
                plans += 1;
                assert.equal(workload, WORKLOAD_TOKEN);
                assert.equal(plan.tool, "github.create-issue");
                assert.deepEqual(plan.args, args);
                return { planId: "test-plan", status: "proposed" };
            },
        },
        execute: async () => { executes += 1; },
    });
    const listed = await invoke(mcp, "projectos_list_plans");
    assert.equal(listed.statusCode, 200);
    const planned = await invoke(mcp, "projectos_plan_github_create-issue", { args });
    assert.equal(planned.statusCode, 200);
    assert.equal(planned.body.result.structuredContent.plan.planId, "test-plan");
    assert.equal(plans, 1);
    assert.equal(executes, 0);
    const directMutation = await invoke(mcp, "github.create-issue", { args });
    assert.equal(directMutation.statusCode, 409);
    assert.equal(executes, 0);
    for (const name of ["projectos_plan_unknown", "projectos_skill_catalog", "projectos_unregistered"]) {
        const result = await invoke(mcp, name);
        assert.equal(result.statusCode, 400);
        assert.match(result.body.error.message, /Unknown Pandora MCP tool/);
    }
});

test("legacy aliases preserve current scopes, role gates, and configured tool restrictions", async () => {
    const limited = handler({ legacyChatGptBridge: successfulBridge(bridgeRecord({ scopes: ["openid", "pandora:read"] })) });
    assert.equal((await invoke(limited, "projectos_list_plans")).statusCode, 200);
    assert.equal((await invoke(limited, "projectos_create_plan", { args: { tool: "github.create-issue", args: {} } })).statusCode, 403);
    const viewer = handler({ legacyChatGptBridge: successfulBridge(bridgeRecord({ role: "viewer" })) });
    assert.equal((await invoke(viewer, "projectos_execute_plan", { args: { planId: LEGACY_SUBJECT } })).statusCode, 403);
    assert.equal((await invoke(viewer, "projectos_approve_plan", { args: { planId: LEGACY_SUBJECT } })).statusCode, 403);
    const restricted = handler({ allowedControlToolNames: new Set(["pandora_tool_catalog"]), allowedToolNames: new Set() });
    assert.equal((await invoke(restricted, "projectos_list_plans")).statusCode, 400);
    assert.equal((await invoke(restricted, "projectos_plan_github_create-issue")).statusCode, 400);
});

test("legacy bridge and ledger share the captured platform OIDC before caller headers are scrubbed", async () => {
    const headers = { authorization: `Bearer ${jwt()}`, "x-vercel-oidc-token": WORKLOAD_TOKEN };
    let captures = 0;
    let calls = 0;
    const mcp = handler({
        workloadToken: async () => { captures += 1; return headers["x-vercel-oidc-token"]; },
        legacyChatGptBridge: successfulBridge(bridgeRecord(), (_url, options) => {
            calls += 1;
            assert.equal(options.headers.authorization, `Bearer ${WORKLOAD_TOKEN}`);
        }),
        ledger: {
            async listPlans(token) {
                assert.equal(token, WORKLOAD_TOKEN);
                assert.equal(headers["x-vercel-oidc-token"], undefined);
                return [];
            },
        },
    });
    const result = await invoke(mcp, "projectos_list_plans", { request: { headers } });
    assert.equal(result.statusCode, 200);
    assert.equal(captures, 1);
    assert.equal(calls, 1);
});

test("legacy failure responses retain the current dedicated-issuer challenge", async () => {
    const mcp = handler({ legacyChatGptBridge: createPandoraLegacyChatGptBridge({ enabled: true, fetchFn: async () => new Response(null, { status: 401 }) }) });
    const result = await invoke(mcp, undefined);
    assert.equal(result.statusCode, 401);
    assert.equal(result.headers["www-authenticate"], 'Bearer resource_metadata="https://mcpmaster.vercel.app/.well-known/oauth-protected-resource/mcp", scope="openid email profile"');
    const metadata = await invoke(mcp, undefined, { request: { method: "GET", url: "/.well-known/oauth-protected-resource/mcp", headers: {} } });
    assert.equal(metadata.statusCode, 200);
    assert.deepEqual(metadata.body.authorization_servers, [MODERN_ISSUER]);
});
