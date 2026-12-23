-- Add canonical besfeng23 source validation to Operations Room and Core release providers.
-- Historical migrations remain immutable; this forward migration updates only the active validator.
create or replace function private.pandora_ops_validate_spec_v1(s jsonb)
returns void
language plpgsql
set search_path=''
as $$
declare
 r jsonb;
 k text;
 v text;
 trim_chars text := E' \t\n\r\f\013'||chr(160)||chr(5760)||chr(8192)||chr(8193)||chr(8194)||chr(8195)||chr(8196)||chr(8197)||chr(8198)||chr(8199)||chr(8200)||chr(8201)||chr(8202)||chr(8232)||chr(8233)||chr(8239)||chr(8287)||chr(12288)||chr(65279);
begin
 if jsonb_typeof(s) is distinct from 'object' or not(s ?& array['id','title','lane','priority','dependsOn','resources','requiredCapabilities','maxCostMicros','maxDurationSeconds','maxAttempts','risk','acceptance','source','verificationProfile']) then raise exception 'OPS_SPEC_INVALID'; end if;
 for k in select jsonb_object_keys(s) loop if k<>all(array['id','title','lane','priority','dependsOn','resources','requiredCapabilities','maxCostMicros','maxDurationSeconds','maxAttempts','risk','acceptance','source','verificationProfile']) then raise exception 'OPS_SPEC_UNKNOWN_FIELD'; end if; end loop;
 if not coalesce(s->>'id' ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$',false) or not coalesce(length(s->>'title') between 1 and 240,false) then raise exception 'OPS_SPEC_ID_INVALID'; end if;
 if not coalesce(s->>'lane'=any(array['web','backend','mobile','growth','reliability','release','ares']),false) or not coalesce(s->>'risk'=any(array['read','source','preview','production','destructive']),false) then raise exception 'OPS_SPEC_CLASS_INVALID'; end if;
 if jsonb_typeof(s->'title') is distinct from 'string' or (s->>'title')<>btrim(s->>'title',trim_chars) or (s->>'title') ~ '[\x01-\x1f]' then raise exception 'OPS_SPEC_TITLE_INVALID'; end if;
 for k in select unnest(array['priority','maxAttempts','maxDurationSeconds','maxCostMicros']) loop if jsonb_typeof(s->k) is distinct from 'number' then raise exception 'OPS_SPEC_BUDGET_INVALID'; end if; end loop;
 if not coalesce((s->>'priority') ~ '^[0-3]$',false) or not coalesce((s->>'maxAttempts') ~ '^[1-3]$',false) or not coalesce((s->>'maxDurationSeconds') ~ '^[0-9]{1,4}$' and (s->>'maxDurationSeconds')::integer between 1 and 3600,false) or not coalesce((s->>'maxCostMicros') ~ '^[0-9]{1,13}$' and (s->>'maxCostMicros')::bigint<=1000000000000,false) then raise exception 'OPS_SPEC_BUDGET_INVALID'; end if;
 if jsonb_typeof(s->'resources') is distinct from 'array' or jsonb_typeof(s->'dependsOn') is distinct from 'array' or jsonb_typeof(s->'requiredCapabilities') is distinct from 'array' or jsonb_typeof(s->'acceptance') is distinct from 'array' then raise exception 'OPS_SPEC_ARRAY_INVALID'; end if;
 if jsonb_array_length(s->'resources')>64 or jsonb_array_length(s->'dependsOn')>500 or jsonb_array_length(s->'requiredCapabilities')>64 or jsonb_array_length(s->'acceptance') not between 1 and 32 then raise exception 'OPS_SPEC_ARRAY_LIMIT'; end if;
 for r in select value from jsonb_array_elements(s->'resources') loop
  if jsonb_typeof(r) is distinct from 'object' or not coalesce(length(r->>'key') between 1 and 400 and r->>'key' ~ '^[A-Za-z0-9][A-Za-z0-9_.:/-]*$',false) or position('..' in r->>'key')>0 or position('//' in r->>'key')>0 or right(r->>'key',1)='/' or not coalesce(r->>'mode' in ('read','write'),false) or (select count(*) from jsonb_object_keys(r))<>2 then raise exception 'OPS_RESOURCE_INVALID'; end if;
 end loop;
 if (select count(*) from jsonb_array_elements(s->'resources'))<>(select count(distinct entry.value->>'key') from jsonb_array_elements(s->'resources') entry(value)) then raise exception 'OPS_RESOURCE_DUPLICATE'; end if;
 if s->>'risk'<>'read' and not exists(select 1 from jsonb_array_elements(s->'resources') entry(value) where entry.value->>'mode'='write') then raise exception 'OPS_WRITE_RESOURCE_REQUIRED'; end if;
 for r in select value from jsonb_array_elements(s->'dependsOn') loop if jsonb_typeof(r)<>'string' or not coalesce(r#>>'{}' ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$',false) then raise exception 'OPS_DEPENDENCY_INVALID'; end if; end loop;
 for r in select value from jsonb_array_elements(s->'requiredCapabilities') loop if jsonb_typeof(r)<>'string' or not coalesce(r#>>'{}' ~ '^[a-z][a-z0-9._-]{1,100}$',false) then raise exception 'OPS_CAPABILITY_INVALID'; end if; end loop;
 if not coalesce(s->>'verificationProfile'=any(array['static_site','web_application','mobile_application','backend_service','business_system','automation','database_change','production_release']),false) or (s->>'risk' in ('production','destructive') and s->>'verificationProfile'<>'production_release') then raise exception 'OPS_VERIFICATION_PROFILE_INVALID'; end if;
 for k in select unnest(array['dependsOn','requiredCapabilities','acceptance']) loop if (select count(*) from jsonb_array_elements(s->k))<>(select count(distinct value) from jsonb_array_elements(s->k)) then raise exception 'OPS_SPEC_ARRAY_DUPLICATE'; end if; end loop;
 for r in select value from jsonb_array_elements(s->'acceptance') loop v:=r#>>'{}'; if jsonb_typeof(r)<>'string' or not coalesce(length(v) between 1 and 500,false) or v<>btrim(v,trim_chars) or v ~ '[\x01-\x1f]' then raise exception 'OPS_ACCEPTANCE_INVALID'; end if; end loop;
 if s->'source'<>'null'::jsonb then
  if jsonb_typeof(s->'source') is distinct from 'object' then raise exception 'OPS_SOURCE_INVALID'; end if;
  if not(s->'source' ?& array['repository','baseSha']) or (select count(*) from jsonb_object_keys(s->'source'))<>2 then raise exception 'OPS_SOURCE_INVALID'; end if;
  if not coalesce(s#>>'{source,repository}'=any(array['besfeng23/pandoras-box','besfeng23/pandoras-box-memory']),false) or not coalesce(s#>>'{source,baseSha}' ~ '^[a-f0-9]{40}$',false) then raise exception 'OPS_SOURCE_INVALID'; end if;
 elsif s->>'risk'='source' then raise exception 'OPS_EXACT_SOURCE_REQUIRED'; end if;
end;
$$;

-- Rebind the remaining active Operations Room provider/reconciliation functions.
-- Historical migration files and audit rows remain immutable; only executable
-- function definitions are normalized to the canonical owner and exact spec hash.
do $$
declare
  fn record;
  definition text;
begin
  for fn in
    select p.oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.prokind in ('f','p')
      and n.nspname in ('public','private')
      and (p.proname like 'pandora_ops_%' or p.proname like 'pandora_core_%')
      and (
        pg_get_functiondef(p.oid) like '%pandora-rvw-314296438-20260820%'
        or pg_get_functiondef(p.oid) like '%318946998%'
        or pg_get_functiondef(p.oid) like '%banataosystems/Pandoras-box%'
        or pg_get_functiondef(p.oid) like '%banataosystems/pandoras-box-memory%'
        or pg_get_functiondef(p.oid) like '%team_IcdJUnzLi5wUN1GD8ALHyjF7%'
        or pg_get_functiondef(p.oid) like '%mbanatao-dc676069%'
        or pg_get_functiondef(p.oid) like '%a9cebabf19bbac53eaab1d27b4394efc8d1d943549bdbb1fc1ecda486ee7aefc%'
      )
  loop
    definition := pg_get_functiondef(fn.oid);
    definition := replace(definition, 'pandora-rvw-314296438-20260820', 'besfeng23');
    definition := replace(definition, '318946998', '136943241');
    definition := replace(definition, 'banataosystems/Pandoras-box', 'besfeng23/pandoras-box');
    definition := replace(definition, 'banataosystems/pandoras-box-memory', 'besfeng23/pandoras-box-memory');
    definition := replace(definition, 'team_IcdJUnzLi5wUN1GD8ALHyjF7', 'team_3yw1CN59ce4pj5SwyQGCAqN3');
    definition := replace(definition, 'mbanatao-dc676069', 'mbanatao');
    definition := replace(definition,
      'a9cebabf19bbac53eaab1d27b4394efc8d1d943549bdbb1fc1ecda486ee7aefc',
      '899e247e8b92018b17e5801178ebc80143e81135d7c13d20fe5fe96c99130e40');
    execute definition;
  end loop;

  if exists (
    select 1
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where p.prokind in ('f','p')
      and n.nspname in ('public','private')
      and (p.proname like 'pandora_ops_%' or p.proname like 'pandora_core_%')
      and (
        pg_get_functiondef(p.oid) like '%pandora-rvw-314296438-20260820%'
        or pg_get_functiondef(p.oid) like '%318946998%'
        or pg_get_functiondef(p.oid) like '%banataosystems/Pandoras-box%'
        or pg_get_functiondef(p.oid) like '%banataosystems/pandoras-box-memory%'
        or pg_get_functiondef(p.oid) like '%team_IcdJUnzLi5wUN1GD8ALHyjF7%'
        or pg_get_functiondef(p.oid) like '%mbanatao-dc676069%'
        or pg_get_functiondef(p.oid) like '%a9cebabf19bbac53eaab1d27b4394efc8d1d943549bdbb1fc1ecda486ee7aefc%'
      )
  ) then
    raise exception 'legacy Pandora authority remains in active Operations Room functions';
  end if;
end
$$;
