"use strict";

const { z } = require("zod");
const { privacyTextReason } = require("./memory-evidence-intake-core.js");
const { markProviderOutcome } = require("../runtime/provider-execution-state-machine.js");

const ORIGIN = "https://pandorasbox-memory.vercel.app";
const PATH = "/api/pandora/memory/owner-review";
const SCHEMA_VERSION = "memory.owner-review-transport.v1";
const UUID = z.string().uuid().transform((value) => value.toLowerCase());
const HASH = z.string().regex(/^[a-f0-9]{64}$/);
const KEY = z.string().regex(/^[a-z0-9][a-z0-9._-]{1,95}$/);
const NAMESPACE = z.enum(["real_life", "au"]);
const IDEMPOTENCY = z.string().regex(/^[A-Za-z0-9._:-]{16,160}$/);
const VERSION = z.number().int().min(0).max(2147483647);
const SCOPE = { namespace: NAMESPACE, projectId: UUID.optional(), projectKey: KEY.optional() };
const withScope = (schema) => schema.refine((value) => Boolean(value.projectId || value.projectKey), {
    message: "An exact project ID or key is required",
});
const SnapshotArgsSchema = withScope(z.object({
    ...SCOPE, candidateId: UUID, reviewItemId: UUID,
}).strict());
const ReceiptArgsSchema = withScope(z.object({
    ...SCOPE, idempotencyKey: IDEMPOTENCY,
}).strict());
const ReviewCandidateArgsSchema = withScope(z.object({
    ...SCOPE,
    candidateId: UUID,
    reviewItemId: UUID,
    expectedFingerprint: HASH,
    expectedSnapshotSha256: HASH,
    expectedReviewVersion: VERSION,
    decision: z.enum(["approve", "reject", "needs_clarification"]),
    idempotencyKey: IDEMPOTENCY,
    reason: z.string().trim().min(8).max(2000),
    recordType: z.enum(["fact", "outcome"]).optional(),
    confidence: z.number().finite().min(0).max(1).optional(),
}).strict().superRefine((value, context) => {
    if (value.decision === "approve" ? value.recordType === undefined || value.confidence === undefined
        : value.recordType !== undefined || value.confidence !== undefined) {
        context.addIssue({ code: "custom", message: "Approval requires recordType and confidence; other decisions exclude both" });
    }
    if (privacyTextReason(value.reason) || privacyTextReason(value.idempotencyKey)) {
        context.addIssue({ code: "custom", message: "Review metadata must be privacy safe" });
    }
}));

const EvidenceRefSchema = z.object({
    type: z.string().min(1).max(64), ref: z.string().min(1).max(512),
    sha256: HASH.optional(), artifact_class: z.string().min(1).max(64).optional(),
    observed_at: z.string().datetime({ offset: true }).optional(),
}).strict();
const ProvenanceSchema = z.object({
    source_type: z.string().min(1).max(64), source_locator: z.string().min(1).max(512),
    source_sha: z.string().regex(/^[a-f0-9]{40}$/).optional(),
    parent_sha: z.string().regex(/^[a-f0-9]{40}$/).optional(),
    observed_at: z.string().datetime({ offset: true }),
}).strict();

