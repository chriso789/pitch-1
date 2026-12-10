-- Disabled until the platform operator enrolls a company and starts the worker.
create schema if not exists backup_control;
revoke all on schema backup_control from public, anon, authenticated;

create table backup_control.destinations (
  tenant_id uuid primary key references public.tenants(id),
  root_id text not null,
  folder_id text unique,
  enabled boolean not null default false,
  retention_days integer not null default 30 check (retention_days between 1 and 365),
  unique (tenant_id, root_id)
);
create table backup_control.runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references backup_control.destinations(tenant_id),
  requested_at timestamptz not null default now(),
  schedule_key text not null,
  state text not null default 'pending' check (state in ('pending','running','failed','verified','expired')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  drive_file_id text unique,
  envelope_sha256 text,
  recovery_point timestamptz,
  finished_at timestamptz,
  metrics jsonb,
  error_code text,
  unique (tenant_id,schedule_key)
);
create index drive_backup_due on backup_control.runs(next_attempt_at)
  where state in ('pending','running');
-- This ledger must be available independently of the archived tenant database.
-- It is never exported. An instruction identifies an exact tenant row or object.
create table backup_control.erasures (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references backup_control.destinations(tenant_id),
  target_kind text not null check (target_kind in ('record','file')),
  namespace text not null,
  target_key text not null,
  recorded_at timestamptz not null default now(),
  unique(tenant_id,target_kind,namespace,target_key)
);
revoke all on all tables in schema backup_control from public, anon, authenticated;
alter table backup_control.destinations enable row level security;
alter table backup_control.runs enable row level security;
alter table backup_control.erasures enable row level security;

create function public.drive_backup_admin_status() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not exists (
    select from public.user_roles where user_id=auth.uid() and role='master'
  ) then raise exception 'Platform administrator required' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(to_jsonb(rows) order by rows.company)
    from (
      select t.id as tenant_id,t.name as company,d.enabled,d.folder_id,d.retention_days,
        last.requested_at as last_attempt,last.state,last.attempts,last.next_attempt_at,last.error_code,
        ok.recovery_point,ok.finished_at as verified_at,ok.metrics
      from public.tenants t left join backup_control.destinations d on d.tenant_id=t.id
      left join lateral (
        select r.requested_at,r.state,r.attempts,r.next_attempt_at,r.error_code from backup_control.runs r
        where r.tenant_id=t.id order by r.requested_at desc limit 1
      ) last on true
      left join lateral (
        select r.recovery_point,r.finished_at,r.metrics from backup_control.runs r
        where r.tenant_id=t.id and r.state='verified' order by r.finished_at desc limit 1
      ) ok on true
    ) rows),'[]'::jsonb);
end $$;

create function public.drive_backup_admin_enqueue(p_tenant uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare v_run uuid;
begin
  if auth.uid() is null or not exists (
    select from public.user_roles where user_id=auth.uid() and role='master'
  ) then raise exception 'Platform administrator required' using errcode='42501'; end if;
  perform 1 from backup_control.destinations where tenant_id=p_tenant and enabled for update;
  if not found then raise exception 'Drive backup is not enabled for this company'; end if;
  select id into v_run from backup_control.runs where tenant_id=p_tenant and state in ('pending','running')
    order by requested_at limit 1;
  if v_run is null then
    insert into backup_control.runs(tenant_id,schedule_key) values(p_tenant,'manual:'||gen_random_uuid()) returning id into v_run;
  end if;
  return v_run;
end $$;
revoke all on function public.drive_backup_admin_status(),public.drive_backup_admin_enqueue(uuid) from public,anon;
grant execute on function public.drive_backup_admin_status(),public.drive_backup_admin_enqueue(uuid) to authenticated;
