"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  ExecutionLedgerClient,
  ExecutionLedgerFinalizationError,
} = require("../src/runtime/execution-ledger-client.js");

const TOKEN = "server-side-vercel-oidc-token-material-long-enough";
const PLAN_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";

function terminalOutcome(overrides = {}) {
  return {
    schemaVersion: "1.0.0",
    terminalClassification: "succeeded",
    providerOutcome: "succeeded",
    mutationState: "PROVIDER_SUCCEEDED",
    downstreamProcessingOutcome: "succeeded",
    retryable: false,
    automaticRetryAllowed: false,
    retryContract: "do_not_repeat_provider_mutation",
    reconciliationRequired: false,
    providerIdempotencySupported: false,
    evidencePolicy: "privacy_safe_summary_only_v1",
    ...overrides,
  };
}

function plan(status, outcome) {
  return {
    planId: PLAN_ID,
    requestId: REQUEST_ID,
    tool: "memory.submitEvidenceCandidate",
    risk: "write",
    args: { idempotencyKey: "projectos-contract:0000000000000000" },
    payloadHash: "a".repeat(64),
    status,
    ...(outcome ? { terminalOutcome: outcome } : {}),
  };
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function committedReceipt(status = "completed", overrides = {}) {
  return {
    planId: PLAN_ID,
    requestId: REQUEST_ID,
    status,
    completedAt: "2026-12-01T04:23:23.123988+00:00",
    durationMs: 10,
    ...overrides,
  };
}

test("an exact committed finish receipt is sufficient even when historical listings exceed the response bound", async () => {
  const actions = [];
  const client = new ExecutionLedgerClient({
    intakeProvider: null,
    contextProvider: null,
    contextLedger: null,
    async fetchFn(_url, init) {
      const payload = JSON.parse(init.body);
      actions.push(payload.action);
      if (payload.action === "execution_plan_finish") {
        return jsonResponse({ ok: true, plan: committedReceipt() });
      }
      return jsonResponse({ ok: true, plans: [] }, 200, { "content-length": "6795257" });
    },
  });
  const result = await client.finishPlan(TOKEN, {
    planId: PLAN_ID, status: "completed", durationMs: 10,
    resultSummary: { type: "memory_evidence_candidate" },
  });
  assert.equal(result.planId, PLAN_ID);
  assert.equal(result.status, "completed");
  assert.equal(result.terminalOutcome, undefined, "receipt acceptance must not invent terminal evidence");
  assert.deepEqual(actions, ["execution_plan_finish"]);
});

test("a mismatched or incomplete finish receipt requires independent exact readback", async () => {
  const invalidReceipts = [
    { planId: REQUEST_ID }, { status: "failed" }, { completedAt: null },
    { completedAt: "not-a-timestamp" }, { durationMs: 11 }, { requestId: "not-a-uuid" },
    { terminalOutcome: terminalOutcome({ providerOutcome: "ambiguous" }) },
    { terminalOutcome: terminalOutcome({ payloadHash: "b".repeat(64) }) },
  ];
  for (const patch of invalidReceipts) {
    const actions = [];
    const client = new ExecutionLedgerClient({
      intakeProvider: null, contextProvider: null, contextLedger: null,
      async fetchFn(_url, init) {
        const payload = JSON.parse(init.body);
        actions.push(payload.action);
        if (payload.action === "execution_plan_finish") {
          return jsonResponse({ ok: true, plan: committedReceipt("completed", patch) });
        }
        assert.equal(payload.limit, 10);
        return jsonResponse({ ok: true, plans: [plan("completed", terminalOutcome({ payloadHash: "a".repeat(64) }))] });
      },
    });
    const result = await client.finishPlan(TOKEN, {
      planId: PLAN_ID, status: "completed", durationMs: 10,
      resultSummary: { payloadHash: "a".repeat(64) },
    });
    assert.equal(result.terminalOutcome.providerOutcome, "succeeded");
    assert.deepEqual(actions, ["execution_plan_finish", "execution_plan_list"], JSON.stringify(patch));
  }
});

test("an exact failed receipt remains failed and does not acquire a synthesized success outcome", async () => {
  const actions = [];
  const client = new ExecutionLedgerClient({
    intakeProvider: null, contextProvider: null, contextLedger: null,
    async fetchFn(_url, init) {
      const payload = JSON.parse(init.body);
      actions.push(payload.action);
      return jsonResponse({ ok: true, plan: committedReceipt("failed") });
    },
  });
  const result = await client.finishPlan(TOKEN, { planId: PLAN_ID, status: "failed", durationMs: 10, error: "bounded failure" });
  assert.equal(result.status, "failed");
  assert.equal(result.terminalOutcome, undefined);
  assert.deepEqual(actions, ["execution_plan_finish"]);
});

test("invalid execution-ledger runtime limits resolve to finite bounded defaults", () => {
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, -1, 0, "invalid"]) {
    const client = new ExecutionLedgerClient({
      timeoutMs: value,
      maxResponseBytes: value,
      fetchFn: async () => jsonResponse({ ok: true, plans: [] }),
      intakeProvider: null,
      contextProvider: null,
      contextLedger: null,
    });
    assert.equal(client.timeoutMs, 10000);
    assert.equal(client.maxResponseBytes, 512000);
  }
});

