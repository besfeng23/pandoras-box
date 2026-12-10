"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { submitEvidenceCandidate, EvidenceCandidateArgsSchema } = require("../src/tools/memory-evidence-intake.js");
const { executeMemoryTool } = require("../src/tools/memory.js");

const projectId = "7c686cbd-d968-49d5-86cc-918f5e777bd2";
const projectKey = "mcpmaster-pandoras-box";
const candidateId = "11111111-1111-4111-8111-111111111111";
const reviewId = "22222222-2222-4222-8222-222222222222";
const recordId = "33333333-3333-4333-8333-333333333333";
const fingerprint = "a".repeat(64);
const contentHash = "b".repeat(64);
const timestamp = "2026-12-09T01:00:00Z";
const config = {
  baseUrl: "https://memory.example.test", oidcToken: "o".repeat(64),
  allowedNamespaces: ["real_life"], grantedScopes: ["memory:read", "memory:evidence-candidate:submit"],
  allowMutations: true, timeoutMs: 1000,
};
const input = () => ({
  namespace: "real_life", projectId, projectKey,
  title: "Verified context preference", summary: "Retain verified project decisions.",
  proofStage: "documented", evidenceKind: "owner_instruction", claim: "Retain this owner preference for review.",
  evidenceRefs: [{ type: "user_instruction", ref: "conversation:synthetic-instruction", observed_at: timestamp }],
  provenance: { source_type: "user_instruction", source_locator: "conversation:synthetic-instruction", observed_at: timestamp },
  idempotencyKey: "plugin-owner-instruction-20261209",
});
const acknowledgement = (patch = {}) => ({
  ok: true, candidate_id: candidateId, review_item_id: reviewId, fingerprint,
  status: "pending_review", idempotency_key: input().idempotencyKey,
  namespace: "real_life", project_id: projectId, project_key: projectKey,
  proof_stage: "documented", evidence_kind: "owner_instruction",
  deduplicated: false, created_at: timestamp, canonical_memory_written: false,
  privacy_policy: "metadata_only_v1", ...patch,
});
const correction = {
  correctionOf: recordId, correctionExpectedContentHash: contentHash, correctionExpectedVersion: 3,
};
const correctionWire = {
  correction_of: recordId, correction_expected_content_hash: contentHash, correction_expected_version: 3,
};

test("native capture returns the persisted fingerprint without claiming current review readback", async () => {
  let request;
  const saved = await submitEvidenceCandidate(input(), config, async (url, init) => {
    request = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify(acknowledgement()), { status: 202 });
  });
  assert.equal(request.url, "https://memory.example.test/api/pandora/memory/evidence-candidates");
  assert.equal(request.init.redirect, "error");
  assert.equal(saved.candidateId, candidateId);
  assert.equal(saved.reviewItemId, reviewId);
  assert.equal(saved.fingerprint, fingerprint);
  assert.equal(saved.readbackVerified, false);
  assert.equal(saved.statusSource, "submission_acknowledgement");
  assert.equal(saved.canonicalPromoted, false);
  assert.equal(Object.hasOwn(request.body, "fingerprint"), false, "fingerprint comes from persistence, never caller synthesis");
});

test("save acknowledgement supplies a complete exact inspection reference", async () => {
  const saved = await executeMemoryTool("memory.submitEvidenceCandidate", input(), config, async () =>
    new Response(JSON.stringify(acknowledgement()), { status: 202 }));
  const inspected = await executeMemoryTool("memory.inspect", {
    referenceKind: "candidate", namespace: saved.namespace, projectId: saved.projectId, projectKey: saved.projectKey,
    candidateId: saved.candidateId, expectedFingerprint: saved.fingerprint,
  }, config, async (_url, init) => {
    const requested = JSON.parse(init.body);
    assert.equal(requested.candidate_id, saved.candidateId);
    assert.equal(requested.expected_fingerprint, fingerprint);
    return new Response(JSON.stringify({
      ok: true, found: true, schema_version: "memory.candidate-receipt.v1",
      candidate_id: candidateId, review_item_id: reviewId, namespace: "real_life", project_id: projectId, project_key: projectKey,
      fingerprint, fingerprint_basis: "persisted_candidate_and_review",
      status: "rejected", candidate_status: "pending_review", proof_stage: "documented", evidence_kind: "owner_instruction",
      created_at: timestamp, review_updated_at: timestamp, source_ref: `pandora-evidence:${projectId}:${input().idempotencyKey}`,
      content_visible: true, title: input().title, summary: input().summary, readback_verified: true,
      persistence_verified: false, persisted_memory_item_id: null, canonical_memory_written: false,
      canonical_memory_item_id: null, canonical_eligible: false, canonical_state: "not_persisted", retrieval_does_not_grant_authority: true,
    }), { status: 200 });
  });
  assert.equal(inspected.status, "rejected", "current review status comes from exact inspection");
  assert.equal(inspected.readback_verified, true);
  assert.equal(inspected.canonical_eligible, false);
});

