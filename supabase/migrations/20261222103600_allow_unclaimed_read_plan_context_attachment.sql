do $patch$
declare
  f text;
  old_guard text := 'if plan.status <> ''pending_approval'' or plan.expires_at <= now() then';
  new_guard text := 'if (plan.status <> ''pending_approval'' and not (plan.risk = ''read'' and plan.status = ''approved'' and plan.claimed_at is null)) or plan.expires_at <= now() then';
begin
  select pg_get_functiondef(p.oid) into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname='attach_execution_plan_context'
    and pg_get_function_identity_arguments(p.oid)='p_organization_id uuid, p_plan_id uuid, p_request_id uuid, p_context_hash text, p_context_envelope jsonb';
  if f is null or position(old_guard in f)=0 then raise exception 'Expected context attachment guard not found'; end if;
  f := replace(f, old_guard, new_guard);
  execute f;
end $patch$;
