# ezevd ledger-only migration bundle

Target Supabase project: `ezevdupejriywcwqaskl`.

This project-specific bundle is intentionally isolated from the default
`supabase/migrations` chain. It contains only Pandora's native execution-plan
ledger, its audit chain, plan-memory-context envelope, and distributed
rate-limit reservation bucket/RPC. It does not copy provider credentials,
connector installations, owner-auth tables, mobile state, OAuth state, or
canonical source-authority records.

The native ledger is intake-free: it does not create or reference the retired
ProjectOS intake tables or an `intake_id` foreign key. Memory reads, canonical
Memory writes, and Memory storage remain on `xyefkykwuppbweabvvmk`; this bundle
does not move Memory data.

## Preconditions

- The target already has `public.organizations` and the exact control
  organization `2270b266-59da-4c39-bfd9-9f8d08352af0`. The first migration fails closed if either is absent.
- Supabase's `service_role`, `auth.jwt()`, and `extensions.digest()` are
  available.
- Before enabling the repointed GitHub/Supabase catalog and runtime-security
  resolvers, verify their existing RPCs, backing tables, and Vault-backed
  credential references are separately provisioned on ezevd. They are
  intentionally outside this ledger-only bundle.
- The `mcpmaster-supabase-control` and `mcpmaster-plan-context` Edge Functions
  must be deployed to ezevd only in a separately approved release. This PR
  does not deploy either function.

## Apply order

Apply these files to ezevd only, in lexical order:

1. `migrations/20261129000100_execution_ledger_base.sql`
2. `migrations/20261129000200_execution_plan_context.sql`
3. `migrations/20261129000300_execution_plan_context_hardening.sql`
4. `migrations/20261129000400_pandora_native_execution_ledger.sql`
5. `migrations/20261129000500_runtime_rate_limit_reservations.sql`

Do not run `supabase db push` from the repository root for this folder. It is
not the default Supabase CLI migration directory. Use a reviewed, explicit
ezevd-only apply path after approval and a target backup.

## Invocation controls

- The runtime rate-limit client reserves up to five quota slots in one Edge
  invocation, then consumes the reserved slots locally for that IP/window.
  The database counts reservations atomically, so multiple Vercel instances
  cannot spend the same slot. An instance recycle can conservatively waste
  unused reserved slots; it cannot increase the global allowance.
- GitHub and Supabase catalog lookups are cached for five minutes with
  in-flight request coalescing. Runtime security configuration is cached for
  30 seconds with in-flight coalescing.
- The owner console automatic refresh is reduced from one minute to five
  minutes and focus/visibility refreshes are debounced by the same interval.
- Repository inspection found no direct GitHub webhook handler invoking
  `mcpmaster-supabase-control`; the observed repeated fan-out was the
  canonical-status refresh path and its catalog resolver calls. No webhook
  subscription or delivery configuration is changed by this PR.

## Validation and rollback

First validate on an isolated disposable ezevd-compatible project. Check
migration replay, service-role-only RPC grants, organization binding, plan
lifecycle, audit-chain verification, context hash/immutability triggers, and
rate-limit reservation concurrency. Do not use a live rate-limit RPC call as
a "read-only" probe: it reserves quota and is a write.

The rollback script is
`rollback/20261129000100_rollback_execution_ledger.sql`. It refuses to run
unless all five ledger/rate-limit tables exist and are empty. If any plan,
audit, context, or rate-limit row exists, take a backup and forward-recover;
do not force-drop the evidence.
