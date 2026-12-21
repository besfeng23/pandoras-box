"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { sanitizeMemorySearchResponse } = require("../src/tools/memory-response.js");
const { evaluateCanonicalContext } = require("../src/tools/memory-governance.js");
const { executeMemoryTool } = require("../src/tools/memory.js");

const projectId = "7c686cbd-d968-49d5-86cc-918f5e777bd2";
const projectKey = "mcpmaster-pandoras-box";
const recordId = "33333333-3333-4333-8333-333333333333";
const now = "2026-12-09T01:00:00Z";
const config = {
  baseUrl: "https://memory.example.test", oidcToken: "o".repeat(64),
  allowedNamespaces: ["real_life"], grantedScopes: ["memory:read"], timeoutMs: 1000,
};
const source = (enabled, selected) => ({ enabled, eligibleTerms: selected, selectedTerms: selected, omittedTerms: 0, inputTruncated: false, clippedTermCount: 0 });
const queryPlan = {
  schemaVersion: "memory.retrieval-query.v1", mode: "task_aware", maxTerms: 12,
  selectedTerms: 3, eligibleUniqueTerms: 3, omittedUniqueTerms: 0,
  sources: { query: source(true, 1), current_task: source(true, 1), required_capabilities: source(true, 1) },
};
const diagnostics = {
  schema_version: "memory.retrieval-diagnostics.v1", algorithm: "task_aware_lexical",
  embedding_search_used: false, semantic_matches_kind: "legacy_alias_of_returned_records",
  options: {
    include_semantic: { enabled: true, applies_to: "semantic_matches_alias_only" },
    include_open_loops: { enabled: true, applies_to: "top_level_open_loops_only" },
    unsupported_requested: ["include_profiles", "include_recent"],
  },
  limits: {
    max_items: 12, applies_to: ["canonical_records", "semantic_matches", "proposed_records", "open_loops"],
    available_record_count: 1, returned_record_count: 1, records_truncated: false, available_open_loop_count: 0,
    context_packs_independently_bounded: true, context_pack_max_bytes: 12288, original_context_pack_hashes_preserved: true,
  },
};
const typedRecord = {
  id: recordId, recordType: "fact", title: "Verified context", summary: "Scoped, approved test context.",
  canonStatus: "soft_canon", memoryType: "fact", knowledgeSchemaVersion: "m5.v1",
  provenanceSemanticSource: "observation", confidence: 0.9,
  authorityKind: "verified_evidence", authorityRef: "verification:synthetic",
  evidenceRefs: ["verification:synthetic"], observedAt: now, effectiveAt: now,
  promotionBasis: "Verified fixture", relevanceScore: 12, semanticSimilarity: 0.94, authorizationEffect: "none",
};
const contextPack = () => ({
  schemaVersion: "m5.task-aware-retrieval.v1", status: "available", namespace: "real_life",
  project: { id: projectId, projectKey, name: "Pandora" },
  task: { intent: "coding_building", actionMode: "read_only", consequential: false, terms: ["context", "verify", "github"], requiredCapabilities: ["github.read"] },
  authorization: {
    principalKey: "pandora-mcpmaster-production", environment: "production", canRead: true,
    allowedRecordTypes: ["fact", "policy"], allowedTypedClasses: ["fact", "policy"], retrievalDoesNotGrantExecutionAuthority: true,
  },
  policyMemory: [], advisoryMemory: [typedRecord],
  counts: { eligiblePolicy: 0, eligibleAdvisory: 1, returnedPolicy: 0, returnedAdvisory: 1 },
  degradation: { degraded: false, omittedPolicy: 0, omittedAdvisory: 0 },
  invariants: {
    taskAwareBoundedRetrieval: true, rawEventsExcluded: true, advisoryMemoryNeverAuthorizes: true,
    policiesSeparatedFromAdvisoryMemory: true, policyRequiresRuntimeScopeValidityRevocationValidation: true,
    similarityNeverDeterminesAuthority: true, revokedAndSupersededExcludedByDefault: true, grantExpansionPerformed: false,
  },
  warnings: [], asOf: now, contextSha256: "a".repeat(64), maxBytes: 12288, byteSize: 2300,
});
const payload = () => ({
  ok: true, namespace: "real_life", project_id: projectId, project_key: projectKey,
  current_task: "Verify context", intent: "coding_building", action_mode: "read_only", consequential: false,
  required_capabilities: ["github.read"], allowed_typed_classes: ["fact", "policy"], retrieval_does_not_grant_authority: true,
  policy_memory: [], advisory_memory: [typedRecord], task_context: contextPack(),
  latest_context_pack: null, context_pack_freshness: { asOf: now, latestCanonicalAt: now },
  context_pack_degraded: false, context_pack_has_conflicts: false,
  canonical_records: [{
    id: recordId, namespace: "real_life", title: typedRecord.title, body: typedRecord.summary,
    canon_status: "soft_canon", approved: true, memory_type: "fact", record_type: "fact",
    authority_kind: "verified_evidence", authority_ref: "verification:synthetic", authorization_effect: "none",
    created_at: now, updated_at: now,
  }],
  approved_record_count: 1, approved_memory_item_ids: [recordId],
  retrieval_mode: "m5_task_aware_bounded", retrieval_query_plan: queryPlan,
  retrieval_diagnostics: diagnostics, retrieval_telemetry: { persisted: false, reason: "adapter_unavailable" },
  retrieval_reasoning_summary: "Approved scoped lexical context; retrieval never grants authority.", warnings: [],
});

