# Memory owner verification

This is a separate, read-only verifier for an explicitly authenticated human
owner. It creates no users, bindings, memberships, OAuth clients, sessions,
credentials, project grants, approvals or Memory records.

Deploy only to the dedicated Redapple Auth project `ezevdupejriywcwqaskl`, slug
`pandora-memory-owner-auth`, with `verify_jwt=false`. The entrypoint independently
verifies the production MCPMaster Vercel OIDC JWT. The default Supabase gateway
cannot validate that workload JWT. Keep this bundle outside the shared control
project's `supabase/functions` bulk deployment and release allowlist.

## Exact request and response

The only request is POST with JSON `{}`, no Origin or query string, and both:

- `Authorization: Bearer <production MCPMaster Vercel OIDC JWT>`;
- `x-pandora-owner-authorization: Bearer <actual MCP user's OAuth access token>`.

The authenticated human bearer must travel only in this ephemeral header. It
must not be copied into tool arguments, plans, hashes of serialized headers,
audit payloads, Memory, logs, exceptions or source. Neither an actor ID passed
in JSON nor a production workload by itself is a human identity proof.

Success is exactly:

```json
{
  "ok": true,
  "auth_issuer": "https://ezevdupejriywcwqaskl.supabase.co/auth/v1",
  "auth_subject": "the-verified-current-user-uuid",
  "organization_id": "2270b266-59da-4c39-bfd9-9f8d08352af0",
  "role": "owner",
  "verified_at": "an-ISO-UTC-timestamp",
  "authentication": "dedicated_oauth"
}
```

`authentication` is `legacy_chatgpt_migration` for the supported legacy client.
No bearer, secret, email, profile, provider response, legacy subject or service
configuration is returned. Responses are `no-store` JSON with `nosniff`.

## Independent verification paths

The production OIDC identity is the same exact identity permitted by the
existing deployed legacy verifier. Preview, development, mixed team/project,
foreign audience and wrong subject identities fail before private reads.

Decoded user JWT fields select one fixed verification path and are initially
untrusted. The legacy issuer and exact ChatGPT client are verified through the
unchanged existing legacy core: live legacy Auth userinfo; exact active
administrative legacy/current identity binding; current dedicated Auth user;
and active membership. The wrapper additionally requires the resulting current
role to be exactly `owner`.

For the dedicated issuer, the bearer must have a valid OAuth client and session
UUID, a single accepted audience, and valid token times. The verifier calls the
fixed dedicated Auth OAuth userinfo endpoint with the exact bearer and requires
the returned subject to match. It then checks the current user and exact active
owner membership in organization `2270b266-59da-4c39-bfd9-9f8d08352af0`. A failed
modern verification is never retried through the legacy issuer. `admin`,
`operator`, `member`, `viewer` and user-supplied owner claims do not authorize
owner review. Existing AAL policy is preserved; this change neither adds a
historical MFA requirement nor removes an active authentication safeguard.

Private GET reads use only the dedicated function's built-in Supabase service
configuration, pinned to the dedicated origin. The service credential is never
sent to legacy Auth or returned to callers. There is no token/configuration
mutation, fallback account, arbitrary host or generic provider request surface.

An authenticated owner result is an identity assertion to the native Memory
owner transport. It does not approve a candidate or map this human to imported
Memory rows. That transport must separately enforce the active scoped binding,
the actual human-reviewed snapshot/action, native transaction contract and
durable receipt. It must not treat a machine plan approval as canonical review.

## Bounds and failure behavior

The shared request budget is 10 seconds, including OIDC validation, at most
2 seconds of request-body reading and all provider calls. Each provider read
has a 4-second maximum without resetting the shared budget. The request cap is
256 actual bytes and each bearer is at most 8,192 bytes. Provider JSON bodies
are capped at 8 KiB for private projections, 16 KiB for userinfo, and 64 KiB for
the exact current-user lookup. Redirects, malformed JSON/UTF-8, unsupported
content types and oversized or stalled responses fail closed. Cancellation and
late-fetch cleanup cannot extend the deadline. There are no automatic retries.

Failures return only `{ "ok": false, "error": "..." }`:

| HTTP | Error | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | Nonempty/malformed JSON, wrong media type or unsupported encoding. |
| 401 | `unauthorized` | Invalid workload, unsupported/invalid/expired/revoked user bearer, or mismatched verified subject. |
| 403 | `owner_required` | No current exact owner authority, binding or eligible current user. |
| 403 | `not_allowed` | Browser Origin or query-string override. |
| 405 | `method_not_allowed` | Method other than POST. |
| 408 | `request_timeout` | Inbound body did not complete within its budget. |
| 413 | `request_too_large` | Declared or actual request exceeds the cap. |
| 503 | `verification_unavailable` | Provider/configuration/verification failure, ambiguous response or deadline. |

## Source and proof

The deployable files are `index.ts`, `owner-core.mjs`,
`legacy-bridge-core.mjs`, `identity-policy.mjs` and `deno.json` from the same full
reviewed commit. The legacy core and production identity policy are byte-for-byte
copies from the existing separate legacy function; tests require parity. The
entrypoint preserves the exact existing OIDC verifier and server-only key
resolution, changing only the handler import/factory. This makes the new
function self-contained without rewriting the deployed legacy endpoint or
depending on `../` imports outside its explicit deployment bundle.

Run:

```sh
node --test test/pandora-memory-owner-auth-edge.test.js
npx --yes deno-bin@2.2.7 check --node-modules-dir=none --frozen supabase/auth-functions/pandora-memory-owner-auth/index.ts
```

The focused tests exercise both authentication lanes, exact identity policies,
live membership changes, revoked sessions, missing bindings, current-user
status, strict owner role, private-data projection, request/response bounds,
noncooperative streams/fetches, shared deadlines and credential isolation with
synthetic requests. They do not establish an actual provider deployment or live
human-session proof. Release requires exact source/metadata readback and a
properly authorized authenticated owner journey. Disable the new Memory owner
transport before removing this function on rollback; preserve the old legacy
verifier and all completed Memory receipts/history.
