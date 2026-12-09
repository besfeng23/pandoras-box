"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { setImmediate: nextTurn } = require("node:timers/promises");
const { PandoraPlanMemoryContextProvider, hashPlanMemoryContextEnvelope } = require("../src/runtime/plan-memory-context.js");
const { MissingConfigurationError, resolveMemoryTimeoutMs } = require("../src/runtime/service-config.js");

const NOW = Date.parse("2026-12-09T00:00:00Z");
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const PROJECT_KEY = "synthetic-timeout-project";
const TOKEN = "synthetic-timeout-workload-token-".repeat(4);
const INPUT = {
  tool: "memory.submitEvidenceCandidate",
  args: { namespace: "real_life", projectKey: PROJECT_KEY, projectId: PROJECT_ID },
};

async function withTimeout(value, action) {
  const previous = process.env.PANDORA_MEMORY_TIMEOUT_MS;
  if (value === undefined) delete process.env.PANDORA_MEMORY_TIMEOUT_MS;
  else process.env.PANDORA_MEMORY_TIMEOUT_MS = value;
  try {
    return await action();
  } finally {
    if (previous === undefined) delete process.env.PANDORA_MEMORY_TIMEOUT_MS;
    else process.env.PANDORA_MEMORY_TIMEOUT_MS = previous;
  }
}

function transport(delayMs) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, signal: init.signal, body: JSON.parse(init.body) });
    return new Promise((resolve, reject) => {
      let timer;
      const abort = () => {
        clearTimeout(timer);
        reject(new DOMException("Synthetic transport aborted", "AbortError"));
      };
      init.signal.addEventListener("abort", abort, { once: true });
      if (delayMs !== null) timer = setTimeout(() => {
        init.signal.removeEventListener("abort", abort);
        resolve({
          ok: true, status: 200, headers: { get: () => null },
          text: async () => JSON.stringify({
            ok: true, namespace: "real_life", project_id: PROJECT_ID, project_key: PROJECT_KEY,
            project_context: [{ id: PROJECT_ID, namespace: "real_life", profile_type: "project", subject_key: PROJECT_KEY, summary: "Synthetic approved project context." }],
            risk_warnings: [], open_loops: [], recent_events: [], semantic_matches: [], warnings: [],
          }),
        });
      }, delayMs);
    });
  };
  return { calls, fetchFn };
}

function provider(stub, options = {}) {
  return new PandoraPlanMemoryContextProvider({
    baseUrl: "https://pandorasbox-memory.vercel.app",
    fetchFn: stub.fetchFn,
    ...options,
  });
}

async function advance(t, milliseconds) {
  t.mock.timers.tick(milliseconds);
  await nextTurn();
}

async function assertDeadline(t, milliseconds, options = {}) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
  const stub = transport(null);
  const result = provider(stub, options).hydrate(TOKEN, INPUT);
  await advance(t, milliseconds - 1);
  assert.equal(stub.calls.length, 1);
  assert.equal(stub.calls[0].signal.aborted, false);
  await advance(t, 1);
  const value = await result;
  assert.equal(stub.calls[0].signal.aborted, true);
  assert.equal(value.envelope.status, "unavailable");
  assert.equal(value.envelope.failure.type, "PandoraMemoryError");
  assert.deepEqual(value.envelope.warnings, ["memory_context_unavailable"]);
  assert.equal(value.contextHash, hashPlanMemoryContextEnvelope(value.envelope));
  await advance(t, 30_000);
  assert.equal(stub.calls.length, 1, "the expired read cannot reset its deadline or replay");
}

test("the pure Memory timeout resolver preserves defaults, inclusive bounds and invalid-value rejection", async () => {
  for (const value of [undefined, "", "  "]) assert.equal(resolveMemoryTimeoutMs(value), 20_000);
  for (const [value, expected] of [["250", 250], ["30000", 30_000], [" 12000 ", 12_000], ["000500", 500]]) {
    assert.equal(resolveMemoryTimeoutMs(value), expected);
  }
  for (const value of ["0", "249", "30001", "-500", "1.5", "1e3", "Infinity", "9007199254740992", "invalid-sensitive-marker", null, 500, {}]) {
    assert.throws(() => resolveMemoryTimeoutMs(value), error => {
      assert.ok(error instanceof MissingConfigurationError);
      assert.deepEqual(error.missing, ["PANDORA_MEMORY_TIMEOUT_MS as an integer from 250 to 30000"]);
      assert.doesNotMatch(error.message, /invalid-sensitive-marker/);
      return true;
    });
  }
  await withTimeout("500", () => assert.equal(resolveMemoryTimeoutMs(undefined), 20_000, "the pure resolver never reads ambient environment"));
});

test("default plan context hydration accepts valid context after the former eight-second deadline", async t => {
  await withTimeout(undefined, async () => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: NOW });
    const stub = transport(12_000);
    const result = provider(stub).hydrate(TOKEN, INPUT);
    await advance(t, 8_001);
    assert.equal(stub.calls[0].signal.aborted, false, "the automatic plan read must share the ordinary Memory read budget");
    await advance(t, 3_999);
    const value = await result;
    assert.equal(value.envelope.status, "available");
    assert.deepEqual(value.envelope.highlights.project, ["Synthetic approved project context."]);
    assert.equal(value.memoryProjectId, PROJECT_ID);
    assert.equal(value.memoryProjectKey, PROJECT_KEY);
    assert.equal(value.contextHash, hashPlanMemoryContextEnvelope(value.envelope));
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].body.project_key, PROJECT_KEY);
    assert.equal(stub.calls[0].body.include_semantic, true);
  });
});

test("default stalled plan hydration becomes unavailable at the shared twenty-second deadline", async t => {
  await withTimeout(undefined, () => assertDeadline(t, 20_000));
});

test("configured plan hydration enforces both existing timeout boundaries", async t => {
  for (const milliseconds of [250, 30_000]) {
    await t.test(`${milliseconds}ms`, async inner => {
      await withTimeout(String(milliseconds), () => assertDeadline(inner, milliseconds));
    });
  }
});

test("invalid configured plan timeouts fail before transport without leaking the supplied value", async () => {
  const stub = transport(null);
  for (const value of ["249", "30001", "invalid-sensitive-marker"]) {
    await withTimeout(value, () => assert.throws(() => provider(stub), error => {
      assert.ok(error instanceof MissingConfigurationError);
      assert.doesNotMatch(error.message, /invalid-sensitive-marker/);
      return true;
    }));
  }
  assert.equal(stub.calls.length, 0);
});

test("an explicit injected timeout still takes precedence over environment configuration", async t => {
  await withTimeout("invalid-sensitive-marker", () => assertDeadline(t, 750, { timeoutMs: 750 }));
});