test("finishPlan recovers a lost finalization response through exact durable-state readback", async () => {
  let finishAttempts = 0;
  let listAttempts = 0;
  const client = new ExecutionLedgerClient({
    intakeProvider: null,
    contextProvider: null,
    contextLedger: null,
    async fetchFn(_url, init) {
      const payload = JSON.parse(init.body);
      if (payload.action === "execution_plan_finish") {
        finishAttempts += 1;
        throw new Error("simulated response loss");
      }
      assert.equal(payload.action, "execution_plan_list");
      assert.equal(payload.limit, 10, "lost acknowledgement readback must start with a small bounded window");
      listAttempts += 1;
      return jsonResponse({ ok: true, plans: [plan("completed", terminalOutcome())] });
    },
  });

  const result = await client.finishPlan(TOKEN, {
    planId: PLAN_ID,
    status: "completed",
    durationMs: 10,
    resultSummary: { type: "memory_evidence_candidate" },
  });
  assert.equal(result.planId, PLAN_ID);
  assert.equal(result.status, "completed");
  assert.equal(finishAttempts, 1);
  assert.equal(listAttempts, 1);
});

test("lost acknowledgement can reconcile an older exact plan without repeating the finish mutation", async () => {
  const actions = [];
  const recent = Array.from({ length: 10 }, (_, i) => ({
    ...plan("approved"), planId: `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`,
  }));
  const client = new ExecutionLedgerClient({
    intakeProvider: null, contextProvider: null, contextLedger: null,
    async fetchFn(_url, init) {
      const payload = JSON.parse(init.body);
      actions.push([payload.action, payload.limit]);
      if (payload.action === "execution_plan_finish") throw new Error("simulated response loss");
      return jsonResponse({ ok: true, plans: payload.limit === 10 ? recent : [...recent, plan("completed", terminalOutcome())] });
    },
  });
  const result = await client.finishPlan(TOKEN, { planId: PLAN_ID, status: "completed", durationMs: 10 });
  assert.equal(result.planId, PLAN_ID);
  assert.deepEqual(actions, [["execution_plan_finish", undefined], ["execution_plan_list", 10], ["execution_plan_list", 500]]);
});

test("lost acknowledgement plus unreadable readback stays non-retryable and never repeats finish", async () => {
  const actions = [];
  const client = new ExecutionLedgerClient({
    intakeProvider: null, contextProvider: null, contextLedger: null,
    async fetchFn(_url, init) {
      const payload = JSON.parse(init.body);
      actions.push(payload.action);
      if (payload.action === "execution_plan_finish") throw new Error("simulated response loss");
      return jsonResponse({ ok: true, plans: [] }, 200, { "content-length": "512001" });
    },
  });
  await assert.rejects(
    client.finishPlan(TOKEN, { planId: PLAN_ID, status: "completed", durationMs: 10 }),
    error => error instanceof ExecutionLedgerFinalizationError && error.retryable === false && error.reconciliationRequired === true,
  );
  assert.deepEqual(actions, ["execution_plan_finish", "execution_plan_list"]);
});

