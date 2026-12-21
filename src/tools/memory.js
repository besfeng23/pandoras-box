"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.memoryTools = exports.PandoraMemoryMCPServer = exports.PandoraMemoryError = void 0;
exports.executeMemoryTool = executeMemoryTool;
const zod_1 = require("zod");
const memory_response_1 = require("./memory-response");
const memory_governance_1 = require("./memory-governance");
const memory_evidence_intake_1 = require("./memory-evidence-intake");
const memory_owner_review_1 = require("./memory-owner-review");
const memory_always_on_1 = require("./memory-always-on");
// Leave headroom beyond the Memory proxy's 15-second request deadline.
const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_MAX_RESPONSE_BYTES = 500000;
const DEFAULT_CANONICAL_MAX_AGE_MS = 86_400_000;
const SAFE_READ_MAX_ATTEMPTS = 3;
const SAFE_READ_BACKOFF_MS = [125, 350];
const MAX_RETRY_AFTER_MS = 2_000;
const NamespaceSchema = zod_1.z.enum(['real_life', 'au']);
const ProjectKeySchema = zod_1.z.string().trim().regex(/^[a-z0-9][a-z0-9._-]{1,95}$/);
const UuidSchema = zod_1.z.string().uuid().transform(value => value.toLowerCase());
const FingerprintSchema = zod_1.z.string().regex(/^[a-f0-9]{64}$/);
const TaskContextFields = {
    intent: zod_1.z.enum(['communication', 'research', 'coding_building', 'files', 'device_operations', 'business', 'travel', 'scheduling', 'future_capability', 'general_assistance']).optional(),
    actionMode: zod_1.z.enum(['no_action', 'read_only', 'state_change']).optional(),
    consequential: zod_1.z.boolean().optional(),
    requiredCapabilities: zod_1.z.array(zod_1.z.string().max(96).regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/)).max(16).optional(),
};
const RuntimeConfigurationSchema = zod_1.z.object({
    baseUrl: zod_1.z.string().min(1),
    oidcToken: zod_1.z.string().min(64),
    allowedNamespaces: zod_1.z.array(NamespaceSchema).min(1),
    grantedScopes: zod_1.z.array(zod_1.z.string().trim().min(1)).min(1),
    timeoutMs: zod_1.z.number().int().min(250).max(30000).default(DEFAULT_TIMEOUT_MS),
    maxResponseBytes: zod_1.z.number().int().min(1024).max(2000000).default(DEFAULT_MAX_RESPONSE_BYTES),
});
const SearchArgsSchema = zod_1.z.object({
    namespace: NamespaceSchema.default('real_life'),
    projectKey: ProjectKeySchema.default('mcpmaster-pandoras-box'),
    query: zod_1.z.string().trim().min(1).max(4000),
    currentTask: zod_1.z.string().trim().min(1).max(2000).optional(),
    maxItems: zod_1.z.number().int().min(1).max(50).default(12),
    includeSemantic: zod_1.z.boolean().default(true),
    includeProfiles: zod_1.z.boolean().default(true),
    includeRecent: zod_1.z.boolean().default(true),
    includeOpenLoops: zod_1.z.boolean().default(true),
    includeProposed: zod_1.z.boolean().default(false),
    ...TaskContextFields,
}).strict();
const CanonicalContextArgsSchema = zod_1.z.object({
    namespace: NamespaceSchema.default('real_life'),
    projectKey: ProjectKeySchema.default('mcpmaster-pandoras-box'),
    query: zod_1.z.string().trim().min(1).max(4000),
    currentTask: zod_1.z.string().trim().min(1).max(2000).optional(),
    maxItems: zod_1.z.number().int().min(1).max(50).default(25),
    /** Approved records older than this force a degraded result. */
    maxAgeMs: zod_1.z.number().int().min(60000).default(DEFAULT_CANONICAL_MAX_AGE_MS),
    /** Include unreviewed drafts in the response for reviewer inspection. */
    includeProposed: zod_1.z.boolean().default(false),
    ...TaskContextFields,
}).strict();
const InspectionScopeFields = {
    namespace: NamespaceSchema,
    projectId: UuidSchema.optional(),
    projectKey: ProjectKeySchema.optional(),
};
const InspectArgsSchema = zod_1.z.discriminatedUnion('referenceKind', [
    zod_1.z.object({
        ...InspectionScopeFields,
        referenceKind: zod_1.z.literal('candidate'),
        candidateId: UuidSchema,
        expectedFingerprint: FingerprintSchema.optional(),
    }).strict(),
    zod_1.z.object({
        ...InspectionScopeFields,
        referenceKind: zod_1.z.literal('record'),
        recordId: UuidSchema,
        expectedContentHash: FingerprintSchema.optional(),
    }).strict(),
]).refine(value => value.projectId || value.projectKey, { message: 'projectId or projectKey is required' });
function normalizeHttpsOrigin(value) {
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw new PandoraMemoryError('Pandora Memory origin is invalid');
    }
    if (url.protocol !== 'https:'
        || url.username
        || url.password
        || url.search
        || url.hash
        || (url.pathname !== '/' && url.pathname !== '')) {
        throw new PandoraMemoryError('Pandora Memory origin must be an HTTPS origin without credentials, path, query, or fragment');
    }
    return url.origin;
}
function retryableReadStatus(status) {
    return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}
