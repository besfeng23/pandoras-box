# Documented correspondence intake — 2026-12-01

## Source and dependency

This additive gateway change starts at PR #1076 head
`8f1c1797f6783d0af12df087d3a8d42285952ba3`, tree
`6238d9adf842e6c33a67be0bdfbe22c7f67c40cf`. It retains that branch's owner
instruction intake, opt-in pending retrieval, bounded validation failures, and
validated completion-receipt path. The original standalone context repair was
not applied over this newer work.

The corresponding Memory backend must support the same documented-context
contract on top of its merged instruction, JSONB persistence, and proposed
retrieval repair (#153). This source document does not claim that the new
contract is deployed or that any record has been saved.

## Contract

`documented_context` describes sanitized facts backed by a cited source,
including third-party correspondence. It permits only proof stage
`documented`. It requires at least one `source_reference` whose normalized
`ref` equals `provenance.source_locator`. It does not require an engineering
artifact digest, and it cannot claim engineering proof stages.

Current connector schemas require an explicit evidence kind. For older cached
schemas that genuinely omit the field, the existing owner-instruction
normalization retains precedence. Other documented inputs are normalized to
`documented_context` only when an exact source-reference binding is already
present. An explicit invalid kind, a missing source, or incomplete
user-instruction signals remain rejected. Normalization does not mutate the
original plan payload.

Public intake, success-response validation, and opt-in proposed-readback
validation recognize the new kind. Proposed correspondence stays unapproved,
outside canonical records, counts, and freshness. Recall never labels it as an
owner instruction. Candidate source references still have to match the project.

No identity, namespace, privacy, provider scope, mutation switch, idempotency,
engineering-evidence, or canonical-approval boundary is expanded.

## Verification and release

Focused tests exercise explicit and cached-schema correspondence intake, source
binding, forbidden proof/kind substitutions, owner-instruction precedence,
privacy/namespace/scope/mutation guards, receipt identity, idempotent replay, and
unapproved opt-in readback. Existing owner-instruction and proposed-readback tests
remain part of validation.

Local validation on the refreshed parent baseline passed: 45 focused Memory
intake, owner-instruction, proposed-readback, scope, context-pack, and freshness
tests, plus the full build. Remote CI and live persistence remain unverified for
this additive branch.

The parent repair pins patched `cross-spawn` 7.1.0 in its root and tooling
dependency trees for <https://github.com/advisories/GHSA-ghv9-86vm-4v8m>.
This additive branch preserves those exact dependency files. The unchanged
`npm audit --omit=dev --audit-level=high` gate passed on the parent's locked
baseline: zero high or critical findings, with ten moderate findings remaining.
No dependency override or audit threshold is changed here.

The branch depends on PR #1076. Publish the additive diff without replacing that
branch or its active completion work. Use the paired reviewed Memory change
before activating correspondence intake, retain exact previous deployments,
and reconcile old failed plans before any corrected submission. Confirm the
exact candidate and review-item readback before reporting a successful save.
