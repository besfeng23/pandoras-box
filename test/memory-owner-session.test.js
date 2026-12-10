"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createPandoraMcpHandler } = require("../src/pandora-mcp-handler.js");

const ORGANIZATION_ID = "2270b266-59da-4c39-bfd9-9f8d08352af0";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_ID = "22222222-2222-4222-8222-222222222222";
const CANDIDATE_ID = "33333333-3333-4333-8333-333333333333";
const REVIEW_ID = "44444444-4444-4444-8444-444444444444";
const PLAN_ID = "55555555-5555-4555-8555-555555555555";
const OWNER_TOKEN = Buffer.from('{"alg":"ES256"}').toString("base64url") + "." +
    Buffer.from(JSON.stringify({ sub: USER_ID })).toString("base64url") + ".synthetic-signature";
const WORKLOAD_TOKEN = "synthetic-local-workload-".repeat(4);
const SNAPSHOT_ARGS = {
    namespace: "real_life", projectId: PROJECT_ID,
    candidateId: CANDIDATE_ID, reviewItemId: REVIEW_ID,
};
const REVIEW_ARGS = {
    ...SNAPSHOT_ARGS,
    expectedFingerprint: "a".repeat(64), expectedSnapshotSha256: "b".repeat(64),
    expectedReviewVersion: 0, decision: "reject",
    idempotencyKey: "synthetic-owner-session-20261209",
    reason: "Synthetic test rejection; no provider is called.",
};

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

// Exercise the actual MCP handler and request-scoped bearer handoff. Auth,
// membership, ledger and provider operations are injected local fixtures; these
// tests do not establish a live session, verify a JWT signature, or use a network.
function fixture({ role = "owner", resourcePath = "/mcp" } = {}) {
    const seen = { configurations: [], executions: [], plans: [] };
    let currentRole = role;
    const mcp = createPandoraMcpHandler({
        organizationId: ORGANIZATION_ID,
        resourcePath,
        legacyChatGptBridge: { isCandidate: () => false },
        authenticator: {
            async authenticate(authorization) {
                return {
                    userId: USER_ID, accessToken: authorization.slice(7),
                    scopes: ["openid", "email", "profile"], aal: "aal1",
                };
            },
        },
        membershipResolver: {
            async resolve() {
                return { organizationId: ORGANIZATION_ID, userId: USER_ID, role: currentRole };
            },
        },
        workloadToken: async () => WORKLOAD_TOKEN,
        toolConfiguration(name, context) {
            seen.configurations.push({ name, context });
            return { memory: { ...context } };
        },
        async execute(name, args, configuration) {
            seen.executions.push({ name, args, configuration });
            return { ok: true, synthetic: true };
        },
        ledger: {
            async createPlan(workload, plan) {
                seen.plans.push({ workload, plan });
                return { planId: PLAN_ID, status: "pending", ...plan };
            },
        },
    });
    return {
        seen,
        setRole(value) { currentRole = value; },
        async call(name, args = {}, token = OWNER_TOKEN) {
            const response = recorder();
            await mcp({
                method: "POST", url: resourcePath,
                headers: { authorization: "Bearer " + token },
                body: {
                    jsonrpc: "2.0", id: 1, method: "tools/call",
                    params: { name, arguments: args },
                },
            }, response);
            return response;
        },
    };
}

test("current owner bearer reaches only ephemeral configuration, not tool arguments or response", async () => {
    const f = fixture();
    const response = await f.call("memory.reviewSnapshot", SNAPSHOT_ARGS);
    assert.equal(response.statusCode, 200);
    assert.equal(f.seen.configurations.length, 1);
    assert.equal(f.seen.configurations[0].name, "memory.reviewSnapshot");
    assert.equal(f.seen.configurations[0].context.memoryOwnerAuthorization, "Bearer " + OWNER_TOKEN);
    assert.equal(f.seen.configurations[0].context.vercelOidcToken, WORKLOAD_TOKEN);
    assert.equal(f.seen.executions.length, 1);
    assert.deepEqual(f.seen.executions[0].args, SNAPSHOT_ARGS);
    assert.equal(JSON.stringify(f.seen.executions[0].args).includes(OWNER_TOKEN), false);
    assert.equal(JSON.stringify(response.body).includes(OWNER_TOKEN), false);
});

test("current membership revocation prevents a later owner snapshot dispatch", async () => {
    const f = fixture();
    assert.equal((await f.call("memory.reviewSnapshot", SNAPSHOT_ARGS)).statusCode, 200);
    f.setRole("viewer");
    assert.equal((await f.call("memory.reviewSnapshot", SNAPSHOT_ARGS)).statusCode, 403);
    assert.equal(f.seen.configurations.length, 1);
    assert.equal(f.seen.executions.length, 1);
});

test("admin session cannot read an owner snapshot or create an owner review plan", async () => {
    const f = fixture({ role: "admin" });
    assert.equal((await f.call("memory.reviewSnapshot", SNAPSHOT_ARGS)).statusCode, 403);
    assert.equal((await f.call("pandora_create_plan", {
        tool: "memory.reviewCandidate", args: REVIEW_ARGS,
    })).statusCode, 403);
    assert.equal(f.seen.configurations.length, 0);
    assert.equal(f.seen.executions.length, 0);
    assert.equal(f.seen.plans.length, 0);
});

test("machine-shaped token cannot supply human proof even with an injected owner membership", async () => {
    const f = fixture();
    const response = await f.call("memory.reviewSnapshot", SNAPSHOT_ARGS, "pmt_v1_synthetic_machine");
    assert.equal(response.statusCode, 403);
    assert.equal(f.seen.configurations.length, 0);
    assert.equal(f.seen.executions.length, 0);
});

test("consumer MCP resource cannot forward an authenticated owner's bearer", async () => {
    const f = fixture({ resourcePath: "/gemini-consumer-mcp" });
    assert.equal((await f.call("memory.reviewSnapshot", SNAPSHOT_ARGS)).statusCode, 403);
    assert.equal(f.seen.configurations.length, 0);
    assert.equal(f.seen.executions.length, 0);
});

test("owner plan stores exact review arguments without a bearer and rejects identity injection before ledger", async () => {
    const f = fixture();
    const response = await f.call("pandora_create_plan", {
        tool: "memory.reviewCandidate", args: REVIEW_ARGS,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(f.seen.plans.length, 1);
    assert.deepEqual(f.seen.plans[0].plan.args, REVIEW_ARGS);
    assert.equal(JSON.stringify(f.seen.plans).includes(OWNER_TOKEN), false);
    assert.equal(JSON.stringify(response.body).includes(OWNER_TOKEN), false);
    assert.equal((await f.call("pandora_create_plan", {
        tool: "memory.reviewCandidate", args: { ...REVIEW_ARGS, authSubject: USER_ID },
    })).statusCode, 400);
    assert.equal(f.seen.plans.length, 1);
    assert.equal(f.seen.executions.length, 0);
});