test("search preserves bounded retrieval diagnostics and the original validated task pack", () => {
  const input = payload();
  input.unknown_secret = "must not appear";
  input.retrieval_query_plan = { ...queryPlan, raw_terms: ["must not appear"] };
  const result = sanitizeMemorySearchResponse(input);
  assert.deepEqual(result.retrieval_query_plan, queryPlan);
  assert.deepEqual(result.retrieval_diagnostics, diagnostics);
  assert.deepEqual(result.retrieval_telemetry, { persisted: false, reason: "adapter_unavailable" });
  assert.strictEqual(result.task_context, input.task_context);
  assert.equal(result.task_context.contextSha256, input.task_context.contextSha256);
  assert.equal(result.advisory_memory[0].authorizationEffect, "none");
  assert.equal(result.canonical_records[0].record_type, "fact");
  assert.equal(result.canonical_records[0].authority_ref, "verification:synthetic");
  assert.equal(result.canonical_records[0].authorization_effect, "none");
  assert.equal(Object.hasOwn(result, "unknown_secret"), false);
});

test("hybrid retrieval diagnostics preserve embedding usage and semantic similarity", () => {
  const input = payload();
  input.retrieval_diagnostics = {
    ...diagnostics,
    algorithm: "task_aware_hybrid_semantic",
    embedding_search_used: true,
    semantic_matches_kind: "hybrid_lexical_and_gte_small_embeddings",
    options: {
      ...diagnostics.options,
      include_semantic: { enabled: true, applies_to: "hybrid_semantic_and_alias" },
    },
  };
  const result = sanitizeMemorySearchResponse(input);
  assert.deepEqual(result.retrieval_diagnostics, input.retrieval_diagnostics);
  assert.equal(result.retrieval_diagnostics.embedding_search_used, true);
  assert.equal(result.retrieval_diagnostics.semantic_matches_kind, "hybrid_lexical_and_gte_small_embeddings");
  assert.equal(result.advisory_memory[0].semanticSimilarity, 0.94);
  assert.equal(result.task_context.advisoryMemory[0].semanticSimilarity, 0.94);
});

test("canonical context keeps source diagnostics, scope and typed authority semantics", () => {
  const input = sanitizeMemorySearchResponse(payload());
  const result = evaluateCanonicalContext(input, { now: () => Date.parse(now) });
  assert.equal(result.degraded, false);
  assert.equal(result.canonical[0].recordType, "fact");
  assert.equal(result.canonical[0].authorizationEffect, "none");
  assert.equal(result.project_id, projectId);
  assert.deepEqual(result.retrieval_query_plan, queryPlan);
  assert.deepEqual(result.retrieval_diagnostics, diagnostics);
  assert.strictEqual(result.task_context, input.task_context);
  assert.equal(result.retrieval_does_not_grant_authority, true);
  assert.equal(result.freshnessScope, "query_approved_records");
});