// Return the material a human reviews and its database-computed immutable hash.
// Internal duplicate metadata is deliberately not a second authority surface.
const SnapshotSchema = z.object({
    candidate_id: UUID, review_item_id: UUID, project_id: UUID, project_key: KEY,
    namespace: NAMESPACE, title: z.string().min(1).max(240), summary: z.string().min(1).max(6000),
    source_ref: z.string().min(1).max(512), fingerprint: HASH, snapshot_sha256: HASH,
    claim: z.string().min(1).max(1000),
    proof_stage: z.enum(["documented", "implemented", "tested", "preview_verified", "merged", "deployed", "production_verified"]),
    evidence_kind: z.enum(["owner_instruction", "verified_build", "verified_preview", "verified_publish", "verified_repair", "repeated_failure"]),
    evidence_refs: z.array(EvidenceRefSchema).min(1).max(20), provenance: ProvenanceSchema,
    review_status: z.enum(["pending_review", "needs_clarification", "approved_for_append", "rejected", "blocked_namespace_mismatch", "blocked_sensitive", "blocked_policy", "archived"]),
    review_version: VERSION, candidate_status: z.string().min(1).max(40), requires_review: z.boolean(),
    correction_of: UUID.nullable(), correction_expected_content_hash: HASH.nullable(),
    correction_expected_version: VERSION.min(1).nullable(),
}).strip().superRefine((value, context) => {
    const correction = [value.correction_of, value.correction_expected_content_hash, value.correction_expected_version];
    if (correction.some((part) => part === null) && correction.some((part) => part !== null)) {
        context.addIssue({ code: "custom", message: "Incomplete correction snapshot" });
    }
});
const ReceiptSchema = z.object({
    ok: z.literal(true), receipt_id: UUID, candidate_id: UUID, review_item_id: UUID,
    review_decision_id: UUID, project_id: UUID, namespace: NAMESPACE,
    status: z.enum(["approved", "rejected", "needs_clarification"]),
    memory_item_id: UUID.nullable(), content_hash: HASH.nullable(),
    lifecycle_version: z.literal(1).nullable(), review_version: VERSION.min(1),
    correction_of: UUID.nullable(), canonical_memory_written: z.boolean(),
    idempotency_key: IDEMPOTENCY, idempotent_replay: z.boolean(),
    committed_at: z.string().datetime({ offset: true }),
}).strict().superRefine((value, context) => {
    const approved = value.status === "approved";
    if (value.canonical_memory_written !== approved || approved !== (value.memory_item_id !== null)
        || approved !== (value.content_hash !== null) || approved !== (value.lifecycle_version !== null)
        || (!approved && value.correction_of !== null)) {
        context.addIssue({ code: "custom", message: "Receipt lifecycle contradiction" });
    }
});
const COMMON_RESPONSE = {
    ok: z.literal(true), schema_version: z.literal(SCHEMA_VERSION),
    namespace: NAMESPACE, project_id: UUID, project_key: KEY,
    retrieval_does_not_grant_authority: z.literal(true),
};
const SnapshotResponse = z.object({
    ...COMMON_RESPONSE, action: z.literal("read_review_snapshot"), snapshot: SnapshotSchema,
    mutation_performed: z.literal(false),
}).strict();
const ReviewResponse = z.object({
    ...COMMON_RESPONSE, action: z.literal("review_candidate"), receipt: ReceiptSchema,
}).strict();
const ReceiptResponse = z.object({
    ...COMMON_RESPONSE, action: z.literal("read_review_receipt"), found: z.boolean(),
    receipt: ReceiptSchema.nullable(), mutation_performed: z.literal(false),
}).strict().refine((value) => value.found === (value.receipt !== null));
const ACTIONS = Object.freeze({
    "memory.reviewSnapshot": { action: "read_review_snapshot", args: SnapshotArgsSchema, response: SnapshotResponse },
    "memory.reviewReceipt": { action: "read_review_receipt", args: ReceiptArgsSchema, response: ReceiptResponse },
    "memory.reviewCandidate": { action: "review_candidate", args: ReviewCandidateArgsSchema, response: ReviewResponse },
});
const KNOWN_REJECTIONS = new Set([
    "invalid_request", "invalid_content_type", "owner_identity_required", "owner_request_invalid",
    "unauthorized", "owner_required", "not_allowed", "owner_scope_not_allowed",
    "owner_review_not_allowed", "owner_review_invalid", "owner_review_conflict", "owner_review_stale",
    "owner_review_closed", "namespace_not_allowed", "scope_not_allowed", "project_not_allowed",
    "sensitive_review_rejected",
]);

