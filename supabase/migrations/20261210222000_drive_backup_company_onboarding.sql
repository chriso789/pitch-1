-- The worker publishes the platform-wide root after verifying it with Drive.
create table backup_control.drive_root (
  singleton boolean primary key default true check (singleton),
  root_id text not null check (length(root_id) > 0)
);
revoke all on backup_control.drive_root from public, anon, authenticated;
alter table backup_control.drive_root enable row level security;

create function backup_control.queue_new_company_backup() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  with destination as (
    insert into backup_control.destinations (tenant_id, root_id, enabled)
    select new.id, root_id, true from backup_control.drive_root
    on conflict (tenant_id) do nothing
    returning tenant_id
  )
  insert into backup_control.runs (tenant_id, schedule_key)
  select tenant_id, 'initial' from destination
  on conflict (tenant_id, schedule_key) do nothing;
  return new;
end $$;
revoke all on function backup_control.queue_new_company_backup() from public, anon, authenticated;

create trigger pitch_backup_company_onboarding
after insert on public.tenants
for each row execute function backup_control.queue_new_company_backup();
