# Canonical deployment target

Updated: 2026-12-23 (Asia/Manila)

## Source of truth

- Canonical GitHub repository: `besfeng23/pandoras-box`
- Canonical branch: `main`
- Canonical Memory repository: `besfeng23/pandoras-box-memory`
- Verified source baseline for the parallel migration: `a310c5c1508c6c231d06a935e22e2833e3d16ecf`
- Historical repositories and audit artifacts remain evidence only; they are not active runtime authorities.

## Vercel targets

- Team: `mbanatao` (`team_3yw1CN59ce4pj5SwyQGCAqN3`)
- Existing service: project `mcpmaster` (`prj_Y5rZVcq8xJVzHVt4uvfmg9wPvXMk`), currently serving `mcpmaster.vercel.app`.
- Parallel target project: `pandoras-box-sincera` (creation and deployment pending provider permission).
- Parallel target hostname: `pandoras-box.sincera.chat`.
- Source delivery must use the canonical repository's exact source through CLI/tarball upload; do not attach the blocked legacy GitHub integration.
- Keep `mcpmaster.vercel.app` available throughout the dual-host migration. Do not move MCP clients until health, OAuth metadata, Memory health, GitHub identity, and required repository reads are independently verified.

The parallel project is additive. It does not rename, replace, pause, delete, or reconfigure the existing `mcpmaster` service. Root, `www`, and existing TXT records for `sincera.chat` are outside this hostname change.

## Supabase targets

- MCP Auth/OAuth and its ledger: `ezevdupejriywcwqaskl` (`https://ezevdupejriywcwqaskl.supabase.co`).
- Pandora Memory database: Tokyo project `xyefkykwuppbweabvvmk`.
- The runtime's separate Supabase provider-management catalog currently resolves through the existing `mcpmaster-supabase-control` endpoint on `jcyqixttuebxqqfkjonq`. This is not the MCP Auth/OAuth ledger or the Tokyo Memory database; do not redirect it without verifying the replacement function and account catalog.

Preserve the existing Edge Functions, schemas, RLS policies, grants, ledger, and Memory runtime. The new Vercel project must point its MCP Auth configuration at `ezevdupejriywcwqaskl` and retain the Memory service origin that is backed by Tokyo Supabase.

## GitHub identity

- Canonical owner: `besfeng23`.
- Canonical repository allowlist must include `besfeng23/pandoras-box`.
- New project GitHub access must use a fresh PAT belonging to `besfeng23`; do not reuse the legacy reviewer token.
- Keep GitHub mutations disabled for the initial read-only verification.
- Do not copy `PANDORA_TRUSTED_EXTERNAL_REVIEW_APP_ID` into the new project.

## Deployment and verification rules

1. Preserve the existing Vercel project and all live services.
2. Deploy the exact reviewed source SHA without enabling the blocked GitHub project integration.
3. Add only the `pandoras-box.sincera.chat` subdomain; do not change the apex, `www`, or existing TXT records.
4. Add the new OAuth redirect/issuer URLs to the MCP Auth project only after reading its current allowlist and preserving all existing entries.
5. Verify `/health`, OAuth metadata, `memory.health`, GitHub identity `besfeng23`, and read-only access to `besfeng23/Nomothea` and `besfeng23/rullan-borromeo`.
6. Keep client traffic on `mcpmaster.vercel.app` until all checks pass and the owner explicitly authorizes traffic migration.
7. Never commit PATs, Vercel tokens, Supabase service-role keys, OIDC tokens, or other credentials.
