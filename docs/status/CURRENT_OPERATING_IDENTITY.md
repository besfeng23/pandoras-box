# Current operating identity

Observed: 2026-12-23  
Classification: **current operational identity** (not a historical status surface)

Integrity-bound historical status snapshots and audit records remain unchanged. Live service state must be established through authenticated provider readbacks, including authenticated `GET /api/operator/status` on the existing service.

## Canonical source

| Field | Value |
| --- | --- |
| GitHub repository | `besfeng23/pandoras-box` |
| Branch | `main` |
| Verified main baseline | `a310c5c1508c6c231d06a935e22e2833e3d16ecf` |
| Memory repository | `besfeng23/pandoras-box-memory` |
| Operating source of truth | Pandora Memory hard-canon + exact committed source on this repository |

The retired `pandora-rvw-314296438-20260820` owner is historical evidence only. mbanatao/* is historical evidence only; neither identity is an operational Git source.

Never commit bypass secrets, PATs, Supabase keys, Vercel tokens, or reviewer-app credentials.

## Existing Vercel service (preserve during migration)

Live status must be confirmed through authenticated provider readbacks, including authenticated `GET /api/operator/status` on the existing service.

| Field | Value |
| --- | --- |
| Project name | `mcpmaster` |
| Project ID | `prj_Y5rZVcq8xJVzHVt4uvfmg9wPvXMk` |
| Team ID | `team_3yw1CN59ce4pj5SwyQGCAqN3` |
| Production origin | `https://mcpmaster.vercel.app` |
| Existing service state | Preserve; no client traffic migration until parallel endpoint is verified |

The existing project's provider metadata may still contain legacy Git binding. Treat that binding as historical provenance, not as the canonical source. Do not modify or replace the live service as part of the parallel deployment.

## Parallel Vercel target (pending)

| Field | Value |
| --- | --- |
| Project name | `pandoras-box-sincera` |
| Team | `mbanatao` |
| Hostname | `pandoras-box.sincera.chat` |
| Source | `besfeng23/pandoras-box` `main`, delivered by CLI/tarball |
| Status | Blocked: mbanatao membership is OWNER, but connected Vercel API project creation returns 403; no deployment or domain alias yet |

## Current access and credential blockers

- The only Vercel credential found in accessible Supabase Vault inventories is scoped to `jovenong23-5675` / `barangayoss-projects`; it cannot create resources under `mbanatao`.
- No fresh GitHub PAT for `besfeng23` was found in the accessible Vault inventories.
- Supabase inventory returns the MCP Auth/OAuth project ref as `ezevdupejriywcqaskl` (19 characters); Supabase management tools require a 20-character ref and the corresponding hostname did not resolve. The OAuth allowlist was not read or changed.

## Shared backend identities

- MCP Auth/OAuth and ledger: Supabase project `ezevdupejriywcqaskl`.
- Pandora Memory database: Tokyo Supabase project `xyefkykwuppbweabvvmk`.
- Tokyo Memory project `xyefkykwuppbweabvvmk` is `ACTIVE_HEALTHY`; its Memory Edge Functions are present and Pandora Memory health reports `ok: true`.
- Preserve all existing Edge Functions, schemas, RLS policies, grants, and ledger data.
- Do not redirect the separate provider-management catalog until its replacement is independently verified.

## GitHub identity

- Canonical GitHub login: `besfeng23`.
- Canonical repository allowlist must include `besfeng23/pandoras-box`.
- New deployment must use a fresh `besfeng23` PAT, with GitHub mutations disabled for initial verification.
- Never copy `PANDORA_TRUSTED_EXTERNAL_REVIEW_APP_ID` into the new project.
- Do not commit PATs, Vercel tokens, Supabase keys, OIDC tokens, or other credentials.

## Release and migration gates

1. Deploy the exact reviewed source from `besfeng23/pandoras-box`.
2. Attach only `pandoras-box.sincera.chat`; preserve apex, `www`, and existing TXT records.
3. Add OAuth redirect/issuer URLs only after reading and preserving the current allowlist.
4. Verify `/health`, OAuth metadata, `memory.health`, GitHub identity `besfeng23`, and read-only access to `besfeng23/Nomothea` and `besfeng23/rullan-borromeo`.
5. Keep client traffic on `mcpmaster.vercel.app` until every check passes and the owner explicitly authorizes traffic migration.