test("server pack degradation and conflicts fail closed even when returned records are fresh", () => {
  for (const field of ["context_pack_degraded", "context_pack_has_conflicts", "task_context"]) {
    const input = payload();
    if (field === "task_context") input.task_context.degradation.degraded = true;
    else input[field] = true;
    const result = evaluateCanonicalContext(sanitizeMemorySearchResponse(input), { now: () => Date.parse(now) });
    assert.equal(result.degraded, true);
    assert.deepEqual(result.canonical, []);
    assert.ok(result.degradedReasons.some(reason => /server-reported/i.test(reason)));
    assert.deepEqual(result.retrieval_query_plan, queryPlan);
  }
});

test("older search responses remain readable without inventing unavailable diagnostics", () => {
  const result = sanitizeMemorySearchResponse({ ok: true, canonical_records: [], warnings: [] });
  assert.equal(Object.hasOwn(result, "retrieval_query_plan"), false);
  assert.equal(Object.hasOwn(result, "task_context"), false);
  const degraded = evaluateCanonicalContext(result);
  assert.equal(degraded.degraded, true);
  assert.equal(Object.hasOwn(degraded, "retrieval_diagnostics"), false);
});

test("typed text follows PostgreSQL Unicode character bounds without altering pack content", () => {
  const input = structuredClone(payload());
  input.task_context.advisoryMemory[0].title = "😀".repeat(180);
  input.task_context.advisoryMemory[0].summary = "😀".repeat(560);
  input.advisory_memory = input.task_context.advisoryMemory;
  const result = sanitizeMemorySearchResponse(input);
  assert.equal(result.task_context.advisoryMemory[0].title, "😀".repeat(180));
  assert.strictEqual(result.task_context, input.task_context);
  input.task_context.advisoryMemory[0].title += "😀";
  assert.throws(() => sanitizeMemorySearchResponse(input));
});

test("typed context rejects authority escalation, project mismatch, undocumented fields and excess size", () => {
  const mutations = [
    value => { value.retrieval_does_not_grant_authority = false; },
    value => { value.retrieval_diagnostics.embedding_search_used = "true"; },
    value => { value.retrieval_query_plan.selectedTerms = 13; },
    value => { value.task_context.project.id = recordId; },
    value => { value.task_context.authorization.canRead = false; },
    value => { value.task_context.invariants.grantExpansionPerformed = true; },
    value => { value.task_context.advisoryMemory[0].authorizationEffect = "authorizes_execution"; },
    value => { value.task_context.private_metadata = { hidden: true }; },
    value => { value.task_context.warnings = Array(40).fill("😀".repeat(200)); },
    value => { value.policy_memory = [{ ...typedRecord, recordType: "policy" }]; },
  ];
  for (const mutate of mutations) {
    const input = structuredClone(payload());
    mutate(input);
    assert.throws(() => sanitizeMemorySearchResponse(input));
  }
});

test("task inputs are forwarded through both public retrieval tools without granting capabilities", async () => {
  for (const tool of ["memory.search", "memory.canonicalContext"]) {
    let sent;
    const result = await executeMemoryTool(tool, {
      namespace: "real_life", projectKey, query: "context", currentTask: "Verify context",
      intent: "coding_building", actionMode: "read_only", consequential: false, requiredCapabilities: ["github.read"],
    }, config, async (_url, init) => {
      sent = JSON.parse(init.body);
      return new Response(JSON.stringify(payload()), { status: 200 });
    });
    assert.equal(sent.intent, "coding_building");
    assert.equal(sent.action_mode, "read_only");
    assert.equal(sent.consequential, false);
    assert.deepEqual(sent.required_capabilities, ["github.read"]);
    assert.equal(result.retrieval_does_not_grant_authority, true);
    assert.equal(result.retrieval_diagnostics.embedding_search_used, false);
  }
});

test("invalid task inputs and wrong response scope are denied", async () => {
  let calls = 0;
  for (const patch of [
    { intent: "unknown" }, { actionMode: "execute_now" }, { consequential: "yes" },
    { requiredCapabilities: ["https://outside.test"] }, { requiredCapabilities: Array(17).fill("github.read") },
    { unexpected: true },
  ]) await assert.rejects(executeMemoryTool("memory.search", { query: "context", ...patch }, config, async () => { calls++; }));
  assert.equal(calls, 0);
  await assert.rejects(executeMemoryTool("memory.search", { query: "context" }, config, async () =>
    new Response(JSON.stringify({ ok: true, namespace: "real_life", project_key: "other-project", canonical_records: [] }))), /requested scope/);
});
