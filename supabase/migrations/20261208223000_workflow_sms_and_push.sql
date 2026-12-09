-- Staff-only channels. Homeowner rules continue to admit only completion email.
alter table public.workflow_notification_rules drop constraint workflow_notification_rules_channel_check;
alter table public.workflow_notification_rules add constraint workflow_notification_rules_channel_check
  check (channel in ('in_app','email','sms','push'));
alter table public.workflow_notification_preferences drop constraint workflow_notification_preferences_channel_check;
alter table public.workflow_notification_preferences add constraint workflow_notification_preferences_channel_check
  check (channel in ('in_app','email','sms','push'));
alter table public.workflow_notification_deliveries drop constraint workflow_notification_deliveries_channel_check;
alter table public.workflow_notification_deliveries add constraint workflow_notification_deliveries_channel_check
  check (channel in ('in_app','email','sms','push'));

create function public.claim_workflow_staff_messages()
returns table (id uuid,tenant_id uuid,user_id uuid,channel text,phone text,tokens text[])
language sql security definer set search_path='' as $$
  with pending as (
    select d.id from public.workflow_notification_deliveries d
    where d.state='pending' and d.audience='staff' and d.channel in ('sms','push')
    order by d.created_at limit 20 for update skip locked
  ), recipients as (
    select d.id,d.tenant_id,d.user_id,d.channel,
      case when d.channel='sms' then
        case when length(n.phone_digits)=10 then '+1'||n.phone_digits
             when n.phone_digits ~ '^1[0-9]{10}$' then '+'||n.phone_digits end end as phone,
      case when d.channel='push' then array(
        select distinct m.push_token from public.mobile_devices m
        where m.user_id=d.user_id and m.platform='ios'
          and length(m.push_token) between 32 and 256 and m.push_token ~ '^[a-fA-F0-9]+$'
          and m.updated_at>now()-interval '7 days'
          and not exists(select from public.mobile_devices other
            where other.push_token=m.push_token and other.user_id<>d.user_id)
      ) end as tokens
    from pending q join public.workflow_notification_deliveries d on d.id=q.id
    join public.profiles staff on staff.id=d.user_id and staff.tenant_id=d.tenant_id and staff.is_active
    cross join lateral (select regexp_replace(coalesce(staff.phone,''),'[^0-9]','','g') as phone_digits) n
    join public.workflow_notification_preferences pref
      on pref.tenant_id=d.tenant_id and pref.user_id=d.user_id and pref.event=d.event
      and pref.channel=d.channel and pref.enabled
    where exists (select from public.workflow_notification_rules r where r.tenant_id=d.tenant_id
      and r.audience='staff' and r.event=d.event and r.channel=d.channel
      and (r.recipient in ('assigned','owners') or r.recipient=d.user_id::text))
  ), deliverable as (
    select r.* from recipients r
    where (r.channel='push' and cardinality(r.tokens)>0)
      or (r.channel='sms' and r.phone is not null and not exists (
        select from public.opt_outs o where (o.tenant_id=r.tenant_id or o.tenant_id is null)
          and o.channel in ('sms','all')
          and right(regexp_replace(coalesce(o.phone,''),'[^0-9]','','g'),10)=right(r.phone,10)
      ))
  ), claimed as (
    update public.workflow_notification_deliveries d
    set state=case when r.id is null then 'skipped' else 'processing' end,
      reason=case when r.id is null then 'no_opt_in_destination_or_rule' end, claimed_at=now()
    from pending q left join deliverable r on r.id=q.id
    where d.id=q.id returning r.id,r.tenant_id,r.user_id,r.channel,r.phone,r.tokens
  )
  select c.id,c.tenant_id,c.user_id,c.channel,c.phone,c.tokens from claimed c where c.id is not null;
$$;
revoke all on function public.claim_workflow_staff_messages() from public, anon, authenticated;
grant execute on function public.claim_workflow_staff_messages() to service_role;
