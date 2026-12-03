-- Dedicated Pandora MCP Auth project only (ezevdupejriywcwqaskl).
-- Keep this out of the control project's automatic migration directory.
-- A verified legacy OAuth identity can resolve only to an existing current
-- membership. This migration creates no user, token, role, or active binding.

create table public.pandora_mcp_legacy_identity_bindings (
  legacy_issuer text not null,
  legacy_client_id uuid not null,
  legacy_user_id uuid not null,
  current_user_id uuid not null,
  organization_id uuid not null,
  status text not null default 'disabled',
  reason text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (legacy_issuer, legacy_client_id, legacy_user_id),
  constraint pandora_legacy_issuer_exact check (
    legacy_issuer = 'https://jcyqixttuebxqqfkjonq.supabase.co/auth/v1'
  ),
  constraint pandora_legacy_chatgpt_client_exact check (
    legacy_client_id = 'e96182a8-4253-4ecb-b380-2521b17556d1'::uuid
  ),
  constraint pandora_legacy_status_valid check (status in ('active', 'disabled')),
  constraint pandora_legacy_reason_bounded check (length(reason) between 16 and 500),
  constraint pandora_legacy_current_membership foreign key (
    organization_id, current_user_id
  ) references public.pandora_mcp_memberships (organization_id, user_id)
    on delete cascade
);

alter table public.pandora_mcp_legacy_identity_bindings enable row level security;
revoke all on table public.pandora_mcp_legacy_identity_bindings
  from public, anon, authenticated, service_role;
grant select on table public.pandora_mcp_legacy_identity_bindings to service_role;
grant select on table public.pandora_mcp_memberships to service_role;

comment on table public.pandora_mcp_legacy_identity_bindings is
  'Server-managed account links for the production-only Pandora MCP migration verifier. No email matching or role grants. Disable a binding to revoke this path.';

-- Rollback/containment: disable the gateway feature flag and set active binding
-- statuses to disabled. Retain the table and source evidence. The original
-- current-issuer authentication and authenticated self-read policy are intact.