function isSafeMemoryErrorCode(value) {
    if (typeof value !== 'string' || value.length > 64)
        return false;
    if (!/^[a-z][a-z0-9]*(?:_[a-z0-9]+){0,4}$/.test(value))
        return false;
    if (/^(?:sb_(?:publishable|secret)_|gh[pousr]_|github_pat_|vercel_|vck_|vcp_|sk[_-]|xox[a-z]-)/i.test(value))
        return false;
    return !/^[a-f0-9]{32,}$/i.test(value);
}
function extractSafeMemoryErrorCode(responseText) {
    let payload;
    try {
        payload = JSON.parse(responseText);
    }
    catch {
        return undefined;
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        return undefined;
    const nestedError = payload.error && typeof payload.error === 'object' && !Array.isArray(payload.error)
        ? payload.error
        : undefined;
    const candidates = [
        payload.safeErrorCode,
        payload.safe_error_code,
        payload.errorCode,
        payload.error_code,
        payload.code,
        typeof payload.error === 'string' ? payload.error : undefined,
        nestedError?.safeErrorCode,
        nestedError?.safe_error_code,
        nestedError?.errorCode,
        nestedError?.error_code,
        nestedError?.code,
    ];
    return candidates.find(isSafeMemoryErrorCode);
}
function retryAfterMs(response) {
    const raw = response.headers?.get?.('retry-after')?.trim();
    if (!raw)
        return null;
    if (/^\d+$/.test(raw))
        return Math.min(Number(raw) * 1000, MAX_RETRY_AFTER_MS);
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed))
        return null;
    return Math.min(Math.max(parsed - Date.now(), 0), MAX_RETRY_AFTER_MS);
}
function retryDelayMs(attempt, response) {
    const retryAfter = response ? retryAfterMs(response) : null;
    if (retryAfter !== null)
        return retryAfter;
    return SAFE_READ_BACKOFF_MS[Math.min(attempt - 1, SAFE_READ_BACKOFF_MS.length - 1)] ?? 0;
}
function sleep(ms) {
    return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}
