"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { executeMemoryTool, memoryTools } = require("../src/tools/memory.js");
const { getToolManifest } = require("../src/runtime/tool-manifest.js");
const { sanitizeMemoryInspectionResponse } = require("../src/tools/memory-response.js");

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
  allowedNamespaces: ["real_life"], grantedScopes: ["memory:read"],
  timeoutMs: 1000, maxResponseBytes: 500000,
};
const candidateReference = {
  referenceKind: "candidate", namespace: "real_life", projectId, projectKey,
  candidateId, expectedFingerprint: fingerprint,
};
const recordReference = {
  referenceKind: "record", namespace: "real_life", projectId, projectKey,
  recordId, expectedContentHash: contentHash,
};
const response = body => new Response(JSON.stringify(body), { status: 200 });
const receipt = (patch = {}) => ({
  ok: true, found: true, schema_version: "memory.candidate-receipt.v1",
  candidate_id: candidateId, review_item_id: reviewId,
  namespace: "real_life", project_id: projectId, project_key: projectKey,
  fingerprint, fingerprint_basis: "persisted_candidate_and_review",
  status: "pending_review", candidate_status: "pending_review",
  proof_stage: "documented", evidence_kind: "owner_instruction",
  created_at: timestamp, review_updated_at: timestamp,
  source_ref: `pandora-evidence:${projectId}:owner-instruction-plugin-20261209`,
  content_visible: true, title: "Owner preference", summary: "Retain verified project decisions.",
  readback_verified: true, persistence_verified: false,
  persisted_memory_item_id: null, canonical_memory_written: false,
  canonical_memory_item_id: null, canonical_eligible: false, canonical_state: "not_persisted",
  retrieval_does_not_grant_authority: true,
  ...patch,
});
const record = (patch = {}) => ({
  ok: true, found: true, schema_version: "memory.record-read.v1", record_id: recordId,
  namespace: "real_life", project_id: projectId, project_key: projectKey,
  record_type: "fact", memory_type: "fact", title: "Verified decision", body: "Verified scoped context.",
  body_truncated: false, original_body_bytes: Buffer.byteLength("Verified scoped context."),
  provenance: { sourceType: "verified_evidence", sourceLocator: "verification:synthetic", observedAt: timestamp },
  content_hash: contentHash, lifecycle_version: 2, canon_status: "soft_canon", canonical_eligible: true,
  approved_at: timestamp, created_at: timestamp, updated_at: timestamp,
  correction_metadata_ready: true, correction_ready: true, correction_unavailable_reason: null,
  history_supported: false, successor_resolution_supported: false, retrieval_does_not_grant_authority: true,
  ...patch,
});

test("inspection is one registered read tool with an explicit scoped reference", () => {
  const manifest = getToolManifest("memory.inspect");
  assert.equal(manifest.mutation, false);
  assert.equal(manifest.risk, "read");
  assert.deepEqual(manifest.requiredProviderScopes, ["memory:read"]);
  const schema = memoryTools["memory.inspect"].parameters;
  assert.deepEqual(schema.required, ["referenceKind", "namespace"]);
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.oneOf.length, 2);
});

test("candidate receipt uses the fixed inspection route, exact scope and read-after-save fingerprint", async () => {
  let request;
  const result = await executeMemoryTool("memory.inspect", candidateReference, config, async (url, init) => {
    request = { url, init, body: JSON.parse(init.body) };
    return response(receipt({ raw_excerpt: "hidden", metadata: { arbitrary: "hidden" } }));
  });
  assert.equal(request.url, "https://memory.example.test/api/pandora/memory/inspect");
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.redirect, "error");
  assert.equal(new Headers(request.init.headers).get("x-pandora-vercel-oidc"), config.oidcToken);
  assert.deepEqual(request.body, {
    reference_kind: "candidate", namespace: "real_life", project_id: projectId, project_key: projectKey,
    candidate_id: candidateId, expected_fingerprint: fingerprint,
  });
  assert.equal(result.readback_verified, true);
  assert.equal(result.fingerprint, fingerprint);
  assert.equal(result.canonical_memory_written, false);
  assert.equal(result.canonical_eligible, false);
  assert.equal(Object.hasOwn(result, "raw_excerpt"), false);
  assert.equal(Object.hasOwn(result, "metadata"), false);
});

test("invalid or unauthorized inspection never reaches the provider", async () => {
  const invalid = [
    { ...candidateReference, namespace: "au" },
    { ...candidateReference, namespace: undefined },
    { ...candidateReference, projectId: undefined, projectKey: undefined },
    { ...candidateReference, recordId },
    { ...candidateReference, expectedContentHash: contentHash },
    { ...candidateReference, candidateId: "../other" },
    { ...candidateReference, expectedFingerprint: "A".repeat(64) },
    { ...candidateReference, action: "approve" },
    { ...recordReference, candidateId },
    { ...recordReference, recordId: undefined },
  ];
  let calls = 0;
  const fetch = async () => { calls++; throw new Error("must not dispatch"); };
  for (const args of invalid) await assert.rejects(executeMemoryTool("memory.inspect", args, config, fetch));
  await assert.rejects(executeMemoryTool("memory.inspect", candidateReference, { ...config, grantedScopes: ["memory:health"] }, fetch), /read scope/);
  assert.equal(calls, 0);
});

