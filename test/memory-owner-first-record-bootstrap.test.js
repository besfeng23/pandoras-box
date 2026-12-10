"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { registryBootstrapHighlight } = require("../src/runtime/plan-memory-context.js");

const NOW = new Date("2026-12-10T00:00:00.000Z");
const PROJECT_ID = "43f619bb-ecc2-4a9a-bd56-424325eb81ac";
const PROJECT_KEY = "memory";
const CANDIDATE = "6828262e-3b0d-4c14-8acc-0b8fdaf31f8d";
const REVIEW_ITEM = "ca6b9a35-6560-43f0-b73a-6862a1544566";
const FINGERPRINT = "4".repeat(64);
const SNAPSHOT = "a".repeat(64);
const origin = "https://pandorasbox-memory.vercel.app";

function jsonb(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      (Number.isSafeInteger(value) && value >= 0)) return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(jsonb).join(", ") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort((a, b) =>
      Buffer.byteLength(a, "utf8") - Buffer.byteLength(b, "utf8") ||
      Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8")))
      .map(k => JSON.stringify(k) + ": " + jsonb(value[k])).join(", ") + "}";
  }
  throw new TypeError("Invalid fixture JSONB type");
}
function digest(value) { return createHash("sha256").update(jsonb(value)).digest("hex"); }

function fixture({eligible = 0, allowed = ["fact", "outcome"], asOf = NOW.toISOString()} = {}) {
  const pack = {
    schemaVersion: "2.0", status: "available", namespace: "real_life",
    project: {id: PROJECT_ID, projectKey: PROJECT_KEY},
    authorization: {
      principalKey: "pandora-mcpmaster-production", environment: "production",
      canRead: true, allowedRecordTypes: allowed,
    },
    canonicalMemory: Array.from({length: eligible}, (_, i) => ({id: String(i)})),
    negativeKnowledge: [], decisions: [], openLoops: [], conflicts: [],
    counts: {canonicalEligible: eligible, conflictEligible: 0, decisionEligible: 0,
      negativeEligible: 0, openLoopEligible: 0},
    precedence: ["authorization", "negative_knowledge", "unresolved_conflicts",
      "canonical_memory", "decisions", "open_loops"],
    freshness: {asOf, latestCanonicalAt: eligible ? "2026-12-09T23:58:00.000Z" : null},
    degradation: {degraded: false, legacyUnscopedPackUsed: false,
      omittedCanonical: 0, omittedConflicts: 0, omittedDecisions: 0,
      omittedNegative: 0, omittedOpenLoops: 0},
  };
  pack.contextSha256 = digest(pack);
  pack.byteSize = Buffer.byteLength(jsonb(pack), "utf8");
  return {
    namespace: "real_life", project_id: PROJECT_ID, project_key: PROJECT_KEY,
    approved_record_count: 0, approved_memory_item_ids: [], canonical_records: [],
    latest_context_pack: pack,
  };
}
function request() {
  return {tool: "memory.reviewCandidate", args: {
    namespace: "real_life", projectId: PROJECT_ID, projectKey: PROJECT_KEY,
    candidateId: CANDIDATE, reviewItemId: REVIEW_ITEM,
    expectedFingerprint: FINGERPRINT, expectedSnapshotSha256: SNAPSHOT,
    expectedReviewVersion: 0, decision: "approve", recordType: "fact",
    confidence: 0.99, reason: "Exact owner-approved reviewed candidate.",
    idempotencyKey: "chatgpt-reviewed-exact-candidate-v1",
  }};
}
function receipt(patch = {}) {
  return {
    ok: true, found: true, namespace: "real_life",
    project_id: PROJECT_ID, project_key: PROJECT_KEY,
    candidate_id: CANDIDATE, review_item_id: REVIEW_ITEM,
    fingerprint: FINGERPRINT, fingerprint_basis: "persisted_candidate_and_review",
    status: "pending_review", candidate_status: "pending",
    readback_verified: true, content_visible: true,
    persistence_verified: false, canonical_memory_written: false,
    canonical_eligible: false, canonical_state: "not_persisted",
    ...patch,
  };
}
async function resolve(search, input, provider, now = NOW, base = origin) {
  return registryBootstrapHighlight(search, input, PROJECT_KEY, now, base, provider);
}