test("fresh and identical replay acknowledgements retain the same fingerprint and identity", async () => {
  const values = [];
  for (const replay of [false, true]) values.push(await submitEvidenceCandidate(input(), config, async () =>
    new Response(JSON.stringify(acknowledgement(replay ? { deduplicated: true, created_at: null } : {})), { status: replay ? 200 : 202 })));
  assert.equal(values[0].candidateId, values[1].candidateId);
  assert.equal(values[0].reviewItemId, values[1].reviewItemId);
  assert.equal(values[0].fingerprint, values[1].fingerprint);
  assert.equal(values[1].deduplicated, true);
  assert.equal(values[1].readbackVerified, false);
});

test("missing, malformed, promoted or unrequested correction acknowledgements are response failures", async () => {
  for (const patch of [
    { fingerprint: undefined }, { fingerprint: "computed" }, { fingerprint: "A".repeat(64) },
    { canonical_memory_written: true }, correctionWire, { correction_of: recordId },
  ]) await assert.rejects(submitEvidenceCandidate(input(), config, async () =>
    new Response(JSON.stringify(acknowledgement(patch)), { status: 202 })), error => {
      assert.equal(error.failure.safeErrorCode, "response_contract_error");
      assert.equal(error.failure.retryable, false);
      return true;
    });
});

test("correction proposal preserves exact target hash/version without mutating target authority", async () => {
  let sent;
  const result = await submitEvidenceCandidate({ ...input(), ...correction }, config, async (_url, init) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify(acknowledgement(correctionWire)), { status: 202 });
  });
  for (const [key, value] of Object.entries(correctionWire)) assert.equal(sent[key], value);
  assert.equal(result.correctionOf, recordId);
  assert.equal(result.correctionExpectedContentHash, contentHash);
  assert.equal(result.correctionExpectedVersion, 3);
  assert.equal(result.canonicalPromoted, false);
  assert.equal(result.readbackVerified, false);
  assert.equal(Object.hasOwn(sent, "approve"), false);
});

test("correction requires all preconditions, read permission and safe input before dispatch", async () => {
  let calls = 0;
  const fetch = async () => { calls++; throw new Error("must not dispatch"); };
  for (const patch of [
    { correctionOf: recordId }, { correctionExpectedContentHash: contentHash },
    { ...correction, correctionExpectedVersion: 0 }, { ...correction, correctionExpectedVersion: 2147483648 },
    { ...correction, correctionExpectedVersion: 1.5 }, { ...correction, correctionExpectedContentHash: "A".repeat(64) },
    { ...correction, correctionOf: "not-a-uuid" },
    { ...correction, summary: "Contact owner@example.test to approve this" },
  ]) await assert.rejects(submitEvidenceCandidate({ ...input(), ...patch }, config, fetch));
  await assert.rejects(submitEvidenceCandidate({ ...input(), ...correction }, {
    ...config, grantedScopes: ["memory:evidence-candidate:submit"],
  }, fetch), /require read scope/);
  assert.equal(calls, 0);
  assert.equal(EvidenceCandidateArgsSchema.parse({ ...input(), ...correction }).correctionOf, recordId,
    "a validated numeric UUID remains structural identity, not a phone number");
});

test("correction acknowledgement must echo the complete exact requested precondition", async () => {
  for (const patch of [
    { correction_of: candidateId }, { correction_expected_content_hash: fingerprint },
    { correction_expected_version: 4 }, { correction_expected_version: undefined },
  ]) await assert.rejects(submitEvidenceCandidate({ ...input(), ...correction }, config, async () =>
    new Response(JSON.stringify(acknowledgement({ ...correctionWire, ...patch })), { status: 202 })), error => {
      assert.equal(error.failure.safeErrorCode, "response_contract_error");
      return true;
    });
});

test("conflicting retries and stale correction targets are bounded conflicts without automatic replay", async () => {
  for (const code of ["idempotency_conflict", "correction_target_precondition_failed"]) {
    let calls = 0;
    await assert.rejects(submitEvidenceCandidate({ ...input(), ...correction }, config, async () => {
      calls++;
      return new Response(JSON.stringify({ error: code, private_detail: "must-not-echo" }), { status: 409 });
    }), error => {
      assert.equal(error.failure.safeErrorCode, code);
      assert.equal(error.failure.retryable, false);
      assert.equal(error.message.includes("must-not-echo"), false);
      return true;
    });
    assert.equal(calls, 1);
  }
});
