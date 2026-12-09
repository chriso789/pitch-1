create table if not exists public.workflow_notification_rules (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  audience text not null check (audience in ('staff','homeowner')),
  event text not null check (event in ('job_updated','note_added','lead_assigned','project_assigned','invoice_uploaded','status_changed')),
  recipient text not null,
  channel text not null check (channel in ('in_app','email')),
  primary key (tenant_id,audience,event,recipient,channel),
  check ((audience='staff' and (recipient in ('assigned','owners') or recipient ~ '^[0-9a-f-]{36}$')) or
         (audience='homeowner' and recipient='homeowner' and channel='email' and event='status_changed'))
);
create table if not exists public.workflow_notification_preferences (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  event text not null check (event in ('job_updated','note_added','lead_assigned','project_assigned','invoice_uploaded','status_changed')),
  channel text not null check (channel in ('in_app','email')),
  enabled boolean not null,
  primary key (tenant_id,user_id,event,channel)
);
create table if not exists public.workflow_notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  audience text not null check (audience in ('staff','homeowner')),
  event text not null,
  channel text not null check (channel in ('in_app','email')),
  user_id uuid references auth.users(id) on delete cascade,
  contact_id uuid,
  subject_id uuid not null,
  state text not null check (state in ('pending','processing','delivered','queued','skipped','failed')),
  reason text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz
);
create index if not exists workflow_notification_pending_idx on public.workflow_notification_deliveries(created_at) where state='pending';
create index if not exists workflow_notification_history_idx on public.workflow_notification_deliveries(tenant_id,created_at desc);
alter table public.workflow_notification_rules enable row level security;
alter table public.workflow_notification_preferences enable row level security;
alter table public.workflow_notification_deliveries enable row level security;
revoke all on public.workflow_notification_rules, public.workflow_notification_preferences, public.workflow_notification_deliveries from anon, authenticated;

