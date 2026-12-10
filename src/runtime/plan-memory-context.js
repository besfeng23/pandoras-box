"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PandoraPlanMemoryContextProvider = void 0;
exports.registryBootstrapHighlight = registryBootstrapHighlight;
exports.canonicalPlanMemoryContextJson = canonicalPlanMemoryContextJson;
exports.hashPlanMemoryContextEnvelope = hashPlanMemoryContextEnvelope;
exports.createUnavailablePlanMemoryContext = createUnavailablePlanMemoryContext;
exports.shouldHydratePlanMemoryContext = shouldHydratePlanMemoryContext;
const node_crypto_1 = require("node:crypto");
const memory_js_1 = require("../tools/memory.js");
const service_config_js_1 = require("./service-config.js");
const DEFAULT_MEMORY_ORIGIN = 'https://pandorasbox-memory.vercel.app';
const CONTEXT_SCHEMA_VERSION = '1.0.0';
const MAX_IDENTIFIER_LENGTH = 240;
const MAX_HIGHLIGHT_LENGTH = 1000;
const MAX_HIGHLIGHTS_PER_KIND = 3;
const MAX_WARNINGS = 10;
const REGISTRY_CONTEXT_MAX_AGE_MS = 5 * 60 * 1000;
const REGISTRY_CONTEXT_FUTURE_SKEW_MS = 30 * 1000;
const REGISTRY_CONTEXT_MAX_BYTES = 12 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const OWNER_REVIEW_KEY_PATTERN = /^[A-Za-z0-9._:-]{16,160}$/;
const SAFE_IDENTIFIER_KEYS = new Set([
    'owner',
    'org',
    'organization',
    'repo',
    'repository',
    'repository_full_name',
    'projectKey',
    'project_key',
    'projectId',
    'project_id',
    'projectRef',
    'project_ref',
    'branch',
    'issue_number',
    'pr_number',
    'deploymentId',
    'deployment_id',
    'teamId',
    'team_id',
    'domain',
]);
function sha256(value) {
    return (0, node_crypto_1.createHash)('sha256').update(value, 'utf8').digest('hex');
}
// Canonical context JSON is compact JSON with array order preserved and every
// object key recursively sorted. The privileged database boundary implements
// the same byte contract with C-collation key order before accepting the hash.
function canonicalPlanMemoryContextJson(value) {
    if (value === null)
        return 'null';
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalPlanMemoryContextJson(item)).join(',')}]`;
    }
    if (typeof value === 'object') {
        return `{${Object.keys(value)
            .sort((left, right) => Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8')))
            .map((key) => `${JSON.stringify(key)}:${canonicalPlanMemoryContextJson(value[key])}`)
            .join(',')}}`;
    }
    if (typeof value === 'string' || typeof value === 'boolean') {
        return JSON.stringify(value);
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
        return JSON.stringify(value);
    }
    throw new TypeError('Plan context contains a non-JSON value');
}
function boundedText(value, maximum = MAX_HIGHLIGHT_LENGTH) {
    if (typeof value !== 'string')
        return undefined;
    const normalized = value.replace(/\s+/g, ' ').trim();
    if (!normalized)
        return undefined;
    return normalized.slice(0, maximum);
}
function safeIdentifiers(args) {
    const identifiers = {};
    for (const [key, value] of Object.entries(args)) {
        if (!SAFE_IDENTIFIER_KEYS.has(key))
            continue;
        if (typeof value !== 'string' && typeof value !== 'number')
            continue;
        const normalized = String(value).replace(/\s+/g, ' ').trim();
        if (!normalized || normalized.length > MAX_IDENTIFIER_LENGTH)
            continue;
        identifiers[key] = normalized;
    }
    return Object.fromEntries(Object.entries(identifiers).sort(([left], [right]) => left.localeCompare(right)));
}
function contextQuery(tool, identifiers) {
    const parts = [`Pandora durable plan context for ${tool}`];
    for (const [key, value] of Object.entries(identifiers)) {
        parts.push(`${key} ${value}`);
    }
    return parts.join('; ').slice(0, 4000);
}
function firstText(record, keys) {
    for (const key of keys) {
        const value = boundedText(record[key]);
        if (value)
            return value;
    }
    return undefined;
}
function collectHighlights(values, keys) {
    if (!Array.isArray(values))
        return [];
    const results = [];
    for (const item of values) {
        if (!item || typeof item !== 'object' || Array.isArray(item))
            continue;
        const text = firstText(item, keys);
        if (text && !results.includes(text))
            results.push(text);
        if (results.length >= MAX_HIGHLIGHTS_PER_KIND)
            break;
    }
    return results;
}
function warningList(values) {
    if (!Array.isArray(values))
        return [];
    return values
        .map((value) => boundedText(value, 300))
        .filter((value) => Boolean(value))
        .slice(0, MAX_WARNINGS);
}
// ContextPack v2 hashes PostgreSQL jsonb::text, not the compact canonical JSON
// used by the plan envelope. This bounded registry-only pack contains strings,
// booleans, nulls and bounded integers; JSONB orders object keys by UTF-8 byte length
// then byte value, and places spaces after separators. Do not generalize this
// serializer to arbitrary numeric Memory content.
function registryPackJsonbText(value) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean'
        || (Number.isSafeInteger(value) && value >= 0))
        return JSON.stringify(value);
    if (Array.isArray(value))
        return `[${value.map(registryPackJsonbText).join(', ')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort((left, right) =>
            Buffer.byteLength(left, 'utf8') - Buffer.byteLength(right, 'utf8')
            || Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8')))
            .map((key) => `${JSON.stringify(key)}: ${registryPackJsonbText(value[key])}`).join(', ')}}`;
    }
    throw new TypeError('Unsupported registry ContextPack value');
}
async function registryBootstrapHighlight(search, input, projectKey, now, baseUrl, memory) {
    // A governed evidence proposal and an exact pending human owner review can
    // bootstrap an otherwise ineligible Memory project. The owner-review path
    // additionally requires an independently read persisted candidate receipt.
    // Registry/context evidence never approves canon or grants human authority.
    const isOwnerReview = input.tool === 'memory.reviewCandidate';
    if (!isOwnerReview && input.tool !== 'memory.submitEvidenceCandidate')
        return undefined;
    if (input.args?.namespace !== 'real_life'
        || new URL(baseUrl).origin !== DEFAULT_MEMORY_ORIGIN)
        return undefined;
    const projectId = input.args?.projectId ?? input.args?.project_id;
    const requestedProjectKey = input.args?.projectKey ?? input.args?.project_key;
    if (typeof projectId !== 'string' || !UUID_PATTERN.test(projectId)
        || typeof requestedProjectKey !== 'string' || requestedProjectKey !== projectKey
        || !/^[a-z0-9][a-z0-9._-]{1,95}$/.test(projectKey)
        || ['projectId', 'project_id'].some((key) => input.args[key] !== undefined && input.args[key] !== projectId)
        || ['projectKey', 'project_key'].some((key) => input.args[key] !== undefined && input.args[key] !== projectKey)
        || search.namespace !== 'real_life'
        || search.project_id !== projectId
        || search.project_key !== projectKey
        || search.approved_record_count !== 0
        || !Array.isArray(search.approved_memory_item_ids) || search.approved_memory_item_ids.length !== 0
        || !Array.isArray(search.canonical_records) || search.canonical_records.length !== 0)
        return undefined;
    const pack = search.latest_context_pack;
    if (!pack || pack.schemaVersion !== '2.0' || pack.status !== 'available'
        || pack.namespace !== 'real_life'
        || pack.project?.id !== projectId || pack.project?.projectKey !== projectKey
        || pack.authorization?.principalKey !== 'pandora-mcpmaster-production'
        || pack.authorization?.environment !== 'production' || pack.authorization?.canRead !== true
        || !Array.isArray(pack.authorization?.allowedRecordTypes) || pack.authorization.allowedRecordTypes.length === 0
        || pack.degradation?.degraded !== false || pack.degradation?.legacyUnscopedPackUsed !== false
        || !Array.isArray(pack.canonicalMemory)
        || !Number.isSafeInteger(pack.counts?.canonicalEligible)
        || pack.counts.canonicalEligible < 0
        || pack.counts.canonicalEligible !== pack.canonicalMemory.length
        || (!isOwnerReview && (pack.freshness?.latestCanonicalAt !== null || pack.counts.canonicalEligible !== 0))
        || (isOwnerReview && pack.counts.canonicalEligible === 0 && pack.freshness?.latestCanonicalAt !== null)
        || (isOwnerReview && pack.counts.canonicalEligible > 0 && (typeof pack.freshness?.latestCanonicalAt !== 'string'
            || !Number.isFinite(Date.parse(pack.freshness.latestCanonicalAt))))
        || ['negativeKnowledge', 'decisions', 'openLoops', 'conflicts']
            .some((key) => !Array.isArray(pack[key]) || pack[key].length !== 0)
        || ['negativeEligible', 'decisionEligible', 'openLoopEligible', 'conflictEligible']
            .some((key) => pack.counts?.[key] !== 0)
        || ['omittedCanonical', 'omittedNegative', 'omittedDecisions', 'omittedOpenLoops', 'omittedConflicts']
            .some((key) => pack.degradation?.[key] !== 0)
        || JSON.stringify(pack.precedence) !== JSON.stringify([
            'authorization', 'negative_knowledge', 'unresolved_conflicts',
            'canonical_memory', 'decisions', 'open_loops',
        ])
        || typeof pack.contextSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(pack.contextSha256)
        || !Number.isSafeInteger(pack.byteSize) || pack.byteSize < 1 || pack.byteSize > REGISTRY_CONTEXT_MAX_BYTES)
        return undefined;
    const asOf = pack.freshness.asOf;
    // The native SQL returns UTC timestamps, including up to six fractional
    // digits. Reject invalid calendar dates and unexpected offset formats.
    if (typeof asOf !== 'string'
        || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(asOf))
        return undefined;
    const asOfMs = Date.parse(asOf);
    if (!Number.isFinite(asOfMs) || !Number.isFinite(now.getTime())
        || new Date(asOfMs).toISOString().slice(0, 19) !== asOf.slice(0, 19)
        || now.getTime() - asOfMs > REGISTRY_CONTEXT_MAX_AGE_MS
        || asOfMs - now.getTime() > REGISTRY_CONTEXT_FUTURE_SKEW_MS)
        return undefined;
    const { contextSha256, byteSize, ...unsignedPack } = pack;
    const serialized = registryPackJsonbText(unsignedPack);
    if (sha256(serialized) !== contextSha256
        || Buffer.byteLength(registryPackJsonbText(pack), 'utf8') > REGISTRY_CONTEXT_MAX_BYTES
        || Buffer.byteLength(registryPackJsonbText({ ...unsignedPack, contextSha256 }), 'utf8') !== byteSize)
        return undefined;
    if (isOwnerReview) {
        const args = input.args;
        if (!UUID_PATTERN.test(args.candidateId ?? '')
            || !UUID_PATTERN.test(args.reviewItemId ?? '')
            || !SHA256_PATTERN.test(args.expectedFingerprint ?? '')
            || !SHA256_PATTERN.test(args.expectedSnapshotSha256 ?? '')
            || args.expectedReviewVersion !== 0
            || args.decision !== 'approve'
            || !['fact', 'outcome'].includes(args.recordType)
            || !pack.authorization.allowedRecordTypes.includes(args.recordType)
            || !Number.isFinite(args.confidence) || args.confidence < 0 || args.confidence > 1
            || typeof args.reason !== 'string' || args.reason.trim().length < 8 || args.reason.length > 2000
            || typeof args.idempotencyKey !== 'string' || !OWNER_REVIEW_KEY_PATTERN.test(args.idempotencyKey))
            return undefined;
        // Independent, scoped, read-only persistence verification. No bearer
        // for human approval is exposed to the plan provider: the owner review
        // endpoint rechecks the human, exact snapshot hash/version and binding
        // inside its transaction when the separately approved plan executes.
        const receipt = await memory.inspect({
            referenceKind: 'candidate',
            namespace: 'real_life',
            projectId, projectKey,
            candidateId: args.candidateId,
            expectedFingerprint: args.expectedFingerprint,
        });
        if (receipt.ok !== true || receipt.found !== true
            || receipt.project_id !== projectId || receipt.project_key !== projectKey
            || receipt.namespace !== 'real_life'
            || receipt.candidate_id !== args.candidateId
            || receipt.review_item_id !== args.reviewItemId
            || receipt.fingerprint !== args.expectedFingerprint
            || receipt.fingerprint_basis !== 'persisted_candidate_and_review'
            || receipt.readback_verified !== true || receipt.content_visible !== true
            || receipt.status !== 'pending_review' || receipt.candidate_status !== 'pending'
            || receipt.persistence_verified !== false || receipt.canonical_memory_written !== false
            || receipt.canonical_eligible !== false || receipt.canonical_state !== 'not_persisted'
            || receipt.correction_of !== undefined
            || receipt.correction_expected_content_hash !== undefined
            || receipt.correction_expected_version !== undefined)
            return undefined;
        return `Scoped pending owner-review receipt: real_life/${projectKey} (${projectId}); candidate ${args.candidateId}; review ${args.reviewItemId}; persisted fingerprint ${receipt.fingerprint}; ContextPack v2 SHA256 ${contextSha256} at ${asOf}; eligible canon ${pack.counts.canonicalEligible}. This is verified read context, not canonical approval. Human owner, exact snapshot SHA/version, one-time execution and audit are independently required.`;
    }
    // An empty project may propose evidence. This is a labeled registry-only
    // highlight, not a synthetic approved Memory item or authorization.
    return `Registry context only: real_life/${projectKey} (${projectId}); production read authorization as of ${asOf}; ContextPack v2 SHA256 ${contextSha256}. No approved Memory history returned. Evidence proposal only; approval remains required.`;
}
function emptyEnvelope(now, tool, identifiers, queryHash, failure) {
    return {
        schemaVersion: CONTEXT_SCHEMA_VERSION,
        status: failure ? 'unavailable' : 'empty',
        source: 'pandora-memory',
        namespace: 'real_life',
        retrievedAt: now.toISOString(),
        queryHash,
        queryBasis: { tool, identifiers },
        counts: {
            projectContext: 0,
            riskWarnings: 0,
            openLoops: 0,
            recentEvents: 0,
            semanticMatches: 0,
        },
        highlights: {
            project: [],
            risks: [],
            openLoops: [],
            recent: [],
            semantic: [],
        },
        warnings: failure ? ['memory_context_unavailable'] : [],
        ...(failure ? { failure } : {}),
    };
}
function hashPlanMemoryContextEnvelope(envelope) {
    return sha256(canonicalPlanMemoryContextJson(envelope));
}
function createUnavailablePlanMemoryContext(input, error, now = new Date()) {
    const identifiers = safeIdentifiers(input.args);
    const queryHash = sha256(contextQuery(input.tool, identifiers));
    const envelope = emptyEnvelope(now, input.tool, identifiers, queryHash, {
        type: error instanceof Error ? error.name : 'unknown',
        ...(error instanceof memory_js_1.PandoraMemoryError && error.status ? { status: error.status } : {}),
    });
    return { envelope, contextHash: hashPlanMemoryContextEnvelope(envelope) };
}
class PandoraPlanMemoryContextProvider {
    constructor(options = {}) {
        this.baseUrl = options.baseUrl || process.env.PANDORA_MEMORY_BASE_URL || DEFAULT_MEMORY_ORIGIN;
        this.timeoutMs = options.timeoutMs || (0, service_config_js_1.resolveMemoryTimeoutMs)(process.env.PANDORA_MEMORY_TIMEOUT_MS);
        this.maxResponseBytes = options.maxResponseBytes || 500000;
        this.fetchFn = options.fetchFn;
        this.now = options.now || (() => new Date());
    }
    async hydrate(vercelOidcToken, input) {
        const identifiers = safeIdentifiers(input.args);
        const query = contextQuery(input.tool, identifiers);
        const queryHash = sha256(query);
        const now = this.now();
        const projectKey = boundedText(input.args?.projectKey ?? input.args?.project_key, MAX_IDENTIFIER_LENGTH);
        if (!projectKey) {
            return createUnavailablePlanMemoryContext(input, new memory_js_1.PandoraMemoryError('Explicit Pandora Memory project identity is required', 400), now);
        }
        try {
            const memory = new memory_js_1.PandoraMemoryMCPServer({
                baseUrl: this.baseUrl,
                oidcToken: vercelOidcToken,
                allowedNamespaces: ['real_life'],
                grantedScopes: ['memory:health', 'memory:read'],
                timeoutMs: this.timeoutMs,
                maxResponseBytes: this.maxResponseBytes,
            }, this.fetchFn);
            const search = await memory.search({
                namespace: 'real_life',
                projectKey,
                query,
                currentTask: `Prepare a durable Pandora plan for ${input.tool}`,
                maxItems: 6,
                includeSemantic: true,
                includeProfiles: true,
                includeRecent: true,
                includeOpenLoops: true,
            });
            const highlights = {
                project: collectHighlights(search.project_context, ['summary', 'title']),
                risks: collectHighlights(search.risk_warnings, ['summary', 'description', 'title']),
                openLoops: collectHighlights(search.open_loops, ['next_action', 'description', 'title']),
                recent: collectHighlights(search.recent_events, ['summary', 'extracted_summary']),
                semantic: collectHighlights(search.semantic_matches, ['summary', 'extracted_summary']),
            };
            const counts = {
                projectContext: search.project_context?.length || 0,
                riskWarnings: search.risk_warnings?.length || 0,
                openLoops: search.open_loops?.length || 0,
                recentEvents: search.recent_events?.length || 0,
                semanticMatches: search.semantic_matches?.length || 0,
            };
            const hasContext = Object.values(counts).some((count) => count > 0)
                || Object.values(highlights).some((items) => items.length > 0);
            const registryHighlight = !hasContext
                ? await registryBootstrapHighlight(search, input, projectKey, this.now(), this.baseUrl, memory)
                : undefined;
            if (registryHighlight)
                highlights.project.push(registryHighlight);
            const warnings = warningList(search.warnings);
            if (registryHighlight) {
                warnings.unshift(input.tool === 'memory.reviewCandidate'
                    ? 'scoped_pending_owner_review_readback; no human decision or canonical authority implied'
                    : 'registry_context_only_for_evidence_candidate; no approved history returned; approval and execution authorization remain required');
                warnings.length = Math.min(warnings.length, MAX_WARNINGS);
            }
            const envelope = {
                schemaVersion: CONTEXT_SCHEMA_VERSION,
                status: hasContext || registryHighlight ? 'available' : 'empty',
                source: 'pandora-memory',
                namespace: 'real_life',
                retrievedAt: now.toISOString(),
                queryHash,
                queryBasis: { tool: input.tool, identifiers },
                counts,
                highlights,
                warnings,
            };
            return {
                envelope,
                contextHash: hashPlanMemoryContextEnvelope(envelope),
                memoryProjectId: typeof search.project_id === 'string' ? search.project_id : null,
                memoryProjectKey: typeof search.project_key === 'string' ? search.project_key : projectKey,
                retrievalLogId: typeof search.retrieval_log_id === 'string' ? search.retrieval_log_id : null,
                approvedMemoryItemIds: Array.isArray(search.approved_memory_item_ids)
                    ? search.approved_memory_item_ids.slice(0, 50)
                    : [],
            };
        }
        catch (error) {
            return createUnavailablePlanMemoryContext(input, error, now);
        }
    }
}
exports.PandoraPlanMemoryContextProvider = PandoraPlanMemoryContextProvider;
function shouldHydratePlanMemoryContext() {
    if (process.env.PANDORA_MEMORY_PLAN_CONTEXT_ENABLED === 'false')
        return false;
    return process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'production';
}
//# sourceMappingURL=plan-memory-context.js.map
