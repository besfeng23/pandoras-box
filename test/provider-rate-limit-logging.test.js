"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ProviderExecutionOutcomeError,
  normalizedProviderError,
  operationIdentity,
} = require("../src/runtime/provider-outcome-contract.js");

test("429 rate-limit emits single sanitized warning log and preserves safeMetadata without leaking secrets", () => {
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));

  try {
    const identity = operationIdentity("openai.responses", { idempotencyKey: "idem-429-1" });
    const rawError = Object.assign(new Error("429 Too Many Requests Authorization: Bearer sk-proj-SECRET123"), {
      status: 429,
      provider: "openai",
      operation: "openai.responses",
      retryAfterMs: 3000,
      correlationId: "corr-429-xyz",
      headers: { authorization: "Bearer sk-proj-SECRET123", cookie: "session=supersecret" },
      requestBody: { prompt: "private customer prompt", apiKey: "AIzaSySecretKey" },
    });

    const normalized = normalizedProviderError(rawError, identity);

    assert.ok(normalized instanceof ProviderExecutionOutcomeError);
    assert.equal(normalized.status, 429);
    assert.equal(normalized.failure.provider, "openai");
    assert.equal(normalized.failure.operation, "openai.responses");
    assert.equal(normalized.failure.httpStatus, 429);
    assert.equal(normalized.failure.retryAfterMs, 3000);
    assert.equal(normalized.failure.correlationId, "corr-429-xyz");

    assert.equal(warnings.length, 1, "must emit exactly one structured warning line");
    const parsed = JSON.parse(warnings[0]);
    assert.deepEqual(parsed, {
      event: "provider_rate_limited",
      provider: "openai",
      operation: "openai.responses",
      httpStatus: 429,
      retryAfterMs: 3000,
      retryAfterSec: 3,
      correlationId: "corr-429-xyz",
    });

    const combined = warnings[0] + "\n" + normalized.message + "\n" + JSON.stringify(normalized.failure);
    for (const forbidden of ["Bearer", "sk-proj-", "AIzaSy", "supersecret", "private customer prompt", "cookie"]) {
      assert.ok(!combined.includes(forbidden), `must not leak ${forbidden}`);
    }
  } finally {
    console.warn = origWarn;
  }
});

test("non-429 provider errors do not emit provider_rate_limited warning", () => {
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));

  try {
    const identity = operationIdentity("github.get_repo", {});
    const rawError = Object.assign(new Error("Upstream 502"), {
      status: 502,
      provider: "github",
    });
    const normalized = normalizedProviderError(rawError, identity);
    assert.ok(normalized instanceof ProviderExecutionOutcomeError);
    assert.equal(warnings.length, 0);
  } finally {
    console.warn = origWarn;
  }
});