test("exact pending first-owner review requires authoritative registry pack and persisted candidate readback", async () => {
  let inspected = 0;
  const result = await resolve(fixture(), request(), {inspect: async args => {
    inspected++;
    assert.deepEqual(args, {
      referenceKind: "candidate", namespace: "real_life",
      projectId: PROJECT_ID, projectKey: PROJECT_KEY,
      candidateId: CANDIDATE, expectedFingerprint: FINGERPRINT,
    });
    return receipt();
  }});
  assert.equal(inspected, 1);
  assert.match(result, /Scoped pending owner-review receipt/);
  assert.match(result, new RegExp(CANDIDATE));
  assert.match(result, new RegExp(REVIEW_ITEM));
  assert.match(result, /Human owner, exact snapshot SHA\/version, one-time execution and audit are independently required/);
});

test("candidate readback denial, mismatch, revocation and already-reviewed state fail closed", async () => {
  const cases = [
    {found: false}, {status: "approved_for_append"}, {status: "rejected"},
    {candidate_status: "approved"}, {readback_verified: false},
    {fingerprint: "5".repeat(64)}, {review_item_id: "00000000-0000-4000-8000-000000000000"},
    {project_id: "00000000-0000-4000-8000-000000000000"},
    {canonical_memory_written: true}, {persistence_verified: true},
    {correction_of: "00000000-0000-4000-8000-000000000000"},
    {canonical_state: "current"}, {content_visible: false},
  ];
  for (const patch of cases) {
    const value = await resolve(fixture(), request(), {inspect: async () => receipt(patch)});
    assert.equal(value, undefined, JSON.stringify(patch));
  }
});

test("unavailable inspection is not converted into an available approval context", async () => {
  await assert.rejects(resolve(fixture(), request(), {inspect: async () => {throw new Error("denied");}}), /denied/);
});

test("owner-review bootstrap is locked to exact supported approval data and project class", async () => {
  const denied = [
    {candidateId: "other"}, {reviewItemId: "other"},
    {expectedFingerprint: "not-a-hash"}, {expectedSnapshotSha256: "not-a-hash"},
    {expectedReviewVersion: 1}, {decision: "reject"}, {recordType: "policy"},
    {confidence: 2}, {idempotencyKey: "short"}, {reason: "short"},
    {projectKey: "other-project"}, {namespace: "au"},
  ];
  for (const patch of denied) {
    let inspected = false;
    const input = request();
    Object.assign(input.args, patch);
    const value = await resolve(fixture(), input, {inspect: async () => {inspected = true; return receipt();}});
    assert.equal(value, undefined, JSON.stringify(patch));
    assert.equal(inspected, false, "unauthorized input must not query a candidate");
  }
  assert.equal(await resolve(fixture({allowed: ["outcome"]}), request(), {
    inspect: async () => { throw Error("should not inspect"); },
  }), undefined);
});

test("registry freshness, integrity and grant are mandatory", async () => {
  const scenarios = [
    x => {x.latest_context_pack.authorization.canRead = false;},
    x => {x.latest_context_pack.authorization.principalKey = "untrusted";},
    x => {x.latest_context_pack.contextSha256 = "0".repeat(64);},
    x => {x.latest_context_pack.byteSize = 1;},
    x => {x.latest_context_pack.degradation.degraded = true;},
    x => {x.latest_context_pack.counts.canonicalEligible = 1;},
    x => {x.latest_context_pack.freshness.latestCanonicalAt = "2026-12-09T23:55:00.000Z";},
    x => {x.latest_context_pack.project.id = "00000000-0000-4000-8000-000000000000";},
  ];
  for (const patch of scenarios) {
    const search = fixture(); patch(search);
    const value = await resolve(search, request(), {inspect: async () => {throw Error("should not inspect");}});
    assert.equal(value, undefined);
  }
  assert.equal(await resolve(fixture({asOf: "2026-12-09T23:50:00.000Z"}), request(), {
    inspect: async () => {throw Error("should not inspect");},
  }), undefined);
  assert.equal(await resolve(fixture(), request(), {
    inspect: async () => {throw Error("should not inspect");},
  }, NOW, "https://untrusted.example"), undefined);
});

test("governed evidence proposal still bootstraps from the verified empty registry without candidate inspection", async () => {
  const input = {tool: "memory.submitEvidenceCandidate",
    args: {namespace: "real_life", projectId: PROJECT_ID, projectKey: PROJECT_KEY}};
  const value = await resolve(fixture(), input, {inspect: async () => {throw Error("must not inspect");}});
  assert.match(value, /Registry context only/);
  assert.match(value, /Evidence proposal only/);
  assert.equal(await resolve(fixture({eligible: 1}), input, {inspect: async () => {
    throw Error("must not inspect");
  }}), undefined);
});

test("owner-review context is not available for an unrelated tool", async () => {
  const value = await resolve(fixture(), {...request(), tool: "github.write-repository-api"}, {
    inspect: async () => {throw Error("must not inspect");},
  });
  assert.equal(value, undefined);
});
