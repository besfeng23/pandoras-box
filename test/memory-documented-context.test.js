"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EvidenceCandidateArgsSchema, submitEvidenceCandidate } = require("../src/tools/memory-evidence-intake.js");
const { executeMemoryTool } = require("../src/tools/memory.js");
const { executeTool } = require("../src/runtime/tool-catalog.js");
const { sanitizeMemorySearchResponse } = require("../src/tools/memory-response.js");
const { evaluateCanonicalContext } = require("../src/tools/memory-governance.js");

const projectId = "7c686cbd-d968-49d5-86cc-918f5e777bd2";
const projectKey = "mcpmaster-pandoras-box";
const config = {
  baseUrl: "https://pandorasbox-memory.vercel.app",
  oidcToken: "test-oidc-" + "x".repeat(80),
  allowedNamespaces: ["real_life"],
  grantedScopes: ["memory:read", "memory:evidence-candidate:submit"],
  allowMutations: true,
  timeoutMs: 1000,
};

function correspondence() {
  return {
    namespace: "real_life",
    projectKey,
    title: "Source-backed correspondence",
    summary: "A provider referred an inquiry to an assessment process; eligibility remains unanswered.",
    proofStage: "documented",
    evidenceKind: "documented_context",
    claim: "The source documents a process referral without a licensing offer or valuation.",
    evidenceRefs: [{ type: "source_reference", ref: "mail-message:synthetic-reference" }],
    provenance: {
      source_type: "business_correspondence",
      source_locator: "mail-message:synthetic-reference",
      observed_at: "2026-12-01T03:00:00Z",
    },
    idempotencyKey: "documented-context-contract-20261201",
  };
}

function receipt(input, overrides = {}) {
  return {
    ok: true,
    candidate_id: "11111111-1111-4111-8111-111111111111",
    review_item_id: "22222222-2222-4222-8222-222222222222",
    namespace: input.namespace,
    project_id: projectId,
    project_key: input.projectKey,
    status: "pending_review",
    proof_stage: "documented",
    evidence_kind: "documented_context",
    idempotency_key: input.idempotencyKey,
    deduplicated: false,
    created_at: "2026-12-01T04:00:00Z",
    canonical_memory_written: false,
    privacy_policy: "metadata_only_v1",
    ...overrides,
  };
}

test("explicit and cached-schema correspondence remains source-bound documented context", async () => {
  for (const legacy of [false, true]) {
    const args = correspondence();
    if (legacy) delete args.evidenceKind;
    let calls = 0;
    const result = await executeMemoryTool("memory.submitEvidenceCandidate", args, config, async (_url, init) => {
      calls++;
      const body = JSON.parse(init.body);
      assert.equal(body.evidence_kind, "documented_context");
      assert.equal(body.proof_stage, "documented");
      assert.equal(body.evidence_refs[0].ref, body.provenance.source_locator);
      assert.equal(body.provenance.source_type, "business_correspondence");
      return new Response(JSON.stringify(receipt(args)), { status: 202 });
    });
    assert.equal(calls, 1);
    assert.equal(result.evidenceKind, "documented_context");
    assert.equal(result.proofStage, "documented");
    assert.equal(result.status, "pending_review");
    assert.equal(result.canonicalPromoted, false);
    assert.equal(Object.hasOwn(args, "evidenceKind"), !legacy);
  }
});

test("documented context cannot repair explicit invalid kinds, unbound sources or stronger proof", async () => {
  const original = correspondence();
  const invalid = [
    { evidenceKind: undefined }, { evidenceKind: null }, { evidenceKind: "" }, { evidenceKind: "unknown" },
    { evidenceKind: "owner_instruction" }, { evidenceKind: "verified_build" },
    ...["implemented", "tested", "deployed", "production_verified"].map(proofStage => ({ proofStage })),
    { evidenceRefs: [{ type: "email", ref: original.provenance.source_locator }] },
    { evidenceRefs: [{ type: "source_reference", ref: "a-different-source" }] },
    { provenance: { ...original.provenance, source_locator: "a-different-source" } },
    { provenance: { ...original.provenance, observed_at: "not-a-timestamp" } },
  ];
  for (const patch of invalid) {
    let calls = 0;
    await assert.rejects(() => submitEvidenceCandidate({ ...original, ...patch }, config, async () => {
      calls++;
      throw new Error("must not dispatch");
    }), error => {
      const failure = JSON.parse(error.message);
      assert.equal(error.status, 400);
      assert.equal(failure.safeErrorCode, "evidence_candidate_invalid");
      assert.equal(failure.retryable, false);
      return true;
    });
    assert.equal(calls, 0);
  }
  for (const patch of invalid.filter(patch => !Object.hasOwn(patch, "evidenceKind"))) {
    const args = { ...original, ...patch };
    delete args.evidenceKind;
    assert.equal(EvidenceCandidateArgsSchema.safeParse(args).success, false);
  }
  const normalized = EvidenceCandidateArgsSchema.parse({
    ...original,
    evidenceRefs: [{ type: " source_reference ", ref: " mail-message:synthetic-reference " }],
  });
  assert.equal(normalized.evidenceRefs[0].ref, normalized.provenance.source_locator);
});