test("unresolved durable executing state throws an explicit non-retryable reconciliation obligation", async () => {
  const client = new ExecutionLedgerClient({
    intakeProvider: null,
    contextProvider: null,
    contextLedger: null,
    async fetchFn(_url, init) {
      const payload = JSON.parse(init.body);
      if (payload.action === "execution_plan_finish") {
        return jsonResponse({ ok: false, error: "temporary_unavailable" }, 503);
      }
      return jsonResponse({ ok: true, plans: [plan("executing")] });
    },
  });

  await assert.rejects(
    () => client.finishPlan(TOKEN, {
      planId: PLAN_ID,
      status: "completed",
      durationMs: 10,
      resultSummary: { type: "memory_evidence_candidate" },
    }),
    (error) => {
      assert.ok(error instanceof ExecutionLedgerFinalizationError);
      assert.equal(error.status, 503);
      assert.equal(error.code, "execution_finalization_ambiguous");
      assert.equal(error.retryable, false);
      assert.equal(error.reconciliationRequired, true);
      const failure = JSON.parse(error.message);
      assert.equal(failure.planId, PLAN_ID);
      assert.equal(failure.expectedStatus, "completed");
      assert.equal(failure.observedStatus, "executing");
      assert.equal(failure.reconciliationRequired, true);
      return true;
    },
  );
});

test("failed readback preserves an explicit reconciliation-required no-repeat outcome", async () => {
  const payloadHash = "c".repeat(64);
  const durableError = JSON.stringify({
    schemaVersion: "1.0.0",
    terminalClassification: "reconciliation_required",
    providerOutcome: "succeeded",
    mutationState: "PROVIDER_SUCCEEDED_LOCAL_FINALIZATION_FAILED",
    downstreamProcessingOutcome: "local_processing_failed",
    safeErrorCode: "provider_result_contract_error",
    retryable: false,
    automaticRetryAllowed: false,
    retryContract: "do_not_repeat_provider_mutation",
    reconciliationRequired: true,
    providerIdempotencySupported: false,
    payloadHash,
    idempotencyIdentityHash: null,
    evidencePolicy: "privacy_safe_summary_only_v1",
  });
  const client = new ExecutionLedgerClient({
    intakeProvider: null,
    contextProvider: null,
    contextLedger: null,
    async fetchFn(_url, init) {
      const payload = JSON.parse(init.body);
      if (payload.action === "execution_plan_finish") {
        return jsonResponse({ ok: true, plan: plan("failed") });
      }
      return jsonResponse({
        ok: true,
        plans: [plan("failed", terminalOutcome({
          terminalClassification: "reconciliation_required",
          providerOutcome: "succeeded",
          mutationState: "PROVIDER_SUCCEEDED_LOCAL_FINALIZATION_FAILED",
          downstreamProcessingOutcome: "local_processing_failed",
          safeErrorCode: "provider_result_contract_error",
          retryContract: "do_not_repeat_provider_mutation",
          reconciliationRequired: true,
          payloadHash,
        }))],
      });
    },
  });

  const result = await client.finishPlan(TOKEN, {
    planId: PLAN_ID,
    status: "failed",
    durationMs: 9,
    error: durableError,
  });
  assert.equal(result.status, "failed");
  assert.equal(result.terminalOutcome.terminalClassification, "reconciliation_required");
  assert.equal(result.terminalOutcome.providerOutcome, "succeeded");
  assert.equal(result.terminalOutcome.retryable, false);
  assert.equal(result.terminalOutcome.automaticRetryAllowed, false);
  assert.equal(result.terminalOutcome.retryContract, "do_not_repeat_provider_mutation");
  assert.equal(result.terminalOutcome.reconciliationRequired, true);
  assert.equal(result.terminalOutcome.payloadHash, payloadHash);
});

