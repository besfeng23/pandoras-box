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
- Execution ledger: not yet verified on that project. Its current inventory has no `mcpmaster-supabase-control` Edge Function or execution-ledger tables. The runtime ledger/control clients still reference `jcyqixttuebxqqfkjonq`; do not repoint them until the intended ledger schema, function, and data parity are verified.
- Pandora Memory database: Tokyo project `xyefkykwuppbweabvvmk`.
- Pandora Memory health currently reports `ok: true` through the connected Memory service.

The MCP Auth/OAuth project ref and current Auth redirect/issuer allowlists still require an authenticated provider readback. Do not change those settings until the exact project identity and existing allowlist are read and preserved.

Keep the Memory runtime on Tokyo. Do not redirect Memory requests to the former Sydney project or change schemas, RLS policies, grants, Edge Functions, or ledger data during this parallel deployment.

## GitHub identity and credentials

- Canonical GitHub login: `besfeng23`.
- Canonical source repository: `besfeng23/pandoras-box`.
- The parallel project must use a fresh PAT belonging to `besfeng23`, with GitHub mutations disabled for initial verification.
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