test("owner instruction compatibility retains precedence and rejects incomplete instruction signals", () => {
  const args = correspondence();
  delete args.evidenceKind;
  const owner = {
    ...args,
    provenance: { ...args.provenance, source_type: "user_instruction" },
    evidenceRefs: [...args.evidenceRefs, { type: "user_instruction", ref: "conversation:synthetic-instruction" }],
  };
  assert.equal(EvidenceCandidateArgsSchema.parse(owner).evidenceKind, "owner_instruction");
  const incomplete = { ...owner, evidenceRefs: args.evidenceRefs };
  assert.equal(EvidenceCandidateArgsSchema.safeParse(incomplete).success, false);
  for (const input of [owner, incomplete]) {
    const spacedInstruction = {
      ...input,
      provenance: { ...input.provenance, source_type: " user_instruction " },
    };
    assert.equal(EvidenceCandidateArgsSchema.safeParse(spacedInstruction).success, false);
  }
  const explicitlyContext = { ...incomplete, evidenceKind: "documented_context" };
  assert.equal(EvidenceCandidateArgsSchema.parse(explicitlyContext).evidenceKind, "documented_context");
});

test("documented correspondence retains privacy, namespace, scope and mutation guards", async () => {
  const args = correspondence();
  for (const [input, configuration] of [
    [{ ...args, summary: "Contact example@example.com" }, config],
    [{ ...args, namespace: "au" }, config],
    [args, { ...config, grantedScopes: ["memory:read", "memory:write"] }],
  ]) {
    let calls = 0;
    await assert.rejects(() => submitEvidenceCandidate(input, configuration, async () => {
      calls++;
      throw new Error("must not dispatch");
    }));
    assert.equal(calls, 0);
  }
  await assert.rejects(() => executeTool("memory.submitEvidenceCandidate", args, {
    memory: { ...config, allowMutations: false },
  }), /Memory mutations are disabled/);
});

test("documented context receipt cannot substitute kind, proof, project or canonical status", async () => {
  const args = correspondence();
  for (const patch of [
    { evidence_kind: "owner_instruction" }, { proof_stage: "tested" },
    { status: "approved" }, { canonical_memory_written: true },
    { project_key: "a-different-project" },
  ]) {
    await assert.rejects(() => submitEvidenceCandidate(args, config, async () =>
      new Response(JSON.stringify(receipt(args, patch)), { status: 202 })), error => {
      assert.equal(JSON.parse(error.message).safeErrorCode, "response_contract_error");
      return true;
    });
  }
  const replay = receipt(args, { deduplicated: true, created_at: null });
  const saved = await submitEvidenceCandidate(args, config, async () =>
    new Response(JSON.stringify(replay), { status: 200 }));
  assert.equal(saved.deduplicated, true);
  assert.equal(saved.candidateId, replay.candidate_id);
  assert.equal(saved.reviewItemId, replay.review_item_id);
});

function proposedResponse(patch = {}) {
  const args = correspondence();
  return {
    ok: true,
    namespace: "real_life",
    project_id: projectId,
    project_key: projectKey,
    canonical_records: [],
    approved_record_count: 0,
    proposed_records: [{
      id: "11111111-1111-4111-8111-111111111111",
      review_item_id: "22222222-2222-4222-8222-222222222222",
      namespace: "real_life",
      project_id: projectId,
      project_key: projectKey,
      title: args.title,
      summary: args.summary,
      proof_stage: "documented",
      evidence_kind: "documented_context",
      status: "pending_review",
      approved: false,
      canonical: false,
      created_at: "2026-12-01T04:00:00Z",
      source_ref: `pandora-evidence:${projectId}:documented-context-contract-20261201`,
      ...patch,
    }],
  };
}

test("documented correspondence recall stays opt-in, unapproved and outside canonical freshness", async () => {
  const payload = proposedResponse();
  const clean = sanitizeMemorySearchResponse(payload);
  const context = evaluateCanonicalContext(clean);
  assert.equal(context.proposed[0].memoryType, "evidence_candidate");
  assert.equal(context.proposed[0].provenance.evidenceKind, "documented_context");
  assert.equal(context.proposed[0].trust, "proposed");
  assert.equal(context.proposed[0].approved, false);
  assert.deepEqual(context.canonical, []);
  assert.equal(context.freshestRecordAt, null);
  assert.equal(context.degraded, true);
  for (const includeProposed of [false, true]) {
    let sent;
    const result = await executeMemoryTool("memory.search", {
      query: "correspondence", includeProposed,
    }, config, async (_url, init) => {
      sent = JSON.parse(init.body);
      return new Response(JSON.stringify(payload), { status: 200 });
    });
    assert.equal(sent.include_proposed, includeProposed);
    assert.equal(result.proposed_records.length, includeProposed ? 1 : 0);
  }
  for (const patch of [
    { proof_stage: "tested" }, { proof_stage: "production_verified" },
    { approved: true }, { canonical: true }, { project_key: "other-project" },
  ]) assert.throws(() => sanitizeMemorySearchResponse(proposedResponse(patch)));
});
