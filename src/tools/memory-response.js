"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sanitizeMemoryHealthResponse = sanitizeMemoryHealthResponse;
exports.isConnectedMemoryStatus = isConnectedMemoryStatus;
exports.sanitizeMemorySearchResponse = sanitizeMemorySearchResponse;
exports.sanitizeMemoryInspectionResponse = sanitizeMemoryInspectionResponse;
const zod_1 = require("zod");
const NamespaceSchema = zod_1.z.enum(['real_life', 'au']);
const IdSchema = zod_1.z.string().trim().min(1).max(200);
const TimestampSchema = zod_1.z.string().trim().min(1).max(80);
const ShortTextSchema = zod_1.z.string().max(4000);
const LongTextSchema = zod_1.z.string().max(50000);
const UuidSchema = zod_1.z.string().uuid();
const Sha256Schema = zod_1.z.string().regex(/^[a-f0-9]{64}$/);
const ProjectKeySchema = zod_1.z.string().regex(/^[a-z0-9][a-z0-9._-]{1,95}$/);
const LifecycleVersionSchema = zod_1.z.number().int().min(1).max(2147483647);
const CountSchema = zod_1.z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const IntentSchema = zod_1.z.enum(['communication', 'research', 'coding_building', 'files', 'device_operations', 'business', 'travel', 'scheduling', 'future_capability', 'general_assistance']);
const ActionModeSchema = zod_1.z.enum(['no_action', 'read_only', 'state_change']);
const CapabilitiesSchema = zod_1.z.array(zod_1.z.string().max(96).regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/)).max(16);
const TypedClassSchema = zod_1.z.enum(['fact', 'pattern', 'policy', 'procedure', 'failure_lesson', 'outcome', 'provider_performance']);
const AuthorizationEffectSchema = zod_1.z.enum(['none', 'requires_exact_runtime_scope_validity_revocation_validation']);
const ActualTimestampSchema = zod_1.z.string().max(80).refine(value => Number.isFinite(Date.parse(value)), { message: 'Invalid Memory timestamp' });
// PostgreSQL left(text,n) bounds Unicode characters, not UTF-16 code units.
const databaseText = maxCharacters => zod_1.z.string().max(maxCharacters * 2).refine(value => [...value].length <= maxCharacters, { message: 'Memory text exceeded its character bound' });
const JsonCollectionSchema = zod_1.z.union([
    zod_1.z.array(zod_1.z.unknown()).max(200),
    zod_1.z.record(zod_1.z.string().max(200), zod_1.z.unknown()),
]);
const ProfileSchema = zod_1.z.object({
    id: IdSchema,
    namespace: NamespaceSchema,
    profile_type: zod_1.z.string().trim().min(1).max(160),
    subject_key: zod_1.z.string().trim().min(1).max(500),
    title: ShortTextSchema.nullable().optional(),
    summary: LongTextSchema.nullable().optional(),
    facts: zod_1.z.array(zod_1.z.unknown()).max(200).optional(),
    preferences: zod_1.z.array(zod_1.z.unknown()).max(200).optional(),
    patterns: zod_1.z.array(zod_1.z.unknown()).max(200).optional(),
    risks: zod_1.z.array(zod_1.z.unknown()).max(200).optional(),
    open_loops: zod_1.z.array(zod_1.z.unknown()).max(200).optional(),
    decisions: zod_1.z.array(zod_1.z.unknown()).max(200).optional(),
    evidence_refs: zod_1.z.array(zod_1.z.unknown()).max(200).optional(),
    confidence: zod_1.z.number().min(0).max(1).nullable().optional(),
    status: zod_1.z.string().max(80).nullable().optional(),
    version: zod_1.z.number().int().min(1).nullable().optional(),
    created_at: TimestampSchema.nullable().optional(),
    updated_at: TimestampSchema.nullable().optional(),
    supersedes_profile_id: IdSchema.nullable().optional(),
    superseded_at: TimestampSchema.nullable().optional(),
}).strip();
const OpenLoopSchema = zod_1.z.object({
    id: IdSchema,
    namespace: NamespaceSchema,
    loop_type: zod_1.z.string().trim().min(1).max(160),
    subject_key: zod_1.z.string().trim().min(1).max(500),
    title: ShortTextSchema.nullable().optional(),
    description: LongTextSchema.nullable().optional(),
    severity: zod_1.z.number().int().min(0).max(10).nullable().optional(),
    status: zod_1.z.string().max(80).nullable().optional(),
    evidence_refs: zod_1.z.array(zod_1.z.unknown()).max(200).nullable().optional(),
    next_action: LongTextSchema.nullable().optional(),
    created_at: TimestampSchema.nullable().optional(),
    updated_at: TimestampSchema.nullable().optional(),
    resolved_at: TimestampSchema.nullable().optional(),
}).strip();
const ContextPackSchema = zod_1.z.object({
    id: IdSchema,
    namespace: NamespaceSchema,
    pack_type: zod_1.z.string().trim().min(1).max(160),
    title: ShortTextSchema,
    summary: LongTextSchema,
    key_points: zod_1.z.array(zod_1.z.unknown()).max(200),
    active_projects: JsonCollectionSchema.nullable().optional(),
    people_map: JsonCollectionSchema.nullable().optional(),
    decisions: JsonCollectionSchema.nullable().optional(),
    risks: JsonCollectionSchema.nullable().optional(),
    open_loops: JsonCollectionSchema.nullable().optional(),
    status: zod_1.z.string().max(80),
    created_at: TimestampSchema,
    updated_at: TimestampSchema,
}).strip();
const ContextPackV2ProjectSchema = zod_1.z.object({
    id: IdSchema,
    name: ShortTextSchema,
    projectKey: zod_1.z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{1,95}$/),
}).strip();
const ContextPackV2AuthorizationSchema = zod_1.z.object({
    allowedRecordTypes: zod_1.z.array(zod_1.z.string().trim().min(1).max(96)).max(100),
    canRead: zod_1.z.literal(true),
    environment: zod_1.z.string().trim().min(1).max(80),
    principalKey: zod_1.z.string().trim().min(1).max(200),
}).strip();
const ContextPackV2DegradationSchema = zod_1.z.object({
    degraded: zod_1.z.boolean(),
    legacyUnscopedPackUsed: zod_1.z.literal(false),
    omittedCanonical: zod_1.z.number().int().min(0),
    omittedConflicts: zod_1.z.number().int().min(0),
    omittedDecisions: zod_1.z.number().int().min(0),
    omittedNegative: zod_1.z.number().int().min(0),
    omittedOpenLoops: zod_1.z.number().int().min(0),
}).strip();
const ContextPackV2FreshnessSchema = zod_1.z.object({
    asOf: TimestampSchema,
    latestCanonicalAt: TimestampSchema.nullable(),
}).strip();
const ContextPackV2CountsSchema = zod_1.z.object({
    canonicalEligible: zod_1.z.number().int().min(0),
    conflictEligible: zod_1.z.number().int().min(0),
    decisionEligible: zod_1.z.number().int().min(0),
    negativeEligible: zod_1.z.number().int().min(0),
    openLoopEligible: zod_1.z.number().int().min(0),
}).strip();
const ContextPackV2CanonicalRecordSchema = zod_1.z.object({
    id: IdSchema,
    contentHash: zod_1.z.string().trim().regex(/^(?:[a-f0-9]{32}|[a-f0-9]{64})$/),
    correlationId: zod_1.z.string().trim().min(1).max(200).optional(),
    sourceRepository: zod_1.z.string().max(200).regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).optional(),
    sourceCommit: zod_1.z.string().regex(/^[a-f0-9]{40}$/i).optional(),
    effectiveAt: TimestampSchema.nullable(),
    recordType: zod_1.z.string().trim().min(1).max(96),
    summary: LongTextSchema,
    title: ShortTextSchema,
    updatedAt: TimestampSchema,
}).strip().refine(record => {
    // Historical Git-backed rows retain their original content identifier. The enclosing pack still requires SHA-256.
    return Boolean((record.sourceRepository && record.sourceCommit) ||
        (record.correlationId && record.contentHash.length === 64));
}, {
    message: "Canonical Memory requires a SHA-256 hash and correlation ID or an exact repository and commit",
});
const ContextPackV2Schema = zod_1.z.object({
    schemaVersion: zod_1.z.literal('2.0'),
    status: zod_1.z.literal('available'),
    namespace: NamespaceSchema,
    project: ContextPackV2ProjectSchema,
    authorization: ContextPackV2AuthorizationSchema,
    canonicalMemory: zod_1.z.array(ContextPackV2CanonicalRecordSchema).max(50),
    negativeKnowledge: zod_1.z.array(zod_1.z.unknown()).max(200),
    decisions: zod_1.z.array(zod_1.z.unknown()).max(200),
    openLoops: zod_1.z.array(zod_1.z.unknown()).max(200),
    conflicts: zod_1.z.array(zod_1.z.unknown()).max(200),
    counts: ContextPackV2CountsSchema,
    precedence: zod_1.z.array(zod_1.z.string().trim().min(1).max(160)).max(20),
    freshness: ContextPackV2FreshnessSchema,
    degradation: ContextPackV2DegradationSchema,
    contextSha256: zod_1.z.string().trim().regex(/^[a-f0-9]{64}$/),
    byteSize: zod_1.z.number().int().min(0).max(12 * 1024),
}).strip();
const GovernedContextPackSchema = zod_1.z.union([ContextPackSchema, ContextPackV2Schema]);
const RecentEventSchema = zod_1.z.object({
    id: IdSchema,
    source: zod_1.z.string().trim().min(1).max(160),
    source_ref: zod_1.z.string().max(2000).nullable().optional(),
    extracted_summary: LongTextSchema.nullable().optional(),
    summary: LongTextSchema.nullable().optional(),
    importance: zod_1.z.number().int().min(0).max(10).nullable().optional(),
    sensitivity: zod_1.z.enum(['low', 'medium', 'high', 'private']).nullable().optional(),
    status: zod_1.z.string().max(80),
    created_at: TimestampSchema,
    updated_at: TimestampSchema,
    confidence_score: zod_1.z.number().min(0).max(1).nullable().optional(),
    retrieval_weight: zod_1.z.number().min(0).max(1).nullable().optional(),
    retrieval_count: zod_1.z.number().int().min(0).optional(),
    positive_feedback_count: zod_1.z.number().int().min(0).optional(),
    negative_feedback_count: zod_1.z.number().int().min(0).optional(),
    superseded_by_memory_id: IdSchema.nullable().optional(),
}).strip();
const SemanticMatchSchema = zod_1.z.object({
    id: IdSchema,
    source: zod_1.z.string().max(160).optional(),
    source_ref: zod_1.z.string().max(2000).nullable().optional(),
    summary: LongTextSchema.nullable().optional(),
    extracted_summary: LongTextSchema.nullable().optional(),
    score: zod_1.z.number().min(0).max(1).optional(),
    confidence: zod_1.z.number().min(0).max(1).optional(),
    confidence_score: zod_1.z.number().min(0).max(1).nullable().optional(),
    retrieval_weight: zod_1.z.number().min(0).max(1).nullable().optional(),
    created_at: TimestampSchema.nullable().optional(),
    updated_at: TimestampSchema.nullable().optional(),
}).strip();
/**
 * Governed record shape. `canonical_records` is optional so a Memory
 * deployment that predates approval-state reporting still parses; the
 * governance layer treats its absence as a fail-closed condition rather than
 * inferring trust.
 */