class MemoryOwnerReviewError extends Error {
    constructor(code, status = 503) {
        super("Pandora owner review failed: " + code);
        this.name = "MemoryOwnerReviewError";
        this.code = code;
        this.status = status;
    }
}
function failure(code, status = 503) { return new MemoryOwnerReviewError(code, status); }
function assertConfiguration(configuration, name, args) {
    const origin = new URL(configuration?.baseUrl || "");
    if (origin.origin !== ORIGIN || origin.pathname !== "/" || origin.search || origin.hash
        || origin.username || origin.password) throw failure("owner_origin_not_allowed", 403);
    if (typeof configuration?.oidcToken !== "string" || configuration.oidcToken.length < 64
        || configuration.oidcToken.length > 8192 || /\s/.test(configuration.oidcToken)) {
        throw failure("owner_workload_identity_required", 401);
    }
    const authorization = configuration?.ownerAuthorization;
    if (typeof authorization !== "string" || authorization.length > 8199
        || !/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization)) {
        throw failure("owner_identity_required", 401);
    }
    if (!Array.isArray(configuration.allowedNamespaces) || !configuration.allowedNamespaces.includes(args.namespace)) {
        throw failure("namespace_not_allowed", 403);
    }
    const scopes = new Set(configuration.grantedScopes || []);
    if (!scopes.has("memory:read") || (name !== "memory.reviewReceipt" && !scopes.has("memory:write"))) {
        throw failure("scope_not_allowed", 403);
    }
    if (name === "memory.reviewCandidate" && configuration.allowMutations !== true) {
        throw failure("owner_review_mutations_disabled", 403);
    }
    const timeout = configuration.ownerReviewTimeoutMs ?? 30000;
    if (!Number.isInteger(timeout) || timeout < 250 || timeout > 30000) throw failure("owner_timeout_invalid", 400);
    return { authorization, timeout };
}
function validateOwnerReviewArgs(name, value) {
    const operation = ACTIONS[name];
    if (!operation) throw failure("owner_action_invalid", 400);
    const parsed = operation.args.safeParse(value);
    if (!parsed.success) throw failure("owner_request_invalid", 400);
    return parsed.data;
}
function payloadFor(operation, args) {
    return {
        action: operation.action, namespace: args.namespace,
        ...(args.projectId ? { project_id: args.projectId } : {}),
        ...(args.projectKey ? { project_key: args.projectKey } : {}),
        ...(args.candidateId ? { candidate_id: args.candidateId, review_item_id: args.reviewItemId } : {}),
        ...(args.idempotencyKey ? { idempotency_key: args.idempotencyKey } : {}),
        ...(operation.action === "review_candidate" ? {
            decision: args.decision, expected_fingerprint: args.expectedFingerprint,
            expected_snapshot_sha256: args.expectedSnapshotSha256,
            expected_review_version: args.expectedReviewVersion, reason: args.reason,
            ...(args.decision === "approve" ? { record_type: args.recordType, confidence: args.confidence } : {}),
        } : {}),
    };
}
function withinDeadline(operation, signal, onLateValue) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const abort = () => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", abort);
            reject(failure("owner_review_timeout", 504));
        };
        if (signal.aborted) return abort();
        signal.addEventListener("abort", abort, { once: true });
        Promise.resolve().then(() => {
            if (signal.aborted) throw failure("owner_review_timeout", 504);
            return operation();
        }).then((value) => {
            if (settled) { onLateValue?.(value); return; }
            settled = true;
            signal.removeEventListener("abort", abort);
            resolve(value);
        }, (error) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", abort);
            reject(error);
        });
    });
}
function cancelBody(response) { void response?.body?.cancel().catch(() => undefined); }
async function readResponse(response, signal) {
    const declared = response.headers.get("content-length");
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (response.redirected || !type || !/^application\/(?:json|[a-z0-9!#$&^_.+-]+\+json)$/.test(type)
        || (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 65536))) {
        cancelBody(response);
        throw failure("owner_response_invalid", 502);
    }
    const reader = response.body?.getReader();
    if (!reader) throw failure("owner_response_invalid", 502);
    let size = 0;
    const chunks = [];
    try {
        while (true) {
            const { done, value } = await withinDeadline(() => reader.read(), signal);
            if (done) break;
            size += value.byteLength;
            if (size > 65536) throw failure("owner_response_too_large", 502);
            chunks.push(Buffer.from(value));
        }
        const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw failure("owner_response_invalid", 502);
        return parsed;
    } catch (error) {
        void reader.cancel().catch(() => undefined);
        throw error instanceof MemoryOwnerReviewError ? error : failure("owner_response_invalid", 502);
    } finally { reader.releaseLock(); }
}
function sameScope(value, args) {
    return value.namespace === args.namespace && (!args.projectId || value.project_id === args.projectId)
        && (!args.projectKey || value.project_key === args.projectKey);
}
function validateResponse(operation, raw, args) {
    const parsed = operation.response.safeParse(raw);
    if (!parsed.success || !sameScope(parsed.data, args)) throw failure("owner_response_mismatch", 502);
    const value = parsed.data;
    const nested = value.snapshot || value.receipt;
    if (nested && (nested.project_id !== value.project_id || nested.namespace !== value.namespace
        || (value.snapshot && nested.project_key !== value.project_key)
        || (args.candidateId && nested.candidate_id !== args.candidateId)
        || (args.reviewItemId && nested.review_item_id !== args.reviewItemId)
        || (args.idempotencyKey && nested.idempotency_key !== args.idempotencyKey))) {
        throw failure("owner_response_mismatch", 502);
    }
    if (operation.action === "review_candidate") {
        const expectedStatus = args.decision === "approve" ? "approved" : args.decision === "reject" ? "rejected" : "needs_clarification";
        if (nested.status !== expectedStatus || nested.review_version !== args.expectedReviewVersion + 1) {
            throw failure("owner_response_mismatch", 502);
        }
    }
    return value;
}
async function executeOwnerReviewTool(name, input, configuration, fetchFn = globalThis.fetch) {
    const mutation = name === "memory.reviewCandidate";
    let dispatched = false;
    let outcome = "failed_before_side_effects";
    let timer;
    try {
        const args = validateOwnerReviewArgs(name, input);
        const operation = ACTIONS[name];
        const { authorization, timeout } = assertConfiguration(configuration, name, args);
        if (typeof fetchFn !== "function") throw failure("owner_transport_unavailable", 503);
        const payload = JSON.stringify(payloadFor(operation, args));
        if (Buffer.byteLength(payload, "utf8") > 8192) throw failure("owner_request_invalid", 400);
        const controller = new AbortController();
        timer = setTimeout(() => controller.abort(), timeout);
        for (let attempt = 0; attempt < (mutation ? 1 : 2); attempt++) {
            try {
                const response = await withinDeadline(() => {
                    dispatched = true;
                    if (mutation) outcome = "ambiguous";
                    return fetchFn(ORIGIN + PATH, {
                        method: "POST", redirect: "error", cache: "no-store",
                        headers: {
                            "x-pandora-vercel-oidc": configuration.oidcToken,
                            "x-pandora-owner-authorization": authorization,
                            accept: "application/json", "content-type": "application/json",
                        },
                        body: payload, signal: controller.signal,
                    });
                }, controller.signal, cancelBody);
                const raw = await readResponse(response, controller.signal);
                if (!response.ok) {
                    const known = typeof raw.error === "string" && KNOWN_REJECTIONS.has(raw.error);
                    if (mutation && known && [400, 401, 403, 409, 413].includes(response.status)
                        && raw.outcome_unknown !== true) outcome = "failed_before_side_effects";
                    const error = failure(known ? raw.error : "owner_review_unavailable", response.status);
                    if (!mutation && attempt === 0 && [408, 429, 500, 502, 503, 504].includes(response.status)) {
                        await withinDeadline(() => new Promise((resolve) => setTimeout(resolve, 125)), controller.signal);
                        continue;
                    }
                    throw error;
                }
                const validated = validateResponse(operation, raw, args);
                if (mutation) outcome = "succeeded";
                return validated;
            } catch (error) {
                if (!mutation && attempt === 0 && !(error instanceof MemoryOwnerReviewError) && !controller.signal.aborted) continue;
                throw error;
            }
        }
        throw failure("owner_review_unavailable", 503);
    } catch (error) {
        const safe = error instanceof MemoryOwnerReviewError ? error : failure(dispatched ? "owner_review_unavailable" : "owner_request_invalid", dispatched ? 503 : 400);
        throw markProviderOutcome(safe, mutation ? outcome : "failed_before_side_effects",
            dispatched ? "owner_review_transport_contract" : "owner_review_local_validation");
    } finally { clearTimeout(timer); }
}

const scopeProperties = {
    namespace: { type: "string", enum: ["real_life", "au"] },
    projectId: { type: "string", format: "uuid" },
    projectKey: { type: "string", pattern: "^[a-z0-9][a-z0-9._-]{1,95}$" },
};
const referenceProperties = { candidateId: { type: "string", format: "uuid" }, reviewItemId: { type: "string", format: "uuid" } };
const scopeRequirement = { anyOf: [{ required: ["projectId"] }, { required: ["projectKey"] }] };
const ownerReviewTools = {
    "memory.reviewSnapshot": {
        description: "Read the exact persisted material for an explicit human Memory review. Requires the current authenticated owner and an active project binding. Show title, summary, claim, evidence, correction target, fingerprint, snapshotSha256 and review version before proposing a decision. This read never approves or edits memory.",
        parameters: { type: "object", properties: { ...scopeProperties, ...referenceProperties }, required: ["namespace", "candidateId", "reviewItemId"], ...scopeRequirement, additionalProperties: false },
    },
    "memory.reviewReceipt": {
        description: "Reconcile an owner review by its immutable idempotency key and exact project. Returns the persisted historical decision, including whether it wrote canon. A missing receipt does not prove a timed-out request was never executed. Read the current candidate or record separately before another decision.",
        parameters: { type: "object", properties: { ...scopeProperties, idempotencyKey: { type: "string", pattern: "^[A-Za-z0-9._:-]{16,160}$" } }, required: ["namespace", "idempotencyKey"], ...scopeRequirement, additionalProperties: false },
    },
    "memory.reviewCandidate": {
        description: "Apply the owner's explicit approve, reject or needs_clarification decision to one previously displayed review snapshot through a durable approved plan. Requires independently verified human owner identity plus exact project binding, fingerprint, immutable snapshot hash and version. Approval creates a fact/outcome; corrections append a successor and preserve history. General instructions to improve the system do not authorize approving particular content. Never invent an owner decision or automatically promote machine-generated evidence. On timeout, reconcile with memory.reviewReceipt before any retry.",
        parameters: {
            type: "object",
            properties: {
                ...scopeProperties, ...referenceProperties,
                expectedFingerprint: { type: "string", pattern: "^[a-f0-9]{64}$" },
                expectedSnapshotSha256: { type: "string", pattern: "^[a-f0-9]{64}$" },
                expectedReviewVersion: { type: "integer", minimum: 0, maximum: 2147483647 },
                decision: { type: "string", enum: ["approve", "reject", "needs_clarification"] },
                idempotencyKey: { type: "string", pattern: "^[A-Za-z0-9._:-]{16,160}$" },
                reason: { type: "string", minLength: 8, maxLength: 2000, description: "Privacy-safe explanation of the explicit human review decision" },
                recordType: { type: "string", enum: ["fact", "outcome"] },
                confidence: { type: "number", minimum: 0, maximum: 1 },
            },
            required: ["namespace", "candidateId", "reviewItemId", "expectedFingerprint", "expectedSnapshotSha256", "expectedReviewVersion", "decision", "idempotencyKey", "reason"],
            ...scopeRequirement,
            allOf: [{ if: { properties: { decision: { const: "approve" } } }, then: { required: ["recordType", "confidence"] }, else: { not: { anyOf: [{ required: ["recordType"] }, { required: ["confidence"] }] } } }],
            additionalProperties: false,
        },
    },
};

module.exports = { ownerReviewTools, executeOwnerReviewTool, validateOwnerReviewArgs, MemoryOwnerReviewError };
