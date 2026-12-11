-- Guarded rollback for the ezevd native execution ledger bundle.
-- This intentionally refuses to remove any plan, audit, context, or rate-limit
-- data. If rows exist, snapshot and forward-recover; do not force-drop history.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '5min';

do $guard$
begin
  if to_regclass('private.execution_plans') is null
     or to_regclass('private.execution_audit_chain_state') is null
     or to_regclass('private.execution_audit_events') is null
     or to_regclass('private.execution_plan_contexts') is null
     or to_regclass('public.runtime_rate_limit_buckets') is null then
    raise exception 'rollback refused: ezevd ledger bundle is not fully installed';
  end if;

  if exists (select 1 from private.execution_plans limit 1)
     or exists (select 1 from private.execution_audit_chain_state limit 1)
     or exists (select 1 from private.execution_audit_events limit 1)
     or exists (select 1 from private.execution_plan_contexts limit 1)
     or exists (select 1 from public.runtime_rate_limit_buckets limit 1) then
    raise exception 'rollback refused: ledger or rate-limit data exists; export and forward-recover instead';
  end if;
end;
$guard$;

drop trigger if exists execution_plan_contexts_canonical_insert on private.execution_plan_contexts;
drop trigger if exists execution_plan_contexts_immutable on private.execution_plan_contexts;

drop function if exists public.attach_execution_plan_context(uuid, uuid, uuid, text, jsonb);
drop function if exists public.list_execution_plans(uuid, integer);
drop function if exists public.pandora_create_execution_plan(uuid, uuid, text, text, jsonb, text, timestamptz);
drop function if exists public.pandora_approve_execution_plan(uuid, uuid, text);
drop function if exists public.pandora_claim_execution_plan(uuid, uuid);
drop function if exists public.pandora_finish_execution_plan(uuid, uuid, text, integer, text, jsonb);
drop function if exists public.list_execution_audit(uuid, integer);
drop function if exists public.verify_execution_audit_chain(uuid);
drop function if exists public.consume_runtime_rate_limit(uuid, text, integer, integer, integer);

drop function if exists private.projectos_full_capacity_context_is_valid(jsonb);
drop function if exists private.reject_execution_plan_context_mutation();
drop function if exists private.enforce_execution_plan_context_hash_contract_insert();
drop function if exists private.projectos_context_hash_matches_contract(text, jsonb, text);
drop function if exists private.projectos_context_json_sha256(text);
drop function if exists private.projectos_legacy_node_context_json(jsonb);
drop function if exists private.projectos_canonical_context_json(jsonb);
drop function if exists private.append_execution_audit(uuid, uuid, uuid, text, text, text, text, text, jsonb);
drop function if exists private.assert_control_service_role();

drop table private.execution_plan_contexts;
drop table public.runtime_rate_limit_buckets;
drop table private.execution_audit_events;
drop table private.execution_audit_chain_state;
drop table private.execution_plans;

commit;
