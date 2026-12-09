"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    ownerReviewTools, executeOwnerReviewTool, validateOwnerReviewArgs,
} = require("../src/tools/memory-owner-review.js");
const { normalizedProviderError, operationIdentity } = require("../src/runtime/provider-outcome-contract.js");
const { redactSensitiveResult } = require("../src/runtime/result-redaction.js");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const CANDIDATE = "22222222-2222-4222-8222-222222222222";
const REVIEW = "33333333-3333-4333-8333-333333333333";
const RECEIPT = "44444444-4444-4444-8444-444444444444";
const RECORD = "55555555-5555-4555-8555-555555555555";
const HASH = "a".repeat(64);
const KEY = "fixture-owner-review-20261209";
const SCOPE = { namespace: "real_life", projectId: PROJECT, projectKey: "memory" };
const AUTHORIZATION = "Bearer " + Buffer.from('{"alg":"ES256"}').toString("base64url") + "." +
    Buffer.from('{"sub":"synthetic-owner"}').toString("base64url") + ".synthetic-signature";
const config = {
    baseUrl: "https://pandorasbox-memory.vercel.app", oidcToken: "v".repeat(80),
    ownerAuthorization: AUTHORIZATION, grantedScopes: ["memory:read", "memory:write"],
    allowedNamespaces: ["real_life"], allowMutations: true,
};
function reviewArgs(overrides = {}) {
    return { ...SCOPE, candidateId: CANDIDATE, reviewItemId: REVIEW,
        expectedFingerprint: HASH, expectedSnapshotSha256: HASH, expectedReviewVersion: 0,
        decision: "approve", idempotencyKey: KEY, reason: "Owner reviewed the exact persisted evidence.",
        recordType: "outcome", confidence: 0.95, ...overrides };
}
function receipt(overrides = {}) {
    return { ok: true, receipt_id: RECEIPT, candidate_id: CANDIDATE, review_item_id: REVIEW,
        review_decision_id: "66666666-6666-4666-8666-666666666666", project_id: PROJECT,
        namespace: "real_life", status: "approved", memory_item_id: RECORD, content_hash: HASH,
        lifecycle_version: 1, review_version: 1, correction_of: null, canonical_memory_written: true,
        idempotency_key: KEY, idempotent_replay: false, committed_at: "2026-12-09T08:00:00Z", ...overrides };
}
function common(action) {
    return { ok: true, schema_version: "memory.owner-review-transport.v1", action,
        namespace: "real_life", project_id: PROJECT, project_key: "memory", retrieval_does_not_grant_authority: true };
}
function reviewResponse(overrides = {}) { return { ...common("review_candidate"), receipt: receipt(overrides) }; }
function snapshot(overrides = {}) {
    return { candidate_id: CANDIDATE, review_item_id: REVIEW, project_id: PROJECT, project_key: "memory",
        namespace: "real_life", title: "Verified synthetic fixture", summary: "The tested fixture passed.",
        source_ref: "pandora-evidence:" + PROJECT + ":" + KEY, fingerprint: HASH, snapshot_sha256: HASH,
        claim: "Synthetic evidence is ready for a human decision.", proof_stage: "tested", evidence_kind: "verified_build",
        evidence_refs: [{ type: "project_version", ref: "fixture-version", sha256: HASH }, { type: "verification_run", ref: "fixture-test" }],
        provenance: { source_type: "verification_run", source_locator: "fixture-test", observed_at: "2026-12-09T08:00:00Z" },
        review_status: "pending_review", review_version: 0, candidate_status: "pending", requires_review: true,
        correction_of: null, correction_expected_content_hash: null, correction_expected_version: null,
        candidate_metadata: { internal_duplicate: true }, ...overrides };
}
async function outcome(promise, tool = "memory.reviewCandidate", args = reviewArgs()) {
    try { await promise; assert.fail("Expected rejection"); }
    catch (error) { return normalizedProviderError(error, operationIdentity(tool, args)); }
}

