# Canonical deployment target

Updated: 2026-12-23 (Asia/Manila)

## Source of truth

- Canonical GitHub repository: `besfeng23/pandoras-box`
- Canonical branch: `main`
- Pandora Memory service and database remain on the Tokyo Supabase project `xyefkykwuppbweabvvmk`.
- Production changes must be traceable to merged canonical source and authenticated provider readback.
- Historical audit records, migration snapshots and immutable release evidence are preserved; they do not grant operational authority to retired GitHub identities.

## Vercel targets

### Existing production service — preserve

- Project: `mcpmaster`
- Project ID: `prj_Y5rZVcq8xJVzHVt4uvfmg9wPvXMk`
- Team slug: `mbanatao`
- Team ID: `team_3yw1CN59ce4pj5SwyQGCAqN3`
- Production origin: `https://mcpmaster.vercel.app`
- State: keep live and unchanged while the parallel migration is verified.
- Its historical Git binding is not the canonical source authority. Do not repoint, rename, pause, delete, or overwrite this service as part of the parallel deployment.

### Parallel migration target — pending

- Project name: `pandoras-box-sincera`
- Team: `mbanatao`
- Source: `besfeng23/pandoras-box` `main`, delivered by CLI/tarball rather than a Git integration.
- Custom hostname: `pandoras-box.sincera.chat`
- Status: not created. Vercel project creation returned 403 for the connected account; the available CLI session is logged out.
- No deployment, project environment, domain alias, DNS record, or OAuth allowlist has been changed.

Do not migrate MCP clients until the new endpoint passes the health, OAuth, Memory and GitHub identity checks below. Preserve the `sincera.chat` apex, `www`, and existing TXT records; configure only the requested subdomain.

## Supabase targets

Pandora uses separate backend responsibilities:

- MCP Auth/OAuth Supabase project: `ezevdupejriywcwqaskl` (active; `pandora-mcp-legacy-auth` and `pandora-memory-owner-auth` are deployed, with membership and legacy identity-binding tables present).
- Execution ledger location is **not** ezevdupe. A read-only Supabase PAT inventory confirms `jcyqixttuebxqqfkjonq` (`pandoras-box`, `ap-southeast-2`, `ACTIVE_HEALTHY`) is the current control/ledger project. It has active `mcpmaster-supabase-control` Edge Function v86 and `private.execution_plans`, `private.execution_plan_contexts`, `private.execution_audit_events`, `private.execution_audit_chain_state`, `private.execution_dispatch_outbox`, and `private.execution_learning_outbox` tables.
- `ezevdupejriywcwqaskl` currently hosts MCP Auth/OAuth (`pandora-mcp-legacy-auth`, `pandora-memory-owner-auth`, `god-board-db`) and membership/identity-binding tables, but no execution-ledger tables or `mcpmaster-supabase-control` function.
- This contradicts the requested topology of keeping the ledger on ezevdupe. Do not repoint or migrate the live ledger until the owner confirms the intended cutover; keep the existing `mcpmaster` ledger endpoint untouched.
- Pandora Memory database: Tokyo project `xyefkykwuppbweabvvmk`.
- Pandora Memory health currently reports `ok: true` through the connected Memory service.

OIDC metadata has been read-only verified: both `/.well-known/openid-configuration` and `/.well-known/oauth-authorization-server` return HTTP 200 with issuer `https://ezevdupejriywcwqaskl.supabase.co/auth/v1`. Existing `auth.oauth_clients` rows include the ChatGPT callback `https://chatgpt.com/connector/oauth/OPSG2VnXEltY` and Vercel callback `https://connect.vercel.com/callback`; no `pandoras-box.sincera.chat` callback is registered. These are client redirect URIs, not the MCP resource origin. Configure the new host as `PANDORA_MCP_RESOURCE_ORIGIN`; add a redirect URI only if a real callback route is identified. Preserve all existing callbacks. After project creation, add its Vercel project identity to `pandora-mcp-legacy-auth` additively, preserving `mcpmaster`.

Keep the Memory runtime on Tokyo. Do not redirect Memory requests to the former Sydney project or change schemas, RLS policies, grants, Edge Functions, or ledger data during this parallel deployment.

## GitHub identity and credentials

- Canonical GitHub login: `besfeng23`.
- Canonical source repository: `besfeng23/pandoras-box`.
- GitHub MCP authenticated login verified as `besfeng23` (numeric ID `136943241`); read-only GET access to `besfeng23/Nomothea` and `besfeng23/rullan-borromeo` succeeded.
- The parallel project must use a fresh PAT belonging to `besfeng23`, with GitHub mutations disabled for initial verification. The inspected Vault entries yielded a Supabase PAT, not a fresh GitHub PAT or Vercel token; do not reuse the existing `mcpmaster` `GITHUB_TOKEN`.
- Never copy `PANDORA_TRUSTED_EXTERNAL_REVIEW_APP_ID` into the new project.
- Never commit PATs, Vercel tokens, Supabase service-role keys, OIDC tokens, or protection-bypass values.

## Required verification before traffic migration

1. Deploy the exact reviewed `main` SHA from `besfeng23/pandoras-box`.
2. Attach only `pandoras-box.sincera.chat`; preserve apex, `www`, and existing TXT records.
3. Read and preserve Supabase Auth redirect/issuer allowlists, then add the new endpoint URLs without removing existing values.
4. Verify `/health`, OAuth metadata, and Tokyo `memory.health` (`ok: true`, `pandora-connected`).
5. Verify GitHub MCP identity is `besfeng23` (numeric ID `136943241`), not the retired numeric account identity `318946998`.
6. Verify read-only GET access to `besfeng23/Nomothea` and `besfeng23/rullan-borromeo`.
7. Keep clients on `mcpmaster.vercel.app` until every check passes and the owner explicitly authorizes migration.

## Safety

Never commit GitHub PATs, Vercel access tokens, Supabase service-role keys, OIDC tokens, automation-bypass secrets, or any other credentials to this repository or semantic memory.
