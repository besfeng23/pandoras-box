"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { executeMemoryTool } = require("../src/tools/memory.js");
const { buildToolConfiguration } = require("../src/runtime/service-config.js");

const PROJECT_ID = "7c686cbd-d968-49d5-86cc-918f5e777bd2";
const PROJECT_KEY = "mcpmaster-pandoras-box";
const CANDIDATE_ID = "11111111-1111-4111-8111-111111111111";
const NOW = Date.parse("2026-12-01T06:00:00Z");
const CONFIG = {
  baseUrl: "https://pandorasbox-memory.vercel.app",
  oidcToken: "fixture-oidc-" + "x".repeat(80),
  allowedNamespaces: ["real_life"],
  grantedScopes: ["memory:read", "memory:evidence-candidate:submit"],
  allowMutations: true,
};
const ENV_KEYS = [
  "PANDORA_MEMORY_BASE_URL", "PANDORA_MEMORY_ALLOWED_NAMESPACES",
  "PANDORA_MEMORY_GRANTED_SCOPES", "PANDORA_MEMORY_ALLOW_MUTATIONS",
  "PANDORA_MEMORY_TIMEOUT_MS", "PANDORA_MEMORY_MAX_RESPONSE_BYTES",
];

async function withProductionConfiguration(action, timeout) {
  const previous = new Map(ENV_KEYS.map(key => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.PANDORA_MEMORY_ALLOWED_NAMESPACES = "real_life";
  process.env.PANDORA_MEMORY_GRANTED_SCOPES = CONFIG.grantedScopes.join(",");
  process.env.PANDORA_MEMORY_ALLOW_MUTATIONS = "true";
  if (timeout !== undefined) process.env.PANDORA_MEMORY_TIMEOUT_MS = timeout;
  try {
    const { memory } = await buildToolConfiguration("memory.canonicalContext", {
      vercelOidcToken: CONFIG.oidcToken,
    });
    return await action(memory);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function response(status = 200) {
  const body = status === 200 ? {
    ok: true, namespace: "real_life", project_id: PROJECT_ID, project_key: PROJECT_KEY,
    canonical_records: [], approved_record_count: 0,
    proposed_records: [{
      id: CANDIDATE_ID, review_item_id: "22222222-2222-4222-8222-222222222222",
      namespace: "real_life", project_id: PROJECT_ID, project_key: PROJECT_KEY,
      title: "Deadline fixture", summary: "Synthetic documented instruction.",
      evidence_kind: "owner_instruction", proof_stage: "documented",
      status: "pending_review", approved: false, canonical: false,
      created_at: new Date(NOW).toISOString(),
      source_ref: `pandora-evidence:${PROJECT_ID}:deadline-fixture`,
    }],
  } : { ok: false, error: "temporarily_unavailable" };
  return {
    ok: status === 200, status, headers: { get: () => null },
    text: async () => JSON.stringify(body),
  };
}

function transport(schedule) {
  const calls = [];
  const fetchFn = async (_url, init) => {
    const call = { signal: init.signal, startedAt: Date.now(), body: JSON.parse(init.body) };
    calls.push(call);
    const item = schedule[calls.length - 1] ?? { delay: null };
    return new Promise((resolve, reject) => {
      let timer;
      const abort = () => {
        clearTimeout(timer);
        reject(new DOMException("Synthetic transport aborted", "AbortError"));
      };
      init.signal.addEventListener("abort", abort, { once: true });
      if (item.delay !== null) timer = setTimeout(() => {
        init.signal.removeEventListener("abort", abort);
        resolve(response(item.status));
      }, item.delay);
    });
  };
  return { calls, fetchFn };
}

function read(configuration, fetchFn) {
  return executeMemoryTool("memory.canonicalContext", {
    namespace: "real_life", projectKey: PROJECT_KEY,
    query: "Synthetic deadline fixture", includeProposed: true,
  }, configuration, fetchFn);
}

// Attach rejection handling before advancing the clock, including when proving
// that the old eight-second default fails this regression.
const observe = promise => promise.then(value => ({ value }), error => ({ error }));
async function advance(t, ms) {
  t.mock.timers.tick(ms);
  await nextTurn();
}

async function delayedProposal(t, configuration) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
  const stub = transport([{ delay: 12_000 }]);
  const result = observe(read(configuration, stub.fetchFn));
  await advance(t, 8_001);
  assert.equal(stub.calls[0].signal.aborted, false, "a valid response inside the inner proxy budget must remain reachable");
  await advance(t, 3_999);
  const settled = await result;
  assert.equal(settled.error, undefined);
  assert.equal(stub.calls.length, 1);
  assert.equal(settled.value.proposed[0].id, CANDIDATE_ID);
  assert.equal(settled.value.proposed[0].approved, false);
  assert.equal(settled.value.proposed[0].canonStatus, "draft");
  assert.deepEqual(settled.value.canonical, []);
}

test("the default Memory client accepts a valid proposal response after the former deadline", async t => {
  await delayedProposal(t, CONFIG);
});

test("the production configuration leaves headroom for the inner Memory proxy", async t => {
  await withProductionConfiguration(configuration => delayedProposal(t, configuration));
});

test("a stalled read aborts at the single outer deadline without starting another attempt", async t => {
  await withProductionConfiguration(async configuration => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
    const stub = transport([{ delay: null }]);
    const result = observe(read(configuration, stub.fetchFn));
    await advance(t, 19_999);
    assert.equal(stub.calls[0].signal.aborted, false);
    await advance(t, 1);
    const settled = await result;
    assert.match(settled.error.message, /timed out/);
    assert.equal(stub.calls[0].signal.aborted, true);
    assert.equal(stub.calls.length, 1);
  });
});

test("a transient read retry receives only the remaining overall budget", async t => {
  await withProductionConfiguration(async configuration => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
    const stub = transport([{ delay: 14_000, status: 503 }, { delay: null }]);
    const result = observe(read(configuration, stub.fetchFn));
    await advance(t, 14_000);
    await advance(t, 125);
    assert.equal(stub.calls.length, 2);
    assert.equal(stub.calls[1].startedAt - NOW, 14_125);
    await advance(t, 5_874);
    assert.equal(stub.calls[1].signal.aborted, false);
    await advance(t, 1);
    assert.match((await result).error.message, /timed out/);
    assert.equal(stub.calls[1].signal.aborted, true);
    assert.equal(stub.calls.length, 2, "expiry must not reset the deadline for another retry");
  });
});

test("explicit configured deadlines and the existing maximum remain enforced", async t => {
  await withProductionConfiguration(async configuration => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
    const stub = transport([{ delay: null }]);
    const result = observe(read(configuration, stub.fetchFn));
    await advance(t, 499);
    assert.equal(stub.calls[0].signal.aborted, false);
    await advance(t, 1);
    assert.match((await result).error.message, /timed out/);
    assert.equal(stub.calls.length, 1);
  }, "500");
  await assert.rejects(() => withProductionConfiguration(() => {}, "30001"), /configuration missing/i);
});

test("the shared production budget does not add automatic evidence-write replay", async t => {
  await withProductionConfiguration(async configuration => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
    const stub = transport([{ delay: null }]);
    const result = observe(executeMemoryTool("memory.submitEvidenceCandidate", {
      namespace: "real_life", projectKey: PROJECT_KEY,
      title: "Deadline fixture", summary: "Synthetic owner instruction for transport verification.",
      claim: "Synthetic instruction only.", evidenceKind: "owner_instruction", proofStage: "documented",
      evidenceRefs: [{ type: "user_instruction", ref: "fixture:deadline" }],
      provenance: { source_type: "user_instruction", source_locator: "fixture:deadline", observed_at: new Date(NOW).toISOString() },
      idempotencyKey: "deadline-owner-instruction-fixture",
    }, configuration, stub.fetchFn));
    await advance(t, 19_999);
    assert.equal(stub.calls[0].signal.aborted, false);
    await advance(t, 1);
    const settled = await result;
    assert.equal(JSON.parse(settled.error.message).safeErrorCode, "provider_timeout");
    await advance(t, 40_000);
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].body.idempotency_key, "deadline-owner-instruction-fixture");
  });
});