test("owner review advertises read/read/write operations and exact human decision semantics", () => {
    assert.deepEqual(Object.keys(ownerReviewTools), ["memory.reviewSnapshot", "memory.reviewReceipt", "memory.reviewCandidate"]);
    assert.match(ownerReviewTools["memory.reviewCandidate"].description, /explicit approve/);
    assert.match(ownerReviewTools["memory.reviewCandidate"].description, /do not authorize approving particular content/);
});

test("review dispatch uses both identities only in fixed-origin headers and verifies durable receipt", async () => {
    let calls = 0;
    const result = await executeOwnerReviewTool("memory.reviewCandidate", reviewArgs(), config, async (url, options) => {
        calls++;
        assert.equal(url, "https://pandorasbox-memory.vercel.app/api/pandora/memory/owner-review");
        assert.equal(options.redirect, "error");
        assert.equal(options.headers["x-pandora-owner-authorization"], AUTHORIZATION);
        assert.equal(options.headers["x-pandora-vercel-oidc"], config.oidcToken);
        assert.equal(options.body.includes(AUTHORIZATION), false);
        const body = JSON.parse(options.body);
        assert.equal(body.action, "review_candidate");
        assert.equal(body.decision, "approve");
        assert.equal(body.expected_snapshot_sha256, HASH);
        assert.equal(body.expected_review_version, 0);
        assert.equal(body.record_type, "outcome");
        return Response.json(reviewResponse());
    });
    assert.equal(calls, 1);
    assert.equal(result.receipt.canonical_memory_written, true);
    assert.equal(JSON.stringify(result).includes(AUTHORIZATION), false);
});

test("owner snapshot preserves human review material and exact native reviewed status", async () => {
    const result = await executeOwnerReviewTool("memory.reviewSnapshot", { ...SCOPE, candidateId: CANDIDATE, reviewItemId: REVIEW }, config,
        async () => Response.json({ ...common("read_review_snapshot"), mutation_performed: false,
            snapshot: snapshot({ review_status: "approved_for_append", candidate_status: "approved", review_version: 1 }) }));
    assert.equal(result.snapshot.review_status, "approved_for_append");
    assert.equal(result.snapshot.snapshot_sha256, HASH);
    assert.equal(result.snapshot.candidate_metadata, undefined);
    assert.equal(result.mutation_performed, false);
});

test("receipt reconciliation remains read-only and works with read scope after proposal revocation", async () => {
    const result = await executeOwnerReviewTool("memory.reviewReceipt", { ...SCOPE, idempotencyKey: KEY },
        { ...config, grantedScopes: ["memory:read"], allowMutations: false },
        async () => Response.json({ ...common("read_review_receipt"), mutation_performed: false, found: true, receipt: receipt() }));
    assert.equal(result.mutation_performed, false);
    assert.equal(result.receipt.canonical_memory_written, true);
});

for (const [label, change] of [
    ["foreign origin", { baseUrl: "https://foreign.invalid" }],
    ["origin query", { baseUrl: config.baseUrl + "?redirect=foreign" }],
    ["missing human", { ownerAuthorization: undefined }],
    ["malformed human", { ownerAuthorization: "Bearer opaque" }],
    ["missing workload", { oidcToken: "" }],
    ["read-only workload", { grantedScopes: ["memory:read"] }],
    ["wrong namespace", { allowedNamespaces: ["au"] }],
    ["mutations disabled", { allowMutations: false }],
]) test("owner review rejects " + label + " before network dispatch", async () => {
    let calls = 0;
    const error = await outcome(executeOwnerReviewTool("memory.reviewCandidate", reviewArgs(), { ...config, ...change }, async () => { calls++; }));
    assert.equal(calls, 0);
    assert.equal(error.providerOutcome, "failed_before_side_effects");
    assert.equal(error.message.includes(AUTHORIZATION), false);
});

test("strict review arguments reject caller identities, partial CAS and sensitive reasons before persistence", () => {
    for (const input of [
        reviewArgs({ actor: "owner" }), reviewArgs({ expectedFingerprint: undefined }),
        reviewArgs({ expectedReviewVersion: 0.5 }), reviewArgs({ decision: "reject" }),
        reviewArgs({ reason: "api_key=" + "synthetic-credential-value" }),
        reviewArgs({ ownerAuthorization: AUTHORIZATION }),
    ]) assert.throws(() => validateOwnerReviewArgs("memory.reviewCandidate", input), /owner_request_invalid/);
    const reject = reviewArgs({ decision: "reject" });
    delete reject.recordType; delete reject.confidence;
    assert.equal(validateOwnerReviewArgs("memory.reviewCandidate", reject).decision, "reject");
});

