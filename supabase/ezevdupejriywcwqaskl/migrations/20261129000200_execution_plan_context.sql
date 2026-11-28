-- Native execution-plan memory context for the ezevd ledger.
-- The hardened attachment RPC is applied in the next migration.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '5min';

create table if not exists private.execution_plan_contexts (
  plan_id uuid primary key references private.execution_plans(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_id uuid not null,
  context_hash text not null check (context_hash ~ '^[0-9a-f]{64}$'),
  context_status text not null check (context_status in ('available', 'empty', 'unavailable')),
  namespace text not null check (namespace = 'real_life'),
  context_envelope jsonb not null check (
    jsonb_typeof(context_envelope) = 'object'
    and octet_length(context_envelope::text) <= 32768
  ),
  recorded_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, request_id)
);

create index if not exists execution_plan_contexts_org_recorded_idx
  on private.execution_plan_contexts (organization_id, recorded_at desc);

alter table private.execution_plan_contexts enable row level security;
revoke all on table private.execution_plan_contexts from public, anon, authenticated;

create or replace function public.list_execution_plans(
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
    select jsonb_agg(plan_row order by (plan_row ->> 'createdAt')::timestamptz desc)
    from (
      select jsonb_strip_nulls(jsonb_build_object(
        'planId', plan.id,
        'requestId', plan.request_id,
        'tool', plan.tool,
        'risk', plan.risk,
        'args', plan.args,
        'payloadHash', plan.payload_hash,
        'status', case
          when plan.status in ('pending_approval', 'approved') and plan.expires_at <= now()
            then 'expired'
          else plan.status
        end,
        'expiresAt', plan.expires_at,
        'createdAt', plan.created_at,
        'approvedAt', plan.approved_at,
        'claimedAt', plan.claimed_at,
        'completedAt', plan.completed_at,
        'durationMs', plan.duration_ms,
        'memoryContext', context.context_envelope,
        'memoryContextHash', context.context_hash,
        'memoryContextRecorded', case when context.plan_id is null then null else true end
      )) as plan_row
      from private.execution_plans plan
      left join private.execution_plan_contexts context on context.plan_id = plan.id
      where plan.organization_id = p_organization_id
      order by plan.created_at desc
      limit least(greatest(coalesce(p_limit, 100), 1), 500)
    ) listed
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.list_execution_plans(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.list_execution_plans(uuid, integer)
  to service_role;

commit;
