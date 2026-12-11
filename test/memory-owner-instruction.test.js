"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EvidenceCandidateArgsSchema, submitEvidenceCandidate } = require("../src/tools/memory-evidence-intake.js");
const { memoryTools, executeMemoryTool } = require("../src/tools/memory.js");

const config = {
  baseUrl: "https://pandorasbox-memory.vercel.app",
  oidcToken: "test-oidc-" + "x".repeat(80),
  allowedNamespaces: ["real_life"],
  grantedScopes: ["memory:read", "memory:evidence-candidate:submit"],
  allowMutations: true,
  timeoutMs: 1000,
};

function instruction() {
  return {
    namespace: "real_life",
    projectKey: "mcpmaster-pandoras-box",
    title: "Preferred memory connector",
    summary: "The owner requests Pandora Connect for memory operations.",
    proofStage: "documented",
    evidenceKind: "owner_instruction",
    claim: "Use Pandora Connect for memory; this is a documented preference, not runtime proof.",
    evidenceRefs: [{ type: "user_instruction", ref: "conversation:owner-preference", observed_at: "2026-12-01T03:30:08Z" }],
    provenance: { source_type: "user_instruction", source_locator: "conversation:owner-preference", observed_at: "2026-12-01T03:30:08Z" },
    idempotencyKey: "owner-instruction-contract-20261201",
  };
}

function receipt(input, overrides = {}) {
  return {
    ok: true,
    candidate_id: "11111111-1111-4111-8111-111111111111",
    review_item_id: "22222222-2222-4222-8222-222222222222",
    fingerprint: "a".repeat(64),
    namespace: input.namespace,
    project_id: "7c686cbd-d968-49d5-86cc-918f5e777bd2",
    project_key: input.projectKey,
    status: "pending_review",
    proof_stage: "documented",
    evidence_kind: "owner_instruction",
    idempotency_key: input.idempotencyKey,
    deduplicated: false,
    created_at: "2026-12-01T04:00:00Z",
    canonical_memory_written: false,
    privacy_policy: "metadata_only_v1",
    ...overrides,
  };
}

test("public candidate contract exposes every supported evidence kind", () => {
  const schema = memoryTools["memory.submitEvidenceCandidate"].parameters;
  assert.ok(schema.required.includes("evidenceKind"));
  assert.deepEqual(schema.properties.evidenceKind.enum, [
    "owner_instruction", "documented_context", "verified_build", "verified_preview", "verified_publish", "verified_repair", "repeated_failure",
  ]);
  const parsed = EvidenceCandidateArgsSchema.parse(instruction());
  assert.equal(parsed.evidenceKind, "owner_instruction");
  assert.equal(parsed.proofStage, "documented");
  assert.equal(parsed.evidenceRefs.some(ref => ref.sha256), false);
});

test("documented instructions from new and cached connector schemas reach review-only intake", async () => {
  for (const legacy of [false, true]) {
    const args = instruction();
    if (legacy) delete args.evidenceKind;
    let requests = 0;
    const result = await executeMemoryTool("memory.submitEvidenceCandidate", args, config, async (_url, init) => {
      requests++;
      const body = JSON.parse(init.body);
      assert.equal(body.evidence_kind, "owner_instruction");
      assert.equal(body.proof_stage, "documented");
      assert.equal(body.provenance.source_type, "user_instruction");
      assert.equal(body.evidence_refs[0].type, "user_instruction");
      return new Response(JSON.stringify(receipt(args)), { status: 202 });
    });
    assert.equal(requests, 1);
    assert.equal(result.evidenceKind, "owner_instruction");
    assert.equal(result.proofStage, "documented");
    assert.equal(result.status, "pending_review");
    assert.equal(result.canonicalPromoted, false);
    assert.equal(Object.hasOwn(args, "evidenceKind"), !legacy, "normalization does not mutate plan arguments");
  }
});

test("instruction normalization never repairs explicit invalid kinds or inflates proof", async () => {
  const invalid = [
    { summary: "" },
    { summary: "x".repeat(1801) },
    { evidenceKind: undefined },
    { evidenceKind: null },
    { evidenceKind: "" },
    { evidenceKind: "unknown" },
    { evidenceKind: "verified_build" },
    { proofStage: "implemented" },
    { proofStage: "tested" },
    { proofStage: "deployed" },
    { proofStage: "production_verified" },
    { provenance: { ...instruction().provenance, source_type: "provider_result" } },
    { evidenceRefs: [{ type: "verification_run", ref: "not-an-instruction" }] },
  ];
  for (const overrides of invalid) {
    let requests = 0;
    await assert.rejects(() => submitEvidenceCandidate({ ...instruction(), ...overrides }, config, async () => {
      requests++;
      throw new Error("must not dispatch");
    }), error => {
      assert.equal(error.status, 400);
      const failure = JSON.parse(error.message);
      assert.equal(failure.safeErrorCode, "evidence_candidate_invalid");
      assert.equal(failure.validationCategory, "candidate_validation");
      assert.equal(failure.retryable, false);
      assert.equal(error.message.includes("Preferred memory connector"), false);
      return true;
    });
    assert.equal(requests, 0);
  }
  for (const overrides of [
    { proofStage: "tested" },
    { provenance: { ...instruction().provenance, source_type: "provider_result" } },
    { evidenceRefs: [{ type: "verification_run", ref: "not-an-instruction" }] },
  ]) {
    const args = { ...instruction(), ...overrides };
    delete args.evidenceKind;
    assert.equal(EvidenceCandidateArgsSchema.safeParse(args).success, false);
  }
});

test("instruction success must bind kind, documented stage and review-only status", async () => {
  for (const invalid of [
    { evidence_kind: "verified_build" },
    { proof_stage: "tested" },
    { status: "approved" },
    { canonical_memory_written: true },
  ]) {
    await assert.rejects(() => submitEvidenceCandidate(instruction(), config, async () =>
      new Response(JSON.stringify(receipt(instruction(), invalid)), { status: 202 })), error => {
      assert.equal(JSON.parse(error.message).safeErrorCode, "response_contract_error");
      return true;
    });
  }
});

test("owner instruction replay returns the exact receipt and preserves privacy checks", async () => {
  const saved = receipt(instruction(), { deduplicated: true, created_at: null });
  const result = await submitEvidenceCandidate(instruction(), config, async () =>
    new Response(JSON.stringify(saved), { status: 200 }));
  assert.equal(result.deduplicated, true);
  assert.equal(result.candidateId, saved.candidate_id);
  assert.equal(result.reviewItemId, saved.review_item_id);
  let requests = 0;
  await assert.rejects(() => submitEvidenceCandidate({ ...instruction(), summary: "Email owner@example.com for the record" }, config, async () => {
    requests++;
  }), /candidate rejected/);
  assert.equal(requests, 0);
});