test("receipt identity, fingerprint and authority mismatches fail closed without echoing content", async () => {
  for (const patch of [
    { candidate_id: recordId }, { namespace: "au" }, { project_id: recordId }, { project_key: "other-project" },
    { fingerprint: contentHash }, { fingerprint_basis: "computed_from_request" }, { readback_verified: false },
    { canonical_memory_written: true }, { canonical_eligible: true }, { canonical_state: "current" },
    { persistence_verified: true }, { status: "approved" }, { status: "blocked_sensitive" },
    { correction_of: recordId }, { retrieval_does_not_grant_authority: false },
  ]) {
    await assert.rejects(executeMemoryTool("memory.inspect", candidateReference, config, async () => response(receipt(patch))), error => {
      assert.equal(error.code, "inspection_response_invalid");
      assert.equal(error.status, 502);
      assert.equal(error.message.includes("Owner preference"), false);
      return true;
    });
  }
});

test("exact receipt separates current review state, persisted linkage and canonical eligibility", () => {
  for (const status of ["pending_review", "needs_clarification", "rejected", "archived"]) {
    const result = sanitizeMemoryInspectionResponse(receipt({ status }), candidateReference);
    assert.equal(result.status, status);
    assert.equal(result.canonical_eligible, false);
  }
  for (const state of ["current", "superseded", "revoked", "not_retrievable"]) {
    const result = sanitizeMemoryInspectionResponse(receipt({
      status: "approved_for_append", persistence_verified: true, persisted_memory_item_id: recordId,
      canonical_memory_written: true, canonical_memory_item_id: recordId,
      canonical_state: state, canonical_eligible: state === "current",
    }), candidateReference);
    assert.equal(result.canonical_memory_item_id, recordId);
    assert.equal(result.canonical_eligible, state === "current");
  }
  const blocked = sanitizeMemoryInspectionResponse(receipt({ status: "blocked_sensitive", content_visible: false, title: null, summary: null }), candidateReference);
  assert.equal(blocked.title, null);
  assert.equal(blocked.summary, null);
});

test("missing candidate is an unverified scoped result without implied canonical deletion", async () => {
  const missing = {
    ok: true, found: false, schema_version: "memory.candidate-receipt.v1",
    namespace: "real_life", project_id: projectId, project_key: projectKey, candidate_id: candidateId,
    readback_verified: false, canonical_memory_written: false, retrieval_does_not_grant_authority: true,
  };
  const result = await executeMemoryTool("memory.inspect", candidateReference, config, async () => response(missing));
  assert.deepEqual(result, missing);
});

test("record inspection carries the current hash/version and only the bounded provenance projection", async () => {
  let sent;
  const result = await executeMemoryTool("memory.inspect", recordReference, config, async (_url, init) => {
    sent = JSON.parse(init.body);
    return response(record({ metadata: { hidden: true }, provenance: { sourceType: "verified_evidence", sourceLocator: "verification:synthetic", raw: "hidden" } }));
  });
  assert.equal(sent.reference_kind, "record");
  assert.equal(sent.record_id, recordId);
  assert.equal(sent.expected_content_hash, contentHash);
  assert.equal(Object.hasOwn(sent, "candidate_id"), false);
  assert.equal(result.content_hash, contentHash);
  assert.equal(result.lifecycle_version, 2);
  assert.equal(result.correction_ready, true);
  assert.equal(result.history_supported, false);
  assert.equal(result.successor_resolution_supported, false);
  assert.equal(Object.hasOwn(result, "metadata"), false);
  assert.equal(Object.hasOwn(result.provenance, "raw"), false);
});

test("record inspection rejects scope, lifecycle, UTF-8 bounds and truncation lies", () => {
  for (const patch of [
    { record_id: candidateId }, { project_key: "other-project" }, { content_hash: fingerprint },
    { lifecycle_version: 2147483648 }, { lifecycle_version: 0 }, { canonical_eligible: false },
    { canon_status: "draft" }, { correction_metadata_ready: false }, { correction_unavailable_reason: "unknown" },
    { body: "😀".repeat(5000), original_body_bytes: 20000 }, { original_body_bytes: 2 },
    { body_truncated: true }, { correction_ready: false }, { history_supported: true },
  ]) assert.throws(() => sanitizeMemoryInspectionResponse(record(patch), recordReference));
});

test("old metadata, truncated content and read-only grants remain readable without claiming correction readiness", () => {
  const noHash = { ...recordReference, expectedContentHash: undefined };
  const older = sanitizeMemoryInspectionResponse(record({
    content_hash: null, lifecycle_version: null, correction_metadata_ready: false,
    correction_ready: false, correction_unavailable_reason: "lifecycle_metadata_unavailable",
  }), noHash);
  assert.equal(older.correction_ready, false);
  const truncated = sanitizeMemoryInspectionResponse(record({
    original_body_bytes: 17000, body_truncated: true,
    correction_ready: false, correction_unavailable_reason: "record_body_truncated",
  }), recordReference);
  assert.equal(truncated.correction_ready, false);
  const readOnly = sanitizeMemoryInspectionResponse(record({ correction_ready: false, correction_unavailable_reason: "proposal_scope_not_allowed" }), recordReference);
  assert.equal(readOnly.body, record().body);
});

test("inspection errors remain bounded and a content conflict is never retried", async () => {
  let calls = 0;
  await assert.rejects(executeMemoryTool("memory.inspect", recordReference, config, async () => {
    calls++;
    return new Response(JSON.stringify({ error: "record_content_hash_mismatch", private: "do-not-echo" }), { status: 409 });
  }), error => {
    assert.equal(error.code, "record_content_hash_mismatch");
    assert.equal(error.message.includes("do-not-echo"), false);
    return true;
  });
  assert.equal(calls, 1);
  await assert.rejects(executeMemoryTool("memory.inspect", recordReference, { ...config, timeoutMs: 250 }, async () => {
    throw new Error("private-provider-url-and-token");
  }), error => {
    assert.equal(error.message, "Pandora Memory request failed");
    assert.equal(error.code, "provider_transport_error");
    return true;
  });
});