for (const decision of ["reject", "needs_clarification"]) test(`${decision} excludes confidence independently and never dispatches invalid approval metadata`, async () => {
    const input = reviewArgs({ decision });
    delete input.recordType;
    delete input.confidence;
    assert.equal(validateOwnerReviewArgs("memory.reviewCandidate", input).decision, decision);

    let invalidDispatches = 0;
    for (const [label, confidence] of [
        ["zero", 0], ["fraction", 0.25], ["smallest positive number", Number.MIN_VALUE], ["one", 1],
        ["negative", -0.01], ["above one", 1.01], ["null", null], ["NaN", NaN],
        ["positive infinity", Infinity], ["negative infinity", -Infinity], ["numeric string", "0.25"],
    ]) {
        const invalid = { ...input, confidence };
        assert.throws(() => validateOwnerReviewArgs("memory.reviewCandidate", invalid), /owner_request_invalid/, label);
        const error = await outcome(executeOwnerReviewTool("memory.reviewCandidate", invalid, config, async () => {
            invalidDispatches++;
            assert.fail("Invalid non-approval metadata must not reach transport");
        }));
        assert.equal(error.providerOutcome, "failed_before_side_effects", label);
    }
    assert.equal(invalidDispatches, 0);

    // JSON has no undefined value. Optional undefined inputs are equivalent to
    // omitted fields, and the actual non-approval transport must omit both.
    const absent = { ...input, recordType: undefined, confidence: undefined };
    assert.deepEqual(JSON.parse(JSON.stringify(validateOwnerReviewArgs("memory.reviewCandidate", absent))), input);
    let validDispatches = 0;
    const result = await executeOwnerReviewTool("memory.reviewCandidate", absent, config, async (_url, options) => {
        validDispatches++;
        const payload = JSON.parse(options.body);
        assert.equal(payload.decision, decision);
        assert.equal(Object.hasOwn(payload, "confidence"), false);
        assert.equal(Object.hasOwn(payload, "record_type"), false);
        return Response.json(reviewResponse({
            status: decision === "reject" ? "rejected" : "needs_clarification",
            memory_item_id: null, content_hash: null, lifecycle_version: null,
            correction_of: null, canonical_memory_written: false,
        }));
    });
    assert.equal(validDispatches, 1);
    assert.equal(result.receipt.canonical_memory_written, false);
});

test("review transport never blindly retries after lost acknowledgement", async () => {
    let calls = 0;
    const error = await outcome(executeOwnerReviewTool("memory.reviewCandidate", reviewArgs(), config, async () => {
        calls++; throw new Error("Provider transport may contain private details");
    }));
    assert.equal(calls, 1);
    assert.equal(error.providerOutcome, "ambiguous");
    assert.equal(error.failure.automaticRetryAllowed, false);
    assert.equal(error.failure.reconciliationRequired, true);
    assert.equal(error.failure.providerIdempotencySupported, true);
    assert.equal(error.message.includes("private details"), false);
});

test("transactional stale-review rejection is proven without a canonical side effect", async () => {
    const error = await outcome(executeOwnerReviewTool("memory.reviewCandidate", reviewArgs(), config,
        async () => Response.json({ ok: false, error: "owner_review_stale" }, { status: 409 })));
    assert.equal(error.providerOutcome, "failed_before_side_effects");
    assert.equal(error.failure.reconciliationRequired, false);
});

test("explicit unknown outcome overrides a normally definitive failure code", async () => {
    const error = await outcome(executeOwnerReviewTool("memory.reviewCandidate", reviewArgs(), config,
        async () => Response.json({ ok: false, error: "owner_review_stale", outcome_unknown: true }, { status: 409 })));
    assert.equal(error.providerOutcome, "ambiguous");
});

