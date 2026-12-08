alter table public.company_api_keys
  add column lead_intake_source text check (lead_intake_source in ('website','facebook','google')),
  add column lead_assignee_ids uuid[] not null default '{}',
  add column lead_last_assignee_id uuid;

create index pipeline_entries_external_delivery_idx on public.pipeline_entries
  (tenant_id, (metadata->>'external_api_key_id'), (metadata->>'external_event_id'))
  where metadata->>'external_event_id' is not null;

create function public.guard_external_lead_routing()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.lead_intake_source is not distinct from old.lead_intake_source
       and new.lead_assignee_ids is not distinct from old.lead_assignee_ids then
      return new;
    end if;
  elsif new.lead_intake_source is null and cardinality(new.lead_assignee_ids) = 0 then
    return new;
  end if;

  if not public.caller_belongs_to_tenant(new.tenant_id) or not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.tenant_id = new.tenant_id and p.role = 'owner' and p.is_active
  ) then
    raise exception 'Only an active company owner can configure external lead routing' using errcode = '42501';
  end if;

  if cardinality(new.lead_assignee_ids) > 50 or exists (
    select 1 from unnest(new.lead_assignee_ids) as a(id)
    where not exists (
      select 1 from public.profiles p where p.id = a.id
        and p.tenant_id = new.tenant_id and p.role = 'project_manager' and p.is_active
    )
  ) then
    raise exception 'Select up to 50 active sales reps from this company' using errcode = '22023';
  end if;

  if cardinality(new.lead_assignee_ids) <> (
    select count(distinct a.id) from unnest(new.lead_assignee_ids) as a(id)
  ) then
    raise exception 'Select each sales rep only once' using errcode = '22023';
  end if;
  new.lead_last_assignee_id := null;
  return new;
end;
$$;
revoke all on function public.guard_external_lead_routing() from public, anon, authenticated;
create trigger guard_external_lead_routing
before insert or update of lead_intake_source, lead_assignee_ids on public.company_api_keys
for each row execute function public.guard_external_lead_routing();

create function public.create_routed_external_lead(
  p_key_id uuid, p_contact_id uuid, p_location_id uuid, p_name text, p_notes text,
  p_source text, p_external_id text, p_metadata jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  k public.company_api_keys%rowtype;
  v_lead_id uuid;
  v_contact_id uuid;
  v_lead_number text;
  v_assignee_id uuid;
  v_saved_assignee_id uuid;
  v_source public.lead_source;
  v_source_name text;
begin
  select * into strict k from public.company_api_keys
  where id = p_key_id and is_active and revoked_at is null
    and 'lead_submission' = any(permissions)
  for update;

  if not exists (select 1 from public.contacts c where c.id = p_contact_id and c.tenant_id = k.tenant_id)
    or (p_location_id is not null and not exists (
      select 1 from public.locations l where l.id = p_location_id and l.tenant_id = k.tenant_id
    )) then
    raise exception 'Contact or location is outside the integration company' using errcode = '22023';
  end if;

  v_source_name := coalesce(k.lead_intake_source, p_source, 'website');
  v_source := case lower(v_source_name)
    when 'facebook' then 'social_media'
    when 'google' then 'advertisement'
    when 'google_ads' then 'advertisement'
    when 'website' then 'online'
    when 'website_form' then 'online'
    when 'referral' then 'referral'
    when 'canvassing' then 'canvassing'
    when 'social_media' then 'social_media'
    when 'advertisement' then 'advertisement'
    when 'online' then 'online'
    else 'other'
  end;

  if p_external_id is not null then
    select p.id, p.assigned_to, p.contact_id, p.lead_number::text
      into v_lead_id, v_assignee_id, v_contact_id, v_lead_number
    from public.pipeline_entries p
    where p.tenant_id = k.tenant_id
      and p.metadata->>'external_api_key_id' = k.id::text
      and p.metadata->>'external_event_id' = p_external_id
    limit 1;
    if found then
      return jsonb_build_object('id',v_lead_id,'assigned_to',v_assignee_id,'contact_id',v_contact_id,'lead_number',v_lead_number,'duplicate',true);
    end if;
  end if;

  if cardinality(k.lead_assignee_ids) > 0 then
    select a.id into v_assignee_id
    from unnest(k.lead_assignee_ids) with ordinality a(id,position)
    join public.profiles p on p.id = a.id and p.tenant_id = k.tenant_id
    where p.is_active and p.role = 'project_manager'
      and (
        not exists (select 1 from public.user_location_assignments u
          where u.user_id = p.id and u.tenant_id = k.tenant_id and u.is_active)
        or exists (select 1 from public.user_location_assignments u
          where u.user_id = p.id and u.tenant_id = k.tenant_id and u.is_active and u.location_id = p_location_id)
      )
    order by (a.position <= coalesce(array_position(k.lead_assignee_ids,k.lead_last_assignee_id),0)), a.position
    limit 1;
  elsif k.lead_intake_source is null then
    select p.id into v_assignee_id from public.profiles p
    where p.id = k.default_assignee_id and p.tenant_id = k.tenant_id and p.is_active;
  end if;

  insert into public.pipeline_entries
    (tenant_id,contact_id,location_id,lead_name,notes,status,source,assigned_to,metadata)
  values (k.tenant_id,p_contact_id,p_location_id,p_name,p_notes,'lead',v_source,v_assignee_id,
    coalesce(p_metadata,'{}'::jsonb) || jsonb_build_object(
      'external_api_key_id',k.id,'external_event_id',p_external_id,'intake_source',v_source_name))
  returning id,assigned_to,lead_number::text into v_lead_id,v_saved_assignee_id,v_lead_number;

  -- The existing score-based trigger can set an assignee during INSERT.
  -- Source-configured routing takes precedence for these deliveries.
  if k.lead_intake_source is not null and v_saved_assignee_id is distinct from v_assignee_id then
    update public.pipeline_entries set assigned_to = v_assignee_id
    where id = v_lead_id and tenant_id = k.tenant_id
    returning assigned_to into v_saved_assignee_id;
    if v_saved_assignee_id is distinct from v_assignee_id then
      raise exception 'Unable to apply external lead assignment';
    end if;
  end if;
  v_assignee_id := v_saved_assignee_id;

  if v_assignee_id = any(k.lead_assignee_ids) then
    update public.company_api_keys set lead_last_assignee_id = v_assignee_id where id = k.id;
  end if;
  return jsonb_build_object('id',v_lead_id,'assigned_to',v_assignee_id,'contact_id',p_contact_id,'lead_number',v_lead_number,'duplicate',false);
end;
$$;
revoke all on function public.create_routed_external_lead(uuid,uuid,uuid,text,text,text,text,jsonb)
  from public, anon, authenticated;
grant execute on function public.create_routed_external_lead(uuid,uuid,uuid,text,text,text,text,jsonb)
  to service_role;
