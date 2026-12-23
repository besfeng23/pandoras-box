# Deprecated Source Denylist

**Effective:** 2026-12-23  
**Project:** `mcpmaster-pandoras-box`  
**Mode:** fail closed

This is the current operational denylist. Integrity-bound historical status snapshots and audit logs are preserved unchanged.

## Canonical authority

- Operating source of truth: Pandora Memory hard-canon state.
- Canonical source repository: `besfeng23/pandoras-box`.
- Canonical Memory source repository: `besfeng23/pandoras-box-memory`.
- Canonical source branch: `main`.
- Verified main baseline for this migration: `a310c5c1508c6c231d06a935e22e2833e3d16ecf`.
- Existing Vercel service remains `mcpmaster` / `prj_Y5rZVcq8xJVzHVt4uvfmg9wPvXMk` at `https://mcpmaster.vercel.app` while parallel migration proceeds.

## Operationally blacklisted legacy sources

The following identities are historical evidence only and must never be selected as a current source, default remote, build source, release source, or project-status authority:

- every repository matching `mbanatao/*`, case-insensitively;
- every repository matching `pandora-rvw-314296438-20260820/*`;
- all Vercel Git metadata identifying either legacy GitHub owner.

The former owner identity may remain in immutable audit records, old issue references, deployment metadata, and forensic evidence. Those records do not grant operational authority.

## Vercel migration boundary

- Keep the existing `mcpmaster` project and `mcpmaster.vercel.app` service intact during migration.
- An additive parallel project named `pandoras-box-sincera` with hostname `pandoras-box.sincera.chat` is permitted.
- Do not rename, delete, pause, overwrite, or redirect the existing production service as part of the parallel deployment.
- Do not move MCP clients until the new endpoint passes the full health, OAuth, Memory, and GitHub identity/read-access verification.
- Root, `www`, and existing TXT records for `sincera.chat` are outside the subdomain change.

## Forbidden uses

Legacy sources must not determine current project state, become the canonical/default Git source, receive new normal development work, trigger or authorize a new normal production release, be treated as proof of current source parity, overwrite newer Pandora evidence, or be cited from integrity-bound historical status surfaces as if current.

## Permitted uses

Legacy sources and preserved snapshots may be read only for forensic comparison, content-hash verification, source recovery, parent-lineage preservation, rollback evidence, and deployment provenance.

## Preservation rule

Do not delete or rewrite historical evidence. Quarantine it from operational authority. Any process attempting to use a deprecated source operationally must fail closed.