test("invalid max-response configuration cannot disable the execution-ledger size guard", async () => {
  const client = new ExecutionLedgerClient({
    maxResponseBytes: Number.NaN,
    intakeProvider: null,
    contextProvider: null,
    contextLedger: null,
    async fetchFn() {
      return jsonResponse({ ok: true, plans: [] }, 200, {
        "content-length": "512001",
      });
    },
  });
  await assert.rejects(
    () => client.listPlans(TOKEN, 10),
    /Execution ledger response is too large/,
  );
});

test("execution-ledger provider error text is reduced to an allowlisted bounded code", async () => {
  const secret = "private control-plane database detail";
  const client = new ExecutionLedgerClient({
    intakeProvider: null,
    contextProvider: null,
    contextLedger: null,
    async fetchFn() {
      return jsonResponse({ ok: false, error: secret }, 503);
    },
  });
  await assert.rejects(
    () => client.listPlans(TOKEN, 10),
    (error) => {
      assert.equal(error.status, 503);
      assert.match(error.message, /request_failed/);
      assert.doesNotMatch(error.message, new RegExp(secret));
      assert.ok(Buffer.byteLength(error.message, "utf8") <= 200);
      return true;
    },
  );
});

test("MCP returns the successful provider result after an exact finish acknowledgement without a conflicting failed finish", async () => {
  const { createPandoraMcpHandler } = require("../src/pandora-mcp-handler.js");
  const { executionPayloadHash } = require("../src/http-app.js");
  const organizationId = "2270b266-59da-4c39-bfd9-9f8d08352af0";
  const userId = "e5f5744e-554b-4f92-aad2-3f58ae6a33ad";
  const tool = "memory.submitEvidenceCandidate";
  const args = { namespace: "real_life", idempotencyKey: "committed-receipt-fixture" };
  const actions = [];
  let claimed = false;
  let providerCalls = 0;
  const ledger = new ExecutionLedgerClient({
    intakeProvider: null, contextProvider: null, contextLedger: null,
    async fetchFn(_url, init) {
      const payload = JSON.parse(init.body);
      actions.push([payload.action, payload.status]);
      if (payload.action === "execution_plan_claim") {
        if (claimed) return jsonResponse({ ok: false, error: "plan_not_claimable" }, 409);
        claimed = true;
        return jsonResponse({ ok: true, plan: {
          planId: PLAN_ID, requestId: REQUEST_ID, tool, risk: "write", args,
          payloadHash: executionPayloadHash(tool, args), status: "executing",
        } });
      }
      if (payload.action === "execution_plan_finish") {
        assert.equal(payload.status, "completed");
        return jsonResponse({ ok: true, plan: committedReceipt("completed", { durationMs: payload.durationMs }) });
      }
      throw new Error("Unrelated historical plans must not be listed after committed acknowledgement");
    },
  });
  const handler = createPandoraMcpHandler({
    ledger, organizationId,
    authenticator: { async authenticate() { return {
      userId, accessToken: TOKEN, scopes: ["openid", "pandora:execute"], scopeClaimsPresent: true, aal: "aal1",
    }; } },
    membershipResolver: { async resolve() { return { organizationId, userId, role: "owner" }; } },
    workloadToken: () => TOKEN,
    toolConfiguration: () => ({ fixture: true }),
    async execute() { providerCalls += 1; return { ok: true, candidateId: REQUEST_ID, canonical: false }; },
  });
  const request = () => ({
    method: "POST", headers: { authorization: `Bearer ${TOKEN}` },
    body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "pandora_execute_plan", arguments: { planId: PLAN_ID } } },
  });
  const response = () => ({
    statusCode: 200, body: undefined, headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; },
    end() { return this; },
  });
  const first = response();
  await handler(request(), first);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.error, undefined);
  assert.match(JSON.stringify(first.body.result), /"candidateId"/);
  assert.equal(providerCalls, 1);
  assert.deepEqual(actions, [["execution_plan_claim", undefined], ["execution_plan_finish", "completed"]]);
  const replay = response();
  await handler(request(), replay);
  assert.equal(replay.statusCode, 409);
  assert.equal(providerCalls, 1, "a completed plan must never execute its provider mutation twice");
});