const CanonicalRecordSchema = zod_1.z.object({
    id: IdSchema,
    namespace: NamespaceSchema.optional(),
    title: ShortTextSchema.nullable().optional(),
    body: LongTextSchema.nullable().optional(),
    canon_status: zod_1.z.string().trim().min(1).max(80),
    approved: zod_1.z.boolean(),
    memory_type: zod_1.z.string().max(80).nullable().optional(),
    strength: zod_1.z.string().max(80).nullable().optional(),
    confidence: zod_1.z.number().min(0).max(1).nullable().optional(),
    source_summary: LongTextSchema.nullable().optional(),
    record_type: zod_1.z.string().max(96).nullable().optional(),
    authority_kind: zod_1.z.string().max(96).nullable().optional(),
    authority_ref: zod_1.z.string().max(2000).nullable().optional(),
    authorization_effect: AuthorizationEffectSchema.optional(),
    provenance: zod_1.z.record(zod_1.z.string().max(200), zod_1.z.unknown()).nullable().optional(),
    created_at: TimestampSchema.nullable().optional(),
    updated_at: TimestampSchema.nullable().optional(),
}).strip();
const ProposedRecordSchema = zod_1.z.object({
    id: zod_1.z.string().uuid(),
    review_item_id: zod_1.z.string().uuid(),
    namespace: NamespaceSchema,
    project_id: zod_1.z.string().uuid(),
    project_key: zod_1.z.string().regex(/^[a-z0-9][a-z0-9._-]{1,95}$/),
    title: zod_1.z.string().min(1).max(200),
    summary: zod_1.z.string().min(1).max(1800),
    proof_stage: zod_1.z.enum(['documented', 'implemented', 'tested', 'deployed', 'production_verified']),
    evidence_kind: zod_1.z.enum(['owner_instruction', 'verified_build', 'verified_preview', 'verified_publish', 'verified_repair', 'repeated_failure']),
    status: zod_1.z.literal('pending_review'),
    approved: zod_1.z.literal(false),
    canonical: zod_1.z.literal(false),
    created_at: zod_1.z.string().datetime({ offset: true }),
    source_ref: zod_1.z.string().min(1).max(512),
}).strip().superRefine((record, ctx) => {
    if (record.evidence_kind === 'owner_instruction' && record.proof_stage !== 'documented') {
        ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, message: 'Owner instructions are documented proposals only' });
    }
    if (!['pandora', 'projectos'].some(source => record.source_ref.startsWith(`${source}-evidence:${record.project_id}:`))) {
        ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, message: 'Proposed evidence source does not match its project' });
    }
});
const RiskWarningSchema = zod_1.z.union([ProfileSchema, OpenLoopSchema]);
const HealthResponseSchema = zod_1.z.object({
    ok: zod_1.z.boolean(),
    project: zod_1.z.string().max(160).optional(),
    status: zod_1.z.string().max(160).optional(),
}).strip();
const QuerySourceSchema = zod_1.z.object({
    enabled: zod_1.z.boolean(),
    eligibleTerms: CountSchema,
    selectedTerms: zod_1.z.number().int().min(0).max(12),
    omittedTerms: CountSchema,
    inputTruncated: zod_1.z.boolean(),
    clippedTermCount: CountSchema,
}).strip();
const QueryPlanSchema = zod_1.z.object({
    schemaVersion: zod_1.z.literal('memory.retrieval-query.v1'),
    mode: zod_1.z.enum(['query_only', 'task_aware']),
    maxTerms: zod_1.z.literal(12),
    selectedTerms: zod_1.z.number().int().min(0).max(12),
    eligibleUniqueTerms: CountSchema,
    omittedUniqueTerms: CountSchema,
    sources: zod_1.z.object({
        query: QuerySourceSchema,
        current_task: QuerySourceSchema,
        required_capabilities: QuerySourceSchema,
    }).strip(),
}).strip();
const RetrievalDiagnosticsSchema = zod_1.z.object({
    schema_version: zod_1.z.literal('memory.retrieval-diagnostics.v1'),
    algorithm: zod_1.z.enum(['task_aware_lexical', 'scoped_lexical_recency', 'task_aware_hybrid_semantic', 'scoped_hybrid_semantic']),
    embedding_search_used: zod_1.z.boolean(),
    semantic_matches_kind: zod_1.z.enum(['legacy_alias_of_returned_records', 'hybrid_lexical_and_gte_small_embeddings']),
    options: zod_1.z.object({
        include_semantic: zod_1.z.object({ enabled: zod_1.z.boolean(), applies_to: zod_1.z.enum(['semantic_matches_alias_only', 'hybrid_semantic_and_alias']) }).strip(),
        include_open_loops: zod_1.z.object({ enabled: zod_1.z.boolean(), applies_to: zod_1.z.literal('top_level_open_loops_only') }).strip(),
        unsupported_requested: zod_1.z.array(zod_1.z.enum(['include_profiles', 'include_recent'])).max(2),
    }).strip(),
    limits: zod_1.z.object({
        max_items: zod_1.z.number().int().min(1).max(50),
        applies_to: zod_1.z.array(zod_1.z.enum(['canonical_records', 'semantic_matches', 'proposed_records', 'open_loops'])).max(4),
        available_record_count: CountSchema,
        returned_record_count: zod_1.z.number().int().min(0).max(50),
        records_truncated: zod_1.z.boolean(),
        available_open_loop_count: CountSchema,
        context_packs_independently_bounded: zod_1.z.literal(true),
        context_pack_max_bytes: zod_1.z.literal(12288),
        original_context_pack_hashes_preserved: zod_1.z.literal(true),
    }).strip(),
}).strip();
const TypedEvidenceRefSchema = zod_1.z.union([
    zod_1.z.string().min(1).max(2048),
    zod_1.z.object({
        type: zod_1.z.string().max(96).optional(),
        ref: zod_1.z.string().min(1).max(2048),
        sha256: Sha256Schema.optional(),
        artifact_class: zod_1.z.string().max(96).optional(),
        observed_at: ActualTimestampSchema.optional(),
    }).strict(),
]);
const TypedRecordSchema = zod_1.z.object({
    id: IdSchema,
    recordType: TypedClassSchema,
    title: databaseText(180),
    summary: databaseText(560),
    canonStatus: zod_1.z.enum(['hard_canon', 'soft_canon']),
    memoryType: zod_1.z.string().max(80).optional(),
    knowledgeSchemaVersion: zod_1.z.literal('m5.v1').optional(),
    provenanceSemanticSource: zod_1.z.string().max(160).optional(),
    confidence: zod_1.z.number().min(0).max(1).optional(),
    authorityKind: zod_1.z.string().max(96).optional(),
    authorityRef: zod_1.z.string().max(2000).optional(),
    evidenceRefs: zod_1.z.array(TypedEvidenceRefSchema).max(100).optional(),
    observedAt: ActualTimestampSchema.optional(),
    effectiveAt: ActualTimestampSchema.optional(),
    promotionBasis: databaseText(420).optional(),
    correctionOf: UuidSchema.optional(),
    relevanceScore: zod_1.z.number().finite().optional(),
    semanticSimilarity: zod_1.z.number().finite().optional(),
    taskTextMatch: zod_1.z.boolean().optional(),
    authorizationEffect: AuthorizationEffectSchema,
    requiresRuntimeAuthorizationValidation: zod_1.z.literal(true).optional(),
}).strict().superRefine((record, ctx) => {
    if (record.recordType === 'policy'
        ? record.authorizationEffect !== 'requires_exact_runtime_scope_validity_revocation_validation' || record.requiresRuntimeAuthorizationValidation !== true
        : record.authorizationEffect !== 'none' || record.requiresRuntimeAuthorizationValidation !== undefined) {
        ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, message: 'Memory retrieval cannot establish execution authority' });
    }
});
const TaskContextSchema = zod_1.z.object({
    schemaVersion: zod_1.z.literal('m5.task-aware-retrieval.v1'),
    status: zod_1.z.literal('available'),
    namespace: NamespaceSchema,
    project: zod_1.z.object({ id: UuidSchema, projectKey: ProjectKeySchema, name: ShortTextSchema }).strict(),
    task: zod_1.z.object({
        intent: IntentSchema, actionMode: ActionModeSchema, consequential: zod_1.z.boolean(),
        terms: zod_1.z.array(zod_1.z.string().min(1).max(128)).max(12),
        requiredCapabilities: CapabilitiesSchema,
    }).strict(),
    authorization: zod_1.z.object({
        principalKey: zod_1.z.string().min(1).max(200), environment: zod_1.z.string().min(1).max(80),
        canRead: zod_1.z.literal(true),
        allowedRecordTypes: zod_1.z.array(zod_1.z.string().min(1).max(96)).max(100),
        allowedTypedClasses: zod_1.z.array(TypedClassSchema).max(7),
        retrievalDoesNotGrantExecutionAuthority: zod_1.z.literal(true),
    }).strict(),
    policyMemory: zod_1.z.array(TypedRecordSchema).max(50),
    advisoryMemory: zod_1.z.array(TypedRecordSchema).max(50),
    counts: zod_1.z.object({ eligiblePolicy: CountSchema, eligibleAdvisory: CountSchema, returnedPolicy: CountSchema, returnedAdvisory: CountSchema }).strict(),
    degradation: zod_1.z.object({ degraded: zod_1.z.boolean(), omittedPolicy: CountSchema, omittedAdvisory: CountSchema }).strict(),
    invariants: zod_1.z.object({
        taskAwareBoundedRetrieval: zod_1.z.literal(true), rawEventsExcluded: zod_1.z.literal(true),
        advisoryMemoryNeverAuthorizes: zod_1.z.literal(true), policiesSeparatedFromAdvisoryMemory: zod_1.z.literal(true),
        policyRequiresRuntimeScopeValidityRevocationValidation: zod_1.z.literal(true), similarityNeverDeterminesAuthority: zod_1.z.literal(true),
        revokedAndSupersededExcludedByDefault: zod_1.z.literal(true), grantExpansionPerformed: zod_1.z.literal(false),
    }).strict(),
    warnings: zod_1.z.array(zod_1.z.string().max(500)).max(100),
    asOf: ActualTimestampSchema,
    contextSha256: Sha256Schema,
    maxBytes: zod_1.z.number().int().min(1).max(12288),
    byteSize: zod_1.z.number().int().min(1).max(12288),
}).strict().superRefine((pack, ctx) => {
    if (pack.policyMemory.some(record => record.recordType !== 'policy') ||
        pack.advisoryMemory.some(record => record.recordType === 'policy') ||
        [...pack.policyMemory, ...pack.advisoryMemory].some(record => !pack.authorization.allowedTypedClasses.includes(record.recordType)) ||
        Buffer.byteLength(JSON.stringify(pack), 'utf8') > 12288) {
        ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, message: 'Invalid bounded typed Memory context' });
    }
});
const SearchResponseSchema = zod_1.z.object({
    ok: zod_1.z.literal(true),
    namespace: NamespaceSchema.optional(),
    project_id: zod_1.z.string().uuid().optional(),
    project_key: zod_1.z.string().trim().min(1).max(96).optional(),
    retrieval_log_id: zod_1.z.string().uuid().nullable().optional(),
    approved_memory_item_ids: zod_1.z.array(zod_1.z.string().uuid()).max(50).default([]),
    current_task: zod_1.z.string().max(2000).nullable().optional(),
    intent: IntentSchema.optional(),
    action_mode: ActionModeSchema.optional(),
    consequential: zod_1.z.boolean().optional(),
    required_capabilities: CapabilitiesSchema.optional(),
    allowed_typed_classes: zod_1.z.array(TypedClassSchema).max(7).optional(),
    retrieval_does_not_grant_authority: zod_1.z.literal(true).optional(),
    policy_memory: zod_1.z.array(TypedRecordSchema).max(50).optional(),
    advisory_memory: zod_1.z.array(TypedRecordSchema).max(50).optional(),
    task_context: TaskContextSchema.nullable().optional(),
    adaptive_profile: zod_1.z.array(ProfileSchema).max(50).default([]),
    style_profile: zod_1.z.array(ProfileSchema).max(50).default([]),
    project_context: zod_1.z.array(ProfileSchema).max(50).default([]),
    people_context: zod_1.z.array(ProfileSchema).max(50).default([]),
    risk_warnings: zod_1.z.array(RiskWarningSchema).max(100).default([]),
    open_loops: zod_1.z.array(OpenLoopSchema).max(50).default([]),
    latest_context_pack: GovernedContextPackSchema.nullable().optional(),
    context_pack_freshness: ContextPackV2FreshnessSchema.nullable().optional(),
    context_pack_degraded: zod_1.z.boolean().optional(),
    context_pack_has_conflicts: zod_1.z.boolean().optional(),
    recent_events: zod_1.z.array(RecentEventSchema).max(50).default([]),
    semantic_matches: zod_1.z.array(SemanticMatchSchema).max(50).default([]),
    canonical_records: zod_1.z.array(CanonicalRecordSchema).max(50).optional(),
    proposed_records: zod_1.z.array(ProposedRecordSchema).max(50).default([]),
    approved_record_count: zod_1.z.number().int().min(0).optional(),
    requested_canon_statuses: zod_1.z.array(zod_1.z.string().max(80)).max(10).optional(),
    retrieval_mode: zod_1.z.string().max(80).optional(),
    retrieval_reasoning_summary: zod_1.z.string().max(4000).optional(),
    retrieval_query_plan: QueryPlanSchema.optional(),
    retrieval_diagnostics: RetrievalDiagnosticsSchema.optional(),
    retrieval_telemetry: zod_1.z.object({ persisted: zod_1.z.boolean(), reason: zod_1.z.enum(['adapter_unavailable', 'write_failed']).nullable() }).strip().optional(),
    legacy_retrieval_mode: zod_1.z.string().max(80).optional(),
    warnings: zod_1.z.array(zod_1.z.string().max(500)).max(100).default([]),
}).strip().superRefine((response, ctx) => {
    if (response.canonical_records?.some(record => record.namespace !== undefined && record.namespace !== response.namespace) ||
        response.policy_memory?.some(record => record.recordType !== 'policy') ||
        response.advisory_memory?.some(record => record.recordType === 'policy')) {
        ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, message: 'Memory scope or policy separation mismatch' });
    }
    if (response.task_context && (response.task_context.namespace !== response.namespace ||
        response.task_context.project.id !== response.project_id || response.task_context.project.projectKey !== response.project_key ||
        response.task_context.task.intent !== response.intent || response.task_context.task.actionMode !== response.action_mode)) {
        ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, message: 'Task context does not match the requested scope' });
    }
    if (response.proposed_records.some(record =>
        record.namespace !== response.namespace ||
        record.project_id !== response.project_id ||
        record.project_key !== response.project_key)) {
        ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, message: 'Proposed evidence escaped the requested scope' });
    }
});
const InspectionBase = {
    ok: zod_1.z.literal(true),
    namespace: NamespaceSchema,
    project_id: UuidSchema,
    project_key: ProjectKeySchema,
    retrieval_does_not_grant_authority: zod_1.z.literal(true),
};
const CandidateIdentity = {
    ...InspectionBase,
    schema_version: zod_1.z.literal('memory.candidate-receipt.v1'),
    candidate_id: UuidSchema,
};
const MissingCandidateSchema = zod_1.z.object({
    ...CandidateIdentity,
    found: zod_1.z.literal(false),
    readback_verified: zod_1.z.literal(false),
    canonical_memory_written: zod_1.z.literal(false),
}).strip();
const CandidateReceiptSchema = zod_1.z.object({
    ...CandidateIdentity,
    found: zod_1.z.literal(true),
    review_item_id: UuidSchema,
    fingerprint: Sha256Schema,
    fingerprint_basis: zod_1.z.literal('persisted_candidate_and_review'),
    correction_of: UuidSchema.optional(),
    correction_expected_content_hash: Sha256Schema.optional(),
    correction_expected_version: LifecycleVersionSchema.optional(),
    status: zod_1.z.enum(['pending_review', 'needs_clarification', 'blocked_namespace_mismatch', 'blocked_sensitive', 'blocked_policy', 'approved_for_append', 'rejected', 'archived']),
    candidate_status: zod_1.z.string().regex(/^[a-z_]{1,48}$/),
    proof_stage: zod_1.z.enum(['documented', 'implemented', 'tested', 'deployed', 'production_verified']),
    evidence_kind: zod_1.z.enum(['owner_instruction', 'verified_build', 'verified_preview', 'verified_publish', 'verified_repair', 'repeated_failure']),
    created_at: ActualTimestampSchema,
    review_updated_at: ActualTimestampSchema,
    source_ref: zod_1.z.string().min(1).max(300),
    content_visible: zod_1.z.boolean(),
    title: zod_1.z.string().min(1).max(200).nullable(),
    summary: zod_1.z.string().min(1).max(1800).nullable(),
    readback_verified: zod_1.z.literal(true),
    persistence_verified: zod_1.z.boolean(),
    persisted_memory_item_id: UuidSchema.nullable(),
    canonical_memory_written: zod_1.z.boolean(),
    canonical_memory_item_id: UuidSchema.nullable(),
    canonical_eligible: zod_1.z.boolean(),
    canonical_state: zod_1.z.enum(['not_persisted', 'current', 'unapproved', 'superseded', 'revoked', 'not_retrievable']),
}).strip().superRefine((receipt, ctx) => {
    const correction = [receipt.correction_of, receipt.correction_expected_content_hash, receipt.correction_expected_version];
    const invalid =
        (correction.some(value => value !== undefined) && correction.some(value => value === undefined)) ||
        (receipt.content_visible ? receipt.title === null || receipt.summary === null : receipt.title !== null || receipt.summary !== null) ||
        (receipt.status.startsWith('blocked_') && receipt.content_visible) ||
        (receipt.evidence_kind === 'owner_instruction' && receipt.proof_stage !== 'documented') ||
        !['pandora', 'projectos'].some(source => receipt.source_ref.startsWith(`${source}-evidence:${receipt.project_id}:`)) ||
        (receipt.persistence_verified ? receipt.persisted_memory_item_id === null || !['approved_for_append', 'archived'].includes(receipt.status)
            : receipt.persisted_memory_item_id !== null || receipt.canonical_memory_item_id !== null || receipt.canonical_state !== 'not_persisted') ||
        (receipt.canonical_memory_written ? !receipt.persistence_verified || receipt.canonical_memory_item_id !== receipt.persisted_memory_item_id : receipt.canonical_memory_item_id !== null) ||
        (receipt.canonical_eligible && (!receipt.canonical_memory_written || !receipt.persistence_verified)) ||
        receipt.canonical_eligible !== (receipt.canonical_state === 'current');
    if (invalid) ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, message: 'Candidate receipt persistence or authority mismatch' });
});
const CandidateInspectionSchema = zod_1.z.union([MissingCandidateSchema, CandidateReceiptSchema]);
const RecordIdentity = {
    ...InspectionBase,
    schema_version: zod_1.z.literal('memory.record-read.v1'),
    record_id: UuidSchema,
    history_supported: zod_1.z.literal(false),
    successor_resolution_supported: zod_1.z.literal(false),
};
const MissingRecordSchema = zod_1.z.object({
    ...RecordIdentity,
    found: zod_1.z.literal(false),
}).strip();
const RecordInspectionSchema = zod_1.z.union([
    MissingRecordSchema,
    zod_1.z.object({
        ...RecordIdentity,
        found: zod_1.z.literal(true),
        record_type: zod_1.z.string().min(1).max(96),
        memory_type: zod_1.z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
        title: zod_1.z.string().max(800),
        body: zod_1.z.string().max(16000),
        body_truncated: zod_1.z.boolean(),
        original_body_bytes: CountSchema,
        provenance: zod_1.z.object({
            sourceType: zod_1.z.string().max(96).optional(),
            sourceLocator: zod_1.z.string().max(1000).optional(),
            semanticSource: zod_1.z.string().max(96).optional(),
            observedAt: ActualTimestampSchema.optional(),
        }).strip(),
        content_hash: Sha256Schema.nullable(),
        lifecycle_version: LifecycleVersionSchema.nullable(),
        canon_status: zod_1.z.enum(['hard_canon', 'soft_canon']),
        canonical_eligible: zod_1.z.literal(true),
        approved_at: ActualTimestampSchema,
        created_at: ActualTimestampSchema,
        updated_at: ActualTimestampSchema,
        correction_metadata_ready: zod_1.z.boolean(),
        correction_ready: zod_1.z.boolean(),
        correction_unavailable_reason: zod_1.z.enum(['lifecycle_metadata_unavailable', 'record_body_truncated', 'proposal_scope_not_allowed']).nullable(),
    }).strip().superRefine((record, ctx) => {
        const bytes = Buffer.byteLength(record.body, 'utf8');
        const metadataReady = record.content_hash !== null && record.lifecycle_version !== null;
        if (bytes > 16000 || Buffer.byteLength(record.title, 'utf8') > 800 || record.original_body_bytes < bytes ||
            record.body_truncated !== (record.original_body_bytes > bytes) || record.correction_metadata_ready !== metadataReady ||
            (record.correction_ready && (!metadataReady || record.body_truncated || record.correction_unavailable_reason !== null)) ||
            (!record.correction_ready && record.correction_unavailable_reason === null)) {
            ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, message: 'Record inspection content or lifecycle mismatch' });
        }
    }),
]);

