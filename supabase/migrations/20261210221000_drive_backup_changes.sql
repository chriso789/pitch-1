-- Keep a transactional tenant generation for changes awaiting a verified snapshot.
alter table backup_control.destinations add column change_version bigint not null default 1;
alter table backup_control.destinations add column verified_version bigint not null default 0;
alter table backup_control.runs add column captured_version bigint;

create function backup_control.record_change() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  old_row jsonb;
  new_row jsonb;
  old_tenant text;
  new_tenant text;
begin
  if tg_op <> 'INSERT' then old_row := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then new_row := to_jsonb(new); end if;
  if tg_table_schema = 'storage' then
    if old_row->>'bucket_id' in ('documents','customer-photos') then
      old_tenant := split_part(old_row->>'name','/',1);
    end if;
    if new_row->>'bucket_id' in ('documents','customer-photos') then
      new_tenant := split_part(new_row->>'name','/',1);
    end if;
  else
    old_tenant := old_row->>tg_argv[0];
    new_tenant := new_row->>tg_argv[0];
  end if;
  update backup_control.destinations
  set change_version=change_version+1
  where tenant_id in (
    case when old_tenant ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then old_tenant::uuid end,
    case when new_tenant ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then new_tenant::uuid end
  );
  return null;
end $$;
revoke all on function backup_control.record_change() from public, anon, authenticated;

do $$
declare source text;
begin
  foreach source in array array['tenants','contacts','pipeline_entries','pipeline_stages','projects','jobs','documents','project_invoices','project_payments','project_photos','enhanced_estimates','locations','appointments','tasks','production_workflows','commission_earnings','project_cost_invoices','agreement_instances','signature_envelopes','communication_history','user_company_access','audit_log'] loop
    execute format('create trigger pitch_backup_change after insert or update or delete on public.%I for each row execute function backup_control.record_change(%L)',
      source, case when source='tenants' then 'id' else 'tenant_id' end);
  end loop;
end $$;
create trigger pitch_backup_change after insert or update or delete on storage.objects
for each row execute function backup_control.record_change();