test("wrong candidate, key, scope, decision and version receipts require reconciliation", async () => {
    for (const change of [
        { candidate_id: RECORD }, { idempotency_key: KEY + "-other" }, { project_id: RECORD },
        { review_version: 2 }, { canonical_memory_written: false }, { content_hash: null },
    ]) {
        const error = await outcome(executeOwnerReviewTool("memory.reviewCandidate", reviewArgs(), config,
            async () => Response.json(reviewResponse(change))));
        assert.equal(error.providerOutcome, "ambiguous");
        assert.equal(error.failure.reconciliationRequired, true);
    }
});

test("malformed, oversized and secret-bearing provider failures never expose raw bodies", async () => {
    const privateText = "ghp_" + "x".repeat(35);
    for (const response of [
        new Response(privateText, { status: 503, headers: { "content-type": "text/plain" } }),
        Response.json({ ok: false, error: privateText }, { status: 403 }),
        Response.json({ ok: true, data: "x".repeat(70000) }),
        new Response("{", { status: 200, headers: { "content-type": "application/json" } }),
    ]) {
        const error = await outcome(executeOwnerReviewTool("memory.reviewCandidate", reviewArgs(), config, async () => response));
        assert.equal(error.providerOutcome, "ambiguous");
        assert.equal(error.message.includes(privateText), false);
    }
});

test("aggregate deadline also bounds a fetch implementation that ignores abort", async () => {
    let calls = 0;
    const start = Date.now();
    const error = await outcome(executeOwnerReviewTool("memory.reviewCandidate", reviewArgs(), { ...config, ownerReviewTimeoutMs: 250 }, () => {
        calls++; return new Promise(() => {});
    }));
    assert.equal(calls, 1);
    assert.equal(error.providerOutcome, "ambiguous");
    assert.ok(Date.now() - start < 1500);
});

test("only safe reads retry a transient failure and keep the exact reference", async () => {
    let calls = 0;
    const bodies = [];
    const result = await executeOwnerReviewTool("memory.reviewReceipt", { ...SCOPE, idempotencyKey: KEY }, config, async (_url, options) => {
        calls++; bodies.push(options.body);
        return calls === 1 ? Response.json({ ok: false, error: "owner_review_unavailable" }, { status: 503 })
            : Response.json({ ...common("read_review_receipt"), mutation_performed: false, found: false, receipt: null });
    });
    assert.equal(calls, 2);
    assert.equal(bodies[0], bodies[1]);
    assert.equal(result.found, false);
});

test("redaction preserves only typed non-authorizing diagnostics while hiding credentials", () => {
    const authorization = {
        principalKey: "pandora-mcpmaster-production", environment: "production", canRead: true,
        allowedRecordTypes: ["fact", "outcome"], allowedTypedClasses: ["fact", "outcome"],
        retrievalDoesNotGrantExecutionAuthority: true,
    };
    const value = redactSensitiveResult({
        authorization_effect: "none",
        authorizationEffect: "requires_exact_runtime_scope_validity_revocation_validation",
        requiresRuntimeAuthorizationValidation: true,
        task_context: { authorization },
        headers: { authorization: AUTHORIZATION },
        token: "synthetic-token",
    });
    assert.equal(value.authorization_effect, "none");
    assert.equal(value.requiresRuntimeAuthorizationValidation, true);
    assert.deepEqual(value.task_context.authorization, authorization);
    assert.equal(value.headers.authorization, "[REDACTED]");
    assert.equal(value.token, "[REDACTED]");
    for (const unsafe of [{ ...authorization, token: "secret" }, { ...authorization, canRead: false }, { ...authorization, role: "owner" }]) {
        assert.equal(redactSensitiveResult({ authorization: unsafe }).authorization, "[REDACTED]");
    }
    assert.equal(redactSensitiveResult({ authorizationEffect: "grants_owner_access" }).authorizationEffect, "[REDACTED]");
    assert.equal(redactSensitiveResult({ requiresRuntimeAuthorizationValidation: false }).requiresRuntimeAuthorizationValidation, "[REDACTED]");
});
