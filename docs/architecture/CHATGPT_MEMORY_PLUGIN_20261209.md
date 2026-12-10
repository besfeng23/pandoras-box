# ChatGPT Memory plugin continuation — 2026-12-09

This candidate continues the owner's approved Memory save, exact human review,
recall and correction workflow. It is based on the actual deployed gateway
commit `ac33f4b2b9d0ca222180f60b228654a79ea37ee2`, not the older `main`.
GitHub resolves the previous canonical repository URL to `besfeng23/pandoras-box`,
stable repository ID `1345495177`. Initial production provider readback on
2026-12-09 identified deployment `dpl_DYttSYKdmN1apq6cMZbJzk6Zhj5g` at this base.
Preserve the already-deployed Auth repair in PR #1084 and its stacked history.

## Product contract

- Candidate capture is a governed write. It preserves source, idempotency,
  explicit project/namespace and privacy validation without granting approval.
- `memory.inspect` reads an exact candidate receipt or current canonical record.
  Proposed content stays distinct from approved, current Memory.
- `memory.reviewSnapshot` and `memory.reviewReceipt` are authenticated owner
  reads. `memory.reviewCandidate` is exposed publicly only as a durable plan
  operation; it binds exact fingerprint, snapshot SHA-256, review version,
  decision and idempotency key.
- The current owner's OAuth bearer travels only through an ephemeral server
  binding, never tool arguments, serialized plans, audit records or Memory.
  Machine credentials, other roles and consumer resources cannot supply it.
- The separate dedicated Auth verifier checks live userinfo, current user and
  exact active owner membership. Legacy ChatGPT identity additionally requires
  the existing administrative binding. It creates no account or identity link.
- Tokyo native Memory separately rechecks the scoped human-to-Memory binding,
  exact review material and current permissions in one transaction. A lost
  response is reconciled by its durable receipt, without a blind write retry.

## Deployment boundaries

The main `/mcp` resource advertises the automatic Memory workflow in its MCP
initialization instructions and tool descriptions. Relevant project work starts
with scoped approved recall; durable authorized outcomes become governed,
pending-review candidates and are inspected after capture. The first paragraph
is self-contained for hosts that truncate metadata. Restricted consumer surfaces
do not inherit unavailable Memory or approval instructions. Existing tool names,
input schemas and explicit instruction overrides are preserved.

Project selection is separate from tool selection. The Pandora Memory service
and `pandoras-box-memory` repository use registered project key `memory`
(`43f619bb-ecc2-4a9a-bd56-424325eb81ac`). MCPMaster/Gateway and the `pandoras-box`
repository use `mcpmaster-pandoras-box`
(`7c686cbd-d968-49d5-86cc-918f5e777bd2`). The request's namespace remains explicit.
Other repository names must be resolved to their registered project scope using
authoritative context before retrieval or capture. These mappings are guidance,
not runtime aliases, query redirects or grants.

A fresh-chat probe against deployed source `0f4b602` selected Pandora Connect
automatically, but an explicit Memory repository question guessed project key
`pandoras-box-memory` and received `project_not_allowed`. MCP metadata version
`1.5.2-memory-project-scopes` repeats the known mapping within its self-contained
first 512 characters and the recall/search/capture descriptions. After deployment
and connection refresh, repeat that repository-specific read-only probe in a
fresh chat to verify `projectKey=memory`; metadata regression tests alone do not
prove model routing. Preserve the denied request as evidence, without widening
project authorization or silently using the Gateway project.

Refresh the existing primary ChatGPT connection after the new production source
is verified. Installed action permissions alone do not refresh cached tools or
server instructions. The server receives tool calls, not a background feed of
all conversations, and cannot guarantee plugin selection on every request.

The related Memory source is
`pandora-rvw-314296438-20260820/pandoras-box-memory`. Its lifecycle installation,
proposal grant and identity mapping are separately reviewable artifacts.
Neither a gateway deployment nor a machine plan approval approves a Memory
record. An ordinary preview cannot prove production-only workload identity;
do not broaden that identity merely to make a preview test pass.

Preserve all existing legacy verifier, memberships, users, OAuth clients,
grants and completed history. Before activation, bind the exact reviewed source,
authorized project/namespace, dedicated Auth verifier and Tokyo functions. The
new read/write paths need a real owner session and an explicitly reviewed native
binding. Do not infer that binding from matching email addresses.

## Verification and current limits

Automatic durable-plan context hydration shares the ordinary Memory read timeout
policy: 20,000 milliseconds by default, with `PANDORA_MEMORY_TIMEOUT_MS` accepting
only integer settings from 250 through 30,000 milliseconds. An absent or blank
setting retains the default; malformed or out-of-range configuration fails
closed. Explicit injected timeouts retain their existing precedence. The shared
resolver parses only the supplied setting and does not fetch credentials.

This removes the separate 8,000-millisecond plan-context budget. A production
evidence-candidate plan failed to hydrate while the scoped Memory response
completed near that earlier deadline; observed timing is consistent with budget
exhaustion, but the exact transport abort was not persisted. Expired reads still
produce unavailable context and block approval. Existing plan context remains
immutable: retry the workflow with a new plan and fresh valid context, without
changing the earlier plan, project identity, authorization or candidate state.
Virtual-clock regressions cover the later valid response, overall deadline,
configuration boundaries and explicit injection without real 20-second waits.

Local positive/negative owner-session, transport, native PostgreSQL and provider
response tests are distinct from hosted session verification. Type/build/test
results and dependency scans must be attached to the final source tree. The
Memory and gateway production dependency audits are separate from the isolated
engineering-toolchain audit.

Compatible tooling repairs retain the pinned Vercel CLI and upstream APIs.
The unused root `@vercel/node` development dependency is removed without changing
the production dependency graph. The isolated tooling uses Vercel `59.11.7`,
NFT `1.11.22`, and Mapbox's immutable upstream `node-pre-gyp` source commit
`be618942a55a7d053eb710a175799d6b8d9a883c`, which includes the upstream tar 8
API migration. Its package version is `2.0.4-pre.0`; this is an official source
pin rather than a published stable npm release. The lockfile resolves tar
`8.1.5` and verifies the archive integrity. Root and tooling audits returned
zero findings on 2026-12-09, with the audit gates unchanged.

Archive completion, extraction, NFT, Python tracing and real Vercel builder/dev
paths have separate regression proof. Optional authenticated S3 helpers were
reviewed but not exercised. CI bootstraps the pinned PostHog binary explicitly
after the initial script-disabled tooling installation and uses the audited
local Vercel CLI for exact-source production builds and deployments.

In this verified production path, `vercel.json.env` supplies the effective Memory
scopes. Keep its versioned value at
`memory:health,memory:read,memory:write,memory:evidence-candidate:submit`.
Matching the project dashboard is optional drift cleanup, not an activation
prerequisite. Preserve the canonical Memory origin, `real_life` routing, governed
mutation setting and machine `can_approve=false`. Before claiming activation,
prove candidate submission and a read-only `memory.reviewSnapshot` through the
current authenticated owner on the final release. Scope configuration does not
replace the scoped native owner binding or authorize canonical approval.

Rollback restores the prior gateway and Memory deployments and disables the new
owner entrypoint. Preserve any completed Memory receipts and correction history;
use the scoped grant rollback/forward recovery, not deletion of reviewed history.
