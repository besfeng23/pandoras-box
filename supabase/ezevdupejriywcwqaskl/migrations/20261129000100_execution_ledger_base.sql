-- ezevd project-specific, native-only execution ledger.
-- This is intentionally outside supabase/migrations so it cannot be applied to
-- the retained operator-auth project by a default repository migration push.
-- Preconditions are checked before any ledger object is created.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '5min';

do $preflight$
begin
  if to_regclass('public.organizations') is null then
    raise exception 'ezevd ledger requires the existing public.organizations table';
  end if;
  if not exists (select 1 from public.organizations where id = '2270b266-59da-4c39-bfd9-9f8d08352af0'::uuid) then
    raise exception 'ezevd ledger requires the existing Pandora control organization 2270b266-59da-4c39-bfd9-9f8d08352af0';
  end if;
  if to_regclass('private.execution_plans') is not null
     or to_regclass('private.execution_audit_chain_state') is not null
     or to_regclass('private.execution_audit_events') is not null
     or to_regclass('private.execution_plan_contexts') is not null
     or to_regclass('public.runtime_rate_limit_buckets') is not null then
    raise exception 'ezevd ledger objects already exist; reconcile target state before applying this bundle';
  end if;
end;
$preflight$;

create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;

revoke all on schema private from public, anon, authenticated;

create table if not exists private.execution_plans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_id uuid not null,
  tool text not null check (length(tool) between 1 and 200),
  risk text not null check (risk in ('read', 'write', 'destructive')),
  args jsonb not null default '{}'::jsonb check (jsonb_typeof(args) = 'object'),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  status text not null check (
    status in ('pending_approval', 'approved', 'executing', 'completed', 'failed', 'expired')
  ),
  expires_at timestamptz not null,
  approved_at timestamptz,
  approved_by text,
  claimed_at timestamptz,
  completed_at timestamptz,
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  error text,
  result_summary jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, request_id)
);

create index if not exists execution_plans_org_created_idx
  on private.execution_plans (organization_id, created_at desc);

create index if not exists execution_plans_org_status_idx
  on private.execution_plans (organization_id, status, expires_at);

create table if not exists private.execution_audit_chain_state (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  last_sequence bigint not null default 0,
  last_hash text not null default repeat('0', 64)
    check (last_hash ~ '^[0-9a-f]{64}$'),
  updated_at timestamptz not null default now()
);

create table if not exists private.execution_audit_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  sequence bigint not null,
  plan_id uuid references private.execution_plans(id) on delete set null,
  request_id uuid,
  event_type text not null,
  status text not null,
  tool text,
  risk text check (risk is null or risk in ('read', 'write', 'destructive')),
  payload_hash text check (payload_hash is null or payload_hash ~ '^[0-9a-f]{64}$'),
  details jsonb not null default '{}'::jsonb,
  previous_hash text not null check (previous_hash ~ '^[0-9a-f]{64}$'),
  event_hash text not null check (event_hash ~ '^[0-9a-f]{64}$'),
  occurred_at timestamptz not null default now(),
  unique (organization_id, sequence),
  unique (organization_id, event_hash)
);

create index if not exists execution_audit_org_sequence_idx
  on private.execution_audit_events (organization_id, sequence desc);

alter table private.execution_plans enable row level security;
alter table private.execution_audit_chain_state enable row level security;
alter table private.execution_audit_events enable row level security;

revoke all on table private.execution_plans from public, anon, authenticated;
revoke all on table private.execution_audit_chain_state from public, anon, authenticated;
revoke all on table private.execution_audit_events from public, anon, authenticated;

create or replace function private.assert_control_service_role()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_user not in ('postgres', 'service_role')
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;
end;
$$;

revoke all on function private.assert_control_service_role() from public, anon, authenticated;