function sanitizeMemoryInspectionResponse(input, reference) {
    const result = (reference.referenceKind === 'candidate' ? CandidateInspectionSchema : RecordInspectionSchema).parse(input);
    if (result.namespace !== reference.namespace ||
        (reference.projectId && result.project_id !== reference.projectId) ||
        (reference.projectKey && result.project_key !== reference.projectKey) ||
        (reference.referenceKind === 'candidate'
            ? result.candidate_id !== reference.candidateId || (result.found && reference.expectedFingerprint && result.fingerprint !== reference.expectedFingerprint)
            : result.record_id !== reference.recordId || (result.found && reference.expectedContentHash && result.content_hash !== reference.expectedContentHash))) {
        throw new Error('Memory inspection identity mismatch');
    }
    return result;
}
function isConnectedMemoryStatus(status) {
    return status === "pandora-connected" || status === "projectos-connected";
}
function sanitizeMemoryHealthResponse(input) {
    return HealthResponseSchema.parse(input);
}
function sanitizeMemorySearchResponse(input) {
    const result = SearchResponseSchema.parse(input);
    // A versioned context hash describes the original server pack. The strict
    // nested schema above validates every field; preserve that validated object
    // rather than reconstructing it or claiming a hash over a filtered pack.
    if (result.task_context) result.task_context = input.task_context;
    return result;
}
//# sourceMappingURL=memory-response.js.map