create or replace function public.is_workflow_notification_owner(p_tenant uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select public.caller_belongs_to_tenant(p_tenant) and exists (
    select from public.profiles p where p.id=auth.uid() and p.tenant_id=p_tenant and p.is_active and p.role='owner')
$$;

create or replace function public.get_workflow_notification_settings(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare owner_access boolean;
begin
  if auth.uid() is null or public.caller_belongs_to_tenant(p_tenant) is not true then
    raise exception 'Company access required' using errcode='42501';
  end if;
  owner_access := public.is_workflow_notification_owner(p_tenant);
  return jsonb_build_object('owner',owner_access,'preferences',coalesce((
    select jsonb_agg(to_jsonb(p)-'user_id'-'tenant_id') from public.workflow_notification_preferences p
    where p.tenant_id=p_tenant and p.user_id=auth.uid()),'[]'::jsonb),
    'staff', case when owner_access then coalesce((select jsonb_agg(jsonb_build_object('id',id,
      'name',nullif(trim(concat_ws(' ',first_name,last_name)),''))) from public.profiles
      where tenant_id=p_tenant and is_active),'[]'::jsonb) else '[]'::jsonb end,
    'rules', case when owner_access then coalesce((select jsonb_agg(to_jsonb(r)-'tenant_id')
    from public.workflow_notification_rules r where r.tenant_id=p_tenant),'[]'::jsonb) else '[]'::jsonb end,
    'deliveries', case when owner_access then coalesce((select jsonb_agg(to_jsonb(d)) from (
      select audience,event,channel,state,reason,created_at from public.workflow_notification_deliveries
      where tenant_id=p_tenant order by created_at desc limit 25
    ) d),'[]'::jsonb) else '[]'::jsonb end);
end $$;

create or replace function public.set_workflow_notification_rule(
  p_tenant uuid,p_audience text,p_event text,p_recipient text,p_channel text,p_enabled boolean
) returns void language plpgsql security definer set search_path='' as $$
begin
  if public.is_workflow_notification_owner(p_tenant) is not true then
    raise exception 'Company owner required' using errcode='42501';
  end if;
  if p_enabled and p_audience='staff' and p_recipient not in ('assigned','owners') and not exists (
    select from public.profiles p where p.id::text=p_recipient and p.tenant_id=p_tenant and p.is_active
  ) then raise exception 'Recipient must be an active member of this company' using errcode='22023'; end if;
  if p_enabled then
    insert into public.workflow_notification_rules values (p_tenant,p_audience,p_event,p_recipient,p_channel)
    on conflict do nothing;
  else
    delete from public.workflow_notification_rules where tenant_id=p_tenant
      and audience=p_audience and event=p_event and recipient=p_recipient and channel=p_channel;
  end if;
end $$;

create or replace function public.set_workflow_notification_preference(p_tenant uuid,p_event text,p_channel text,p_enabled boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or public.caller_belongs_to_tenant(p_tenant) is not true then
    raise exception 'Company access required' using errcode='42501';
  end if;
  insert into public.workflow_notification_preferences values (p_tenant,auth.uid(),p_event,p_channel,p_enabled)
  on conflict (tenant_id,user_id,event,channel) do update set enabled=excluded.enabled;
end $$;

alter table public.user_notifications drop constraint if exists user_notifications_type_check;
alter table public.user_notifications add constraint user_notifications_type_check check (type in (
  'rank_change','achievement_unlock','prize_zone','reward_ready','signature_received','envelope_completed','envelope_viewed',
  'mention','lead_hot','estimate_viewed','proposal_signed','appointment_scheduled','deal_closed','security_alert','quote_viewed',
  'invoice_viewed','invoice_action','invoice_paid','invoice_bounced','workflow_alert'));

create or replace function public.emit_workflow_notification(
  p_tenant uuid,p_event text,p_subject uuid,p_link text,p_assigned uuid[],p_homeowner uuid default null
) returns void language plpgsql security definer set search_path='' as $$
declare target record; delivery_id uuid; should_deliver boolean;
begin
  if p_tenant is null then return; end if;
  for target in
    select distinct p.id as user_id,r.channel
    from public.workflow_notification_rules r
    join public.profiles p on p.tenant_id=r.tenant_id and p.is_active
    where r.tenant_id=p_tenant and r.event=p_event and r.audience='staff'
      and ((r.recipient='owners' and p.role='owner') or (r.recipient='assigned' and p.id=any(p_assigned)) or r.recipient=p.id::text)
  loop
    should_deliver := coalesce((select enabled from public.workflow_notification_preferences
      where tenant_id=p_tenant and user_id=target.user_id and event=p_event and channel=target.channel),target.channel in ('in_app','email'));
    insert into public.workflow_notification_deliveries (tenant_id,audience,event,channel,user_id,subject_id,state,reason)
    values(p_tenant,'staff',p_event,target.channel,target.user_id,p_subject,
      case when not should_deliver then 'skipped' when target.channel='in_app' then 'delivered' else 'pending' end,
      case when not should_deliver then 'recipient_disabled' end) returning id into delivery_id;
    if should_deliver and target.channel='in_app' then
      insert into public.user_notifications (id,user_id,tenant_id,type,title,message,metadata)
      values(delivery_id,target.user_id,p_tenant,'workflow_alert',initcap(replace(p_event,'_',' ')),
        'Open Pitch to review this update.',jsonb_build_object('action_url',p_link,'event',p_event));
    end if;
  end loop;
  if p_homeowner is not null and p_event='status_changed' and exists (
    select from public.workflow_notification_rules where tenant_id=p_tenant
      and audience='homeowner' and event='status_changed' and recipient='homeowner' and channel='email'
  ) then
    insert into public.workflow_notification_deliveries (tenant_id,audience,event,channel,contact_id,subject_id,state)
    select p_tenant,'homeowner',p_event,'email',c.id,p_subject,'pending'
    from public.contacts c where c.id=p_homeowner and c.tenant_id=p_tenant and not coalesce(c.is_deleted,false);
  end if;
end $$;

create or replace function public.capture_workflow_notification()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  n jsonb := to_jsonb(new);
  o jsonb := case when tg_op='UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  tenant uuid := (n->>'tenant_id')::uuid;
  entity uuid := (n->>'id')::uuid;
  lead_id uuid := (n->>'pipeline_entry_id')::uuid;
  project_id uuid := (n->>'project_id')::uuid;
  lead public.pipeline_entries%rowtype;
  project public.projects%rowtype;
  recipient_ids uuid[];
  link text;
  contact uuid;
begin
  if not exists (select from public.workflow_notification_rules where tenant_id=tenant) then return new; end if;
  if tg_table_name='pipeline_entries' then lead_id := entity; end if;
  if tg_table_name='projects' then project_id := entity; end if;
  if lead_id is null and project_id is not null then
    select p.pipeline_entry_id into lead_id from public.projects p where p.id=project_id and p.tenant_id=tenant;
  end if;
  select * into lead from public.pipeline_entries p where p.id=lead_id and p.tenant_id=tenant;
  select * into project from public.projects p where p.id=project_id and p.tenant_id=tenant;
  if tg_table_name='production_workflows' then
    if (n->>'current_stage') is distinct from (o->>'current_stage') and project.id is not null then
      perform public.emit_workflow_notification(tenant,'status_changed',project.id,
        '/production/'||project.id,array[lead.assigned_to,lead.secondary_assigned_to,project.project_manager_id]);
    end if;
    return new;
  end if;
  link := case when tg_table_name='jobs' then '/job/'||entity
               when lead.id is not null then '/lead/'||lead.id else '/pipeline' end;
  recipient_ids := array[lead.assigned_to,lead.secondary_assigned_to,project.project_manager_id,(n->>'assigned_to')::uuid];
  if tg_table_name='internal_notes' and lead.id is not null then
    perform public.emit_workflow_notification(tenant,'note_added',entity,link,recipient_ids);
  elsif tg_table_name='documents' then
    if n->>'document_type'='invoice' and nullif(n->>'file_path','') is not null
      and (lead.id is not null or project.id is not null) then
      perform public.emit_workflow_notification(tenant,'invoice_uploaded',entity,link,recipient_ids);
    end if;
  elsif tg_table_name='project_cost_invoices' then
    if nullif(n->>'document_url','') is not null and (n->>'document_url') is distinct from (o->>'document_url')
      and (lead.id is not null or project.id is not null) then
      perform public.emit_workflow_notification(tenant,'invoice_uploaded',entity,link,recipient_ids);
    end if;
  else
    if tg_table_name='pipeline_entries' and ((n->>'assigned_to') is distinct from (o->>'assigned_to') or
       (n->>'secondary_assigned_to') is distinct from (o->>'secondary_assigned_to')) then
      perform public.emit_workflow_notification(tenant,'lead_assigned',entity,link,array[
        case when (n->>'assigned_to') is distinct from (o->>'assigned_to') then lead.assigned_to end,
        case when (n->>'secondary_assigned_to') is distinct from (o->>'secondary_assigned_to') then lead.secondary_assigned_to end]);
    elsif tg_table_name in ('projects','jobs') and coalesce(n->>'project_manager_id',n->>'assigned_to') is not null
      and coalesce(n->>'project_manager_id',n->>'assigned_to') is distinct from coalesce(o->>'project_manager_id',o->>'assigned_to') then
      perform public.emit_workflow_notification(tenant,'project_assigned',entity,link,
        array[coalesce(n->>'project_manager_id',n->>'assigned_to')::uuid]);
    end if;
    if tg_op='UPDATE' and (n->>'status') is distinct from (o->>'status') then
      if tg_table_name='projects' and n->>'status'='completed' then contact := lead.contact_id; end if;
      perform public.emit_workflow_notification(tenant,'status_changed',entity,link,recipient_ids,contact);
    end if;
    if tg_op='UPDATE' and tg_table_name in ('projects','jobs') and exists (
      select from unnest(array['name','description','start_date','estimated_completion_date','priority','roof_type']) f(key)
      where (n->f.key) is distinct from (o->f.key)
    ) then
      perform public.emit_workflow_notification(tenant,'job_updated',entity,link,recipient_ids);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists workflow_alert_lead on public.pipeline_entries;
create trigger workflow_alert_lead after insert or update on public.pipeline_entries for each row execute function public.capture_workflow_notification();
drop trigger if exists workflow_alert_project on public.projects;
create trigger workflow_alert_project after insert or update on public.projects for each row execute function public.capture_workflow_notification();
drop trigger if exists workflow_alert_job on public.jobs;
create trigger workflow_alert_job after insert or update on public.jobs for each row execute function public.capture_workflow_notification();
drop trigger if exists workflow_alert_note on public.internal_notes;
create trigger workflow_alert_note after insert on public.internal_notes for each row execute function public.capture_workflow_notification();
drop trigger if exists workflow_alert_invoice_document on public.documents;
create trigger workflow_alert_invoice_document after insert on public.documents for each row execute function public.capture_workflow_notification();
drop trigger if exists workflow_alert_invoice on public.project_cost_invoices;
create trigger workflow_alert_invoice after insert or update of document_url on public.project_cost_invoices for each row execute function public.capture_workflow_notification();
drop trigger if exists workflow_alert_production on public.production_workflows;
create trigger workflow_alert_production after update of current_stage on public.production_workflows
for each row execute function public.capture_workflow_notification();

create or replace function public.claim_workflow_notification_emails()
returns table(id uuid,email text,audience text,event text)
language plpgsql security definer set search_path='' as $$
begin
  update public.workflow_notification_deliveries
  set state='failed',reason='delivery_outcome_unknown'
  where state='processing' and claimed_at<now()-interval '10 minutes';

  return query
  with pending as (
    select d.id from public.workflow_notification_deliveries d
    where d.state='pending' and d.channel='email'
    order by d.created_at limit 20 for update skip locked
  ), eligible as (
    select d.id, d.audience, d.event,
      case when not exists (select from public.workflow_notification_rules r
        where r.tenant_id=d.tenant_id and r.audience=d.audience and r.event=d.event and r.channel='email') then null
      when d.audience='staff' and not exists (
        select from public.workflow_notification_preferences p
        where p.tenant_id=d.tenant_id and p.user_id=d.user_id and p.event=d.event and p.channel='email' and not p.enabled
      ) then nullif(trim(staff.email),'')
      when d.audience='homeowner' then nullif(trim(homeowner.email),'') end as email
    from pending q join public.workflow_notification_deliveries d on d.id=q.id
    left join public.profiles staff on staff.id=d.user_id and staff.tenant_id=d.tenant_id and staff.is_active
    left join public.contacts homeowner on homeowner.id=d.contact_id and homeowner.tenant_id=d.tenant_id
      and not coalesce(homeowner.is_deleted,false)
  ), claimed as (
    update public.workflow_notification_deliveries d
    set state=case when e.email is null then 'skipped' else 'processing' end,
        reason=case when e.email is null then 'recipient_or_rule_unavailable' end, claimed_at=now()
    from eligible e where d.id=e.id returning d.id,e.email,e.audience,e.event
  )
  select c.id,c.email,c.audience,c.event from claimed c where c.email is not null;
end $$;

revoke all on function public.is_workflow_notification_owner(uuid),
  public.emit_workflow_notification(uuid,text,uuid,text,uuid[],uuid),
  public.capture_workflow_notification(), public.claim_workflow_notification_emails()
  from public, anon, authenticated;
grant execute on function public.claim_workflow_notification_emails() to service_role;
revoke all on function public.get_workflow_notification_settings(uuid),
  public.set_workflow_notification_rule(uuid,text,text,text,text,boolean),
  public.set_workflow_notification_preference(uuid,text,text,boolean) from public, anon;
grant execute on function public.get_workflow_notification_settings(uuid),
  public.set_workflow_notification_rule(uuid,text,text,text,text,boolean),
  public.set_workflow_notification_preference(uuid,text,text,boolean) to authenticated;
