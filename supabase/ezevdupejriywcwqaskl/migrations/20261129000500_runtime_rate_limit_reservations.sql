-- Distributed rate-limit reservations for the ezevd control plane.
-- A single Edge invocation reserves up to five request slots atomically; the
-- Vercel runtime consumes the reserved slots locally until the window resets.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '5min';

create table public.runtime_rate_limit_buckets (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  window_started_at timestamptz not null,
  request_count integer not null default 0 check (request_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (organization_id, key_hash, window_started_at)
);

comment on table public.runtime_rate_limit_buckets is
  'Privacy-preserving distributed runtime request reservations keyed by SHA-256 digest and fixed time window.';

alter table public.runtime_rate_limit_buckets enable row level security;
revoke all on table public.runtime_rate_limit_buckets from public, anon, authenticated;
grant select, insert, update, delete on table public.runtime_rate_limit_buckets to service_role;

drop function if exists public.consume_runtime_rate_limit(uuid, text, integer, integer);

create or replace function public.consume_runtime_rate_limit(
  p_organization_id uuid,
  p_key_hash text,
  p_limit integer,
  p_window_seconds integer,
  p_increment integer default 1
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  observed_at timestamptz := clock_timestamp();
  bucket_started_at timestamptz;
  current_count integer;
  reserved_count integer;
  next_count integer;
  reset_at timestamptz;
begin
  if current_user not in ('postgres', 'service_role')
     and coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise exception 'service role required' using errcode = '42501';
  end if;

  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid rate limit key hash' using errcode = '22023';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 10000 then
    raise exception 'invalid rate limit' using errcode = '22023';
  end if;
  if p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 3600 then
    raise exception 'invalid rate limit window' using errcode = '22023';
  end if;
  if p_increment is null or p_increment < 1 or p_increment > 5 or p_increment > p_limit then
    raise exception 'invalid rate limit reservation size' using errcode = '22023';
  end if;

  bucket_started_at := to_timestamp(
    floor(extract(epoch from observed_at) / p_window_seconds) * p_window_seconds
  );
  reset_at := bucket_started_at + make_interval(secs => p_window_seconds);

  insert into public.runtime_rate_limit_buckets (
    organization_id, key_hash, window_started_at, request_count, updated_at
  ) values (
    p_organization_id, p_key_hash, bucket_started_at, 0, observed_at
  )
  on conflict (organization_id, key_hash, window_started_at) do nothing;

  select request_count into current_count
  from public.runtime_rate_limit_buckets
  where organization_id = p_organization_id
    and key_hash = p_key_hash
    and window_started_at = bucket_started_at
  for update;

  reserved_count := least(p_increment, greatest(p_limit - current_count, 0));
  next_count := current_count + reserved_count;

  if reserved_count > 0 then
    update public.runtime_rate_limit_buckets
    set request_count = next_count, updated_at = observed_at
    where organization_id = p_organization_id
      and key_hash = p_key_hash
      and window_started_at = bucket_started_at;
  end if;

  delete from public.runtime_rate_limit_buckets
  where organization_id = p_organization_id
    and window_started_at < observed_at - interval '1 day';

  return jsonb_build_object(
    'allowed', reserved_count > 0,
    'limit', p_limit,
    'remaining', greatest(p_limit - next_count, 0),
    'count', next_count,
    'resetAt', reset_at,
    'windowSeconds', p_window_seconds,
    'reserved', reserved_count
  );
end;
$$;

revoke all on function public.consume_runtime_rate_limit(uuid, text, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.consume_runtime_rate_limit(uuid, text, integer, integer, integer)
  to service_role;

commit;
