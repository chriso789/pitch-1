-- Capture matched recipient selectors so queued staff email honors rule removal.
-- Older staff rows without a recipient snapshot fail closed at claim time.
alter table public.workflow_notification_deliveries
  add column if not exists recipient_selectors text[] not null default '{}';

create or replace function public.emit_workflow_notification(
  p_tenant uuid,p_event text,p_subject uuid,p_link text,p_assigned uuid[],p_homeowner uuid default null
) returns void language plpgsql security definer set search_path='' as $$
declare target record; delivery_id uuid; should_deliver boolean;
begin
  if p_tenant is null then return; end if;
  for target in
    select p.id as user_id,r.channel,array_agg(distinct r.recipient) as selectors
    from public.workflow_notification_rules r
    join public.profiles p on p.tenant_id=r.tenant_id and p.is_active
    where r.tenant_id=p_tenant and r.event=p_event and r.audience='staff'
      and ((r.recipient='owners' and p.role='owner') or (r.recipient='assigned' and p.id=any(p_assigned)) or r.recipient=p.id::text)
    group by p.id,r.channel
  loop
    should_deliver := coalesce((select enabled from public.workflow_notification_preferences
      where tenant_id=p_tenant and user_id=target.user_id and event=p_event and channel=target.channel),target.channel in ('in_app','email'));
    insert into public.workflow_notification_deliveries (tenant_id,audience,event,channel,user_id,subject_id,state,reason,recipient_selectors)
    values(p_tenant,'staff',p_event,target.channel,target.user_id,p_subject,
      case when not should_deliver then 'skipped' when target.channel='in_app' then 'delivered' else 'pending' end,
      case when not should_deliver then 'recipient_disabled' end,target.selectors) returning id into delivery_id;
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

create or replace function public.claim_workflow_notification_emails()
returns table(id uuid,email text,audience text,event text)
language plpgsql security definer set search_path='' as $$
begin
  update public.workflow_notification_deliveries
  set state='failed',reason='delivery_outcome_unknown'
  where channel='email' and state='processing' and claimed_at<now()-interval '10 minutes';

  return query
  with pending as (
    select d.id from public.workflow_notification_deliveries d
    where d.state='pending' and d.channel='email'
    order by d.created_at limit 20 for update skip locked
  ), eligible as (
    select d.id, d.audience, d.event,
      case when not exists (select from public.workflow_notification_rules r
        where r.tenant_id=d.tenant_id and r.audience=d.audience and r.event=d.event and r.channel='email'
          and (d.audience='homeowner' or (
            r.recipient=any(d.recipient_selectors)
            and (r.recipient<>'owners' or staff.role='owner')
          ))) then null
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