create or replace function private.append_execution_audit(
  p_organization_id uuid,
  p_plan_id uuid,
  p_request_id uuid,
  p_event_type text,
  p_status text,
  p_tool text,
  p_risk text,
  p_payload_hash text,
  p_details jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  chain private.execution_audit_chain_state%rowtype;
  next_sequence bigint;
  normalized_details jsonb := coalesce(p_details, '{}'::jsonb);
  occurred timestamptz := clock_timestamp();
  canonical text;
  next_hash text;
begin
  perform private.assert_control_service_role();

  insert into private.execution_audit_chain_state (organization_id)
  values (p_organization_id)
  on conflict (organization_id) do nothing;

  select *
  into chain
  from private.execution_audit_chain_state
  where organization_id = p_organization_id
  for update;

  next_sequence := chain.last_sequence + 1;
  canonical := concat_ws(
    '|',
    p_organization_id::text,
    next_sequence::text,
    coalesce(p_plan_id::text, ''),
    coalesce(p_request_id::text, ''),
    p_event_type,
    p_status,
    coalesce(p_tool, ''),
    coalesce(p_risk, ''),
    coalesce(p_payload_hash, ''),
    normalized_details::text,
    occurred::text,
    chain.last_hash
  );
  next_hash := encode(extensions.digest(convert_to(canonical, 'UTF8'), 'sha256'), 'hex');

  insert into private.execution_audit_events (
    organization_id,
    sequence,
    plan_id,
    request_id,
    event_type,
    status,
    tool,
    risk,
    payload_hash,
    details,
    previous_hash,
    event_hash,
    occurred_at
  )
  values (
    p_organization_id,
    next_sequence,
    p_plan_id,
    p_request_id,
    p_event_type,
    p_status,
    p_tool,
    p_risk,
    p_payload_hash,
    normalized_details,
    chain.last_hash,
    next_hash,
    occurred
  );

  update private.execution_audit_chain_state
  set last_sequence = next_sequence,
      last_hash = next_hash,
      updated_at = occurred
  where organization_id = p_organization_id;

  return jsonb_build_object(
    'sequence', next_sequence,
    'previousHash', chain.last_hash,
    'eventHash', next_hash,
    'occurredAt', occurred
  );
end;
$$;

revoke all on function private.append_execution_audit(
  uuid, uuid, uuid, text, text, text, text, text, jsonb
) from public, anon, authenticated;

grant usage on schema private to service_role;

create or replace function public.list_execution_audit(
  p_organization_id uuid,
  p_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_control_service_role();

  return coalesce((
    select jsonb_agg(event_row order by (event_row ->> 'sequence')::bigint desc)
    from (
      select jsonb_build_object(
        'sequence', event.sequence,
        'planId', event.plan_id,
        'requestId', event.request_id,
        'eventType', event.event_type,
        'status', event.status,
        'tool', event.tool,
        'risk', event.risk,
        'payloadHash', event.payload_hash,
        'details', event.details,
        'previousHash', event.previous_hash,
        'eventHash', event.event_hash,
        'occurredAt', event.occurred_at
      ) as event_row
      from private.execution_audit_events event
      where event.organization_id = p_organization_id
      order by event.sequence desc
      limit least(greatest(coalesce(p_limit, 100), 1), 500)
    ) listed
  ), '[]'::jsonb);
end;
$$;

create or replace function public.verify_execution_audit_chain(
  p_organization_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  event private.execution_audit_events%rowtype;
  expected_previous text := repeat('0', 64);
  expected_sequence bigint := 1;
  canonical text;
  expected_hash text;
begin
  perform private.assert_control_service_role();

  for event in
    select *
    from private.execution_audit_events
    where organization_id = p_organization_id
    order by sequence asc
  loop
    if event.sequence <> expected_sequence or event.previous_hash <> expected_previous then
      return jsonb_build_object(
        'valid', false,
        'failedSequence', event.sequence,
        'reason', 'sequence_or_previous_hash_mismatch'
      );
    end if;

    canonical := concat_ws(
      '|',
      event.organization_id::text,
      event.sequence::text,
      coalesce(event.plan_id::text, ''),
      coalesce(event.request_id::text, ''),
      event.event_type,
      event.status,
      coalesce(event.tool, ''),
      coalesce(event.risk, ''),
      coalesce(event.payload_hash, ''),
      event.details::text,
      event.occurred_at::text,
      event.previous_hash
    );
    expected_hash := encode(extensions.digest(convert_to(canonical, 'UTF8'), 'sha256'), 'hex');

    if expected_hash <> event.event_hash then
      return jsonb_build_object(
        'valid', false,
        'failedSequence', event.sequence,
        'reason', 'event_hash_mismatch'
      );
    end if;

    expected_previous := event.event_hash;
    expected_sequence := expected_sequence + 1;
  end loop;

  return jsonb_build_object(
    'valid', true,
    'eventCount', expected_sequence - 1,
    'lastHash', expected_previous
  );
end;
$$;

revoke all on function public.list_execution_audit(uuid, integer) from public, anon, authenticated;
revoke all on function public.verify_execution_audit_chain(uuid) from public, anon, authenticated;
grant execute on function public.list_execution_audit(uuid, integer) to service_role;
grant execute on function public.verify_execution_audit_chain(uuid) to service_role;

commit;