function declaredResponseLength(response) {
    const raw = response.headers?.get('content-length')?.trim();
    if (!raw || !/^\d+$/.test(raw))
        return undefined;
    const value = Number(raw);
    return Number.isSafeInteger(value) ? value : undefined;
}
async function readBoundedResponseBody(response, maxResponseBytes) {
    const declaredLength = declaredResponseLength(response);
    if (declaredLength !== undefined && declaredLength > maxResponseBytes) {
        throw new PandoraMemoryError('Pandora Memory response exceeded size limit');
    }
    if (!response.body?.getReader) {
        const text = await response.text();
        if (Buffer.byteLength(text, 'utf8') > maxResponseBytes) {
            throw new PandoraMemoryError('Pandora Memory response exceeded size limit');
        }
        return text;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytesRead = 0;
    let text = '';
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            if (!value)
                continue;
            bytesRead += value.byteLength;
            if (bytesRead > maxResponseBytes) {
                await reader.cancel?.('Pandora Memory response exceeded size limit');
                throw new PandoraMemoryError('Pandora Memory response exceeded size limit');
            }
            text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
        return text;
    }
    finally {
        reader.releaseLock?.();
    }
}
class PandoraMemoryError extends Error {
    constructor(message, status, code) {
        super(message);
        this.name = 'PandoraMemoryError';
        this.status = status;
        if (isSafeMemoryErrorCode(code))
            this.code = code;
    }
}
exports.PandoraMemoryError = PandoraMemoryError;
class PandoraMemoryMCPServer {
    constructor(configuration, fetchFn = globalThis.fetch) {
        const parsed = RuntimeConfigurationSchema.parse(configuration);
        this.config = { ...parsed, baseUrl: normalizeHttpsOrigin(parsed.baseUrl) };
        this.fetchFn = fetchFn;
    }
    async health() {
        const raw = (0, memory_response_1.sanitizeMemoryHealthResponse)(await this.request('/api/pandora/health', 'GET'));
        return {
            ok: raw.ok,
            project: raw.project,
            status: raw.status,
            origin: this.config.baseUrl,
            authentication: 'vercel_oidc',
        };
    }
    async search(input) {
        input = SearchArgsSchema.parse(input);
        if (!this.config.grantedScopes.includes('memory:read')) {
            throw new PandoraMemoryError('Pandora Memory read scope is not granted', 403, 'scope_not_allowed');
        }
        if (!this.config.allowedNamespaces.includes(input.namespace)) {
            throw new PandoraMemoryError(`Pandora Memory namespace is not allowed: ${input.namespace}`, 403, 'namespace_not_allowed');
        }
        const result = (0, memory_response_1.sanitizeMemorySearchResponse)(await this.request('/api/pandora/memory/search', 'POST', {
            namespace: input.namespace,
            project_key: input.projectKey,
            query: input.query,
            current_task: input.currentTask,
            max_items: input.maxItems,
            include_semantic: input.includeSemantic,
            include_profiles: input.includeProfiles,
            include_recent: input.includeRecent,
            include_open_loops: input.includeOpenLoops,
            include_proposed: input.includeProposed,
            intent: input.intent,
            action_mode: input.actionMode,
            consequential: input.consequential,
            required_capabilities: input.requiredCapabilities,
        }));
        if ((result.namespace !== undefined && result.namespace !== input.namespace) ||
            (result.project_key !== undefined && result.project_key !== input.projectKey)) {
            throw new PandoraMemoryError('Pandora Memory response does not match the requested scope', 502, 'response_scope_mismatch');
        }
        if (input.includeProposed && result.proposed_records.length > 0 &&
            (result.namespace !== input.namespace || result.project_key !== input.projectKey)) {
            throw new PandoraMemoryError('Pandora Memory proposed records do not match the requested scope', 502, 'response_scope_mismatch');
        }
        return input.includeProposed ? result : { ...result, proposed_records: [] };
    }
    async inspect(input) {
        const parsed = InspectArgsSchema.safeParse(input);
        if (!parsed.success) {
            throw new PandoraMemoryError('Pandora Memory inspection requires one exact scoped candidate or record reference', 400, 'inspection_input_invalid');
        }
        input = parsed.data;
        if (!this.config.grantedScopes.includes('memory:read')) {
            throw new PandoraMemoryError('Pandora Memory read scope is not granted', 403, 'scope_not_allowed');
        }
        if (!this.config.allowedNamespaces.includes(input.namespace)) {
            throw new PandoraMemoryError('Pandora Memory namespace is not allowed', 403, 'namespace_not_allowed');
        }
        const raw = await this.request('/api/pandora/memory/inspect', 'POST', {
            reference_kind: input.referenceKind,
            namespace: input.namespace,
            project_id: input.projectId,
            project_key: input.projectKey,
            ...(input.referenceKind === 'candidate'
                ? { candidate_id: input.candidateId, expected_fingerprint: input.expectedFingerprint }
                : { record_id: input.recordId, expected_content_hash: input.expectedContentHash }),
        });
        try {
            return (0, memory_response_1.sanitizeMemoryInspectionResponse)(raw, input);
        }
        catch {
            // Do not echo untrusted provider values or arbitrary schema errors.
            throw new PandoraMemoryError('Pandora Memory inspection response did not match the requested identity and contract', 502, 'inspection_response_invalid');
        }
    }
    /**
     * Recover governed project context in one operation.
     *
     * Pandora's-Box must not rebuild project state from a raw relevance list, so
     * this returns an explicitly governed package: approved records only, with
     * conflicts surfaced and a degraded flag that tells the caller to fall back
     * to GitHub and Supabase instead of executing on weak memory.
     */
    async canonicalContext(input) {
        input = CanonicalContextArgsSchema.parse(input);
        const search = await this.search(SearchArgsSchema.parse({
            namespace: input.namespace,
            projectKey: input.projectKey,
            query: input.query,
            currentTask: input.currentTask,
            maxItems: input.maxItems,
            includeProposed: input.includeProposed,
            intent: input.intent,
            actionMode: input.actionMode,
            consequential: input.consequential,
            requiredCapabilities: input.requiredCapabilities,
        }));
        const context = (0, memory_governance_1.evaluateCanonicalContext)(search, {
            maxAgeMs: input.maxAgeMs,
        });
        // Drafts are only disclosed on request, and never as canonical context.
        return input.includeProposed ? context : { ...context, proposed: [] };
    }
    async request(path, method, body) {
        // This transport is used only by health/search/inspection reads. Evidence-candidate
        // mutations use the separate intake adapter and are never blind-retried.
        const deadline = Date.now() + this.config.timeoutMs;
        let lastFailure = null;
        for (let attempt = 1; attempt <= SAFE_READ_MAX_ATTEMPTS; attempt += 1) {
            const remainingMs = deadline - Date.now();
            if (remainingMs <= 0)
                break;
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), remainingMs);
            try {
                const response = await this.fetchFn(`${this.config.baseUrl}${path}`, {
                    method,
                    headers: {
                        'X-Pandora-Vercel-OIDC': this.config.oidcToken,
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        'User-Agent': 'MCPMaster-Pandora-Memory/2.2',
                    },
                    body: body ? JSON.stringify(body) : undefined,
                    signal: controller.signal,
                    redirect: 'error',
                });
                const text = await readBoundedResponseBody(response, this.config.maxResponseBytes);
                if (!response.ok) {
                    const failure = new PandoraMemoryError(`Pandora Memory request failed with ${response.status}`, response.status, extractSafeMemoryErrorCode(text));
                    if (!retryableReadStatus(response.status) || attempt >= SAFE_READ_MAX_ATTEMPTS)
                        throw failure;
                    lastFailure = failure;
                    const delayMs = retryDelayMs(attempt, response);
                    if (delayMs >= deadline - Date.now())
                        throw failure;
                    await sleep(delayMs);
                    continue;
                }
                if (!text.trim()) {
                    throw new PandoraMemoryError('Pandora Memory returned an empty response');
                }
                try {
                    return JSON.parse(text);
                }
                catch {
                    throw new PandoraMemoryError('Pandora Memory returned invalid JSON');
                }
            }
            catch (error) {
                if (error instanceof PandoraMemoryError)
                    throw error;
                const failure = error instanceof Error && error.name === 'AbortError'
                    ? new PandoraMemoryError('Pandora Memory request timed out')
                    : new PandoraMemoryError('Pandora Memory request failed', undefined, 'provider_transport_error');
                lastFailure = failure;
                if (attempt >= SAFE_READ_MAX_ATTEMPTS)
                    throw failure;
                const delayMs = retryDelayMs(attempt);
                if (delayMs >= deadline - Date.now())
                    throw failure;
                await sleep(delayMs);
            }
            finally {
                clearTimeout(timeout);
            }
        }
        throw lastFailure || new PandoraMemoryError('Pandora Memory request timed out');
    }
}
exports.PandoraMemoryMCPServer = PandoraMemoryMCPServer;
const TaskContextParameters = {
    intent: {
        type: 'string',
        enum: ['communication', 'research', 'coding_building', 'files', 'device_operations', 'business', 'travel', 'scheduling', 'future_capability', 'general_assistance'],
        description: 'Task domain for retrieval within the existing project grant; does not enable capabilities',
    },
    actionMode: { type: 'string', enum: ['no_action', 'read_only', 'state_change'], description: 'Intended task mode for retrieval relevance. This is not execution approval' },
    consequential: { type: 'boolean', description: 'Whether the intended task is consequential; retrieves relevant lessons and policies without granting authority' },
    requiredCapabilities: {
        type: 'array', maxItems: 16,
        items: { type: 'string', maxLength: 96, pattern: '^[a-z][a-z0-9_]*\\.[a-z][a-z0-9_]*$' },
        description: 'Capability names relevant to the task, such as github.read. Existing project grants still control retrieval',
    },
};
exports.memoryTools = {
    ...memory_owner_review_1.ownerReviewTools,
    ...memory_always_on_1.alwaysOnMemoryTools,
    'memory.health': {
        description: 'Verify the OIDC-authenticated Pandora connection to Pandora Memory without exposing credentials or database access',
        parameters: {
            type: 'object',
            properties: {},
        },
    },
    'memory.search': {
        description: 'Retrieve approved, project-scoped Memory with provenance, freshness and retrieval diagnostics. Current retrieval is lexical; semantic_matches is a legacy alias, not proof of embedding search. Defaults namespace to real_life and projectKey to mcpmaster-pandoras-box. Set projectKey explicitly for other projects. Retrieved policies require current runtime authorization; proposed records are separate and advisory',
        parameters: {
            type: 'object',
            properties: {
                namespace: {
                    type: 'string',
                    enum: ['real_life', 'au'],
                    default: 'real_life',
                    description: 'Exact Pandora Memory namespace; defaults to real_life when omitted',
                },
                projectKey: {
                    type: 'string',
                    pattern: '^[a-z0-9][a-z0-9._-]{1,95}$',
                    default: 'mcpmaster-pandoras-box',
                    description: 'Exact Pandora Memory project key; defaults to mcpmaster-pandoras-box when omitted',
                },
                query: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 4000,
                    description: 'Bounded retrieval query',
                },
                currentTask: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 2000,
                    description: 'Optional current task context',
                },
                maxItems: {
                    type: 'integer',
                    minimum: 1,
                    maximum: 50,
                    default: 12,
                },
                includeSemantic: { type: 'boolean', default: true, description: 'Include the semantic_matches compatibility alias of returned records; does not enable embedding search' },
                includeProfiles: { type: 'boolean', default: true, description: 'Legacy profile option; the exact-project native runtime reports this as unsupported when requested' },
                includeRecent: { type: 'boolean', default: true, description: 'Legacy recent-event option; the exact-project native runtime reports this as unsupported when requested' },
                includeOpenLoops: { type: 'boolean', default: true, description: 'Include top-level bounded open loops; does not alter the original context pack' },
                includeProposed: { type: 'boolean', default: false, description: 'Retrieve pending review candidates separately from approved memory; never treats them as canonical' },
                ...TaskContextParameters,
            },
            required: ['query'],
            additionalProperties: false,
        },
    },
    'memory.inspect': {
        description: 'Read one exact candidate receipt or current approved record in an explicit project and namespace. For a saved proposal, use candidateId and expectedFingerprint from its acknowledgement to verify persisted review status and any approved record linkage. For a canonical record, use recordId to read bounded content, hash and lifecycle version before proposing a correction. A missing or inaccessible reference returns found:false; do not infer deletion. This tool never approves, edits, follows successors, or reads history',
        parameters: {
            type: 'object',
            properties: {
                referenceKind: { type: 'string', enum: ['candidate', 'record'] },
                namespace: { type: 'string', enum: ['real_life', 'au'] },
                projectId: { type: 'string', format: 'uuid' },
                projectKey: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{1,95}$' },
                candidateId: { type: 'string', format: 'uuid', description: 'Exact candidate ID from a save acknowledgement; only for referenceKind candidate' },
                expectedFingerprint: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'Persisted fingerprint from that acknowledgement; only for a candidate' },
                recordId: { type: 'string', format: 'uuid', description: 'Exact approved record ID; only for referenceKind record' },
                expectedContentHash: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'Optional previously observed record content hash; mismatch is a conflict' },
            },
            required: ['referenceKind', 'namespace'],
            anyOf: [{ required: ['projectId'] }, { required: ['projectKey'] }],
            oneOf: [
                { properties: { referenceKind: { const: 'candidate' } }, required: ['candidateId'], not: { anyOf: [{ required: ['recordId'] }, { required: ['expectedContentHash'] }] } },
                { properties: { referenceKind: { const: 'record' } }, required: ['recordId'], not: { anyOf: [{ required: ['candidateId'] }, { required: ['expectedFingerprint'] }] } },
            ],
            additionalProperties: false,
        },
    },
    'memory.submitEvidenceCandidate': {
        description: 'Submit a sanitized, project-scoped candidate for human review through a durable approved plan. The acknowledgement supplies exact candidate/review IDs and a persisted fingerprint; follow with memory.inspect to verify its current review state. A correction proposal requires the current record ID, content hash and lifecycle version from memory.inspect. Submission never promotes canonical Memory or changes its correction target',
        parameters: {
            type: 'object',
            properties: {
                namespace: { type: 'string', enum: ['real_life', 'au'] },
                projectId: { type: 'string', description: 'Exact Pandora project UUID when known' },
                projectKey: { type: 'string', description: 'Exact Pandora project key when known' },
                title: { type: 'string' },
                summary: { type: 'string', maxLength: 1800 },
                proofStage: { type: 'string', enum: ['documented', 'tested', 'deployed', 'production_verified'] },
                evidenceKind: {
                    type: 'string',
                    enum: ['owner_instruction', 'verified_build', 'verified_preview', 'verified_publish', 'verified_repair', 'repeated_failure'],
                    description: 'owner_instruction requires documented proof, user_instruction provenance and a user_instruction reference. Verified outcomes retain their evidence and digest requirements',
                },
                claim: { type: 'string' },
                evidenceRefs: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            type: { type: 'string' },
                            ref: { type: 'string' },
                            sha256: { type: 'string' },
                            artifact_class: { type: 'string' },
                            observed_at: { type: 'string' },
                        },
                        required: ['type', 'ref'],
                    },
                },
                provenance: {
                    type: 'object',
                    properties: {
                        source_type: { type: 'string' },
                        source_locator: { type: 'string' },
                        source_sha: { type: 'string' },
                        parent_sha: { type: 'string' },
                        observed_at: { type: 'string' },
                    },
                    required: ['source_type', 'source_locator', 'observed_at'],
                },
                idempotencyKey: { type: 'string' },
                correctionOf: { type: 'string', format: 'uuid', description: 'Current approved record to correct; all three correction fields are required together' },
                correctionExpectedContentHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
                correctionExpectedVersion: { type: 'integer', minimum: 1, maximum: 2147483647 },
            },
            required: ['namespace', 'title', 'summary', 'proofStage', 'evidenceKind', 'claim', 'evidenceRefs', 'provenance', 'idempotencyKey'],
            additionalProperties: false,
        },
    },
    'memory.canonicalContext': {
        description: 'Recover governed canonical project context from Pandora Memory. Defaults namespace to real_life and projectKey to mcpmaster-pandoras-box when omitted. Defaults to a 24-hour freshness gate, returns approved records only, surfaces unresolved conflicts, and fails closed to GitHub and Supabase when approved memory is unavailable or stale',
        parameters: {
            type: 'object',
            properties: {
                namespace: {
                    type: 'string',
                    enum: ['real_life', 'au'],
                    default: 'real_life',
                    description: 'Exact Pandora Memory namespace; defaults to real_life when omitted',
                },
                projectKey: {
                    type: 'string',
                    pattern: '^[a-z0-9][a-z0-9._-]{1,95}$',
                    default: 'mcpmaster-pandoras-box',
                    description: 'Exact Pandora Memory project key; defaults to mcpmaster-pandoras-box when omitted',
                },
                query: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 4000,
                    description: 'Project context recovery query',
                },
                currentTask: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 2000,
                    description: 'Optional current task context',
                },
                maxItems: { type: 'integer', minimum: 1, maximum: 50, default: 25 },
                maxAgeMs: {
                    type: 'integer',
                    minimum: 60000,
                    default: DEFAULT_CANONICAL_MAX_AGE_MS,
                    description: 'Approved records older than this force a degraded result; defaults to 24 hours',
                },
                includeProposed: {
                    type: 'boolean',
                    default: false,
                    description: 'Disclose unreviewed drafts for reviewer inspection. Drafts are never canonical',
                },
                ...TaskContextParameters,
            },
            required: ['query'],
            additionalProperties: false,
        },
    },
};
async function executeMemoryTool(tool, args, configuration, fetchFn) {
    const memory = new PandoraMemoryMCPServer(configuration, fetchFn);
    switch (tool) {
        case 'memory.health':
            return memory.health();
        case 'memory.pulse':
            return (0, memory_always_on_1.executeMemoryPulse)(args, configuration, fetchFn);
        case 'memory.search':
            return memory.search(SearchArgsSchema.parse(args));
        case 'memory.inspect':
            return memory.inspect(args);
        case 'memory.reviewSnapshot':
        case 'memory.reviewReceipt':
        case 'memory.reviewCandidate':
            return (0, memory_owner_review_1.executeOwnerReviewTool)(tool, args, configuration, fetchFn);
        case 'memory.submitEvidenceCandidate':
            return (0, memory_evidence_intake_1.submitEvidenceCandidate)(args, configuration, fetchFn);
        case 'memory.canonicalContext':
            return memory.canonicalContext(CanonicalContextArgsSchema.parse(args));
        default:
            throw new PandoraMemoryError(`Unknown Pandora Memory tool: ${tool}`, 404);
    }
}
//# sourceMappingURL=memory.js.map
