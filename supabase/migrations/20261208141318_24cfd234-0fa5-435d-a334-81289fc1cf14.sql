CREATE OR REPLACE FUNCTION public.can_switch_companies() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT auth.uid() = '0a56229d-1722-4ea0-90ec-c42fdac6fcc9'::uuid AND EXISTS(SELECT 1 FROM public.user_roles WHERE user_id=auth.uid() AND role='master'); $$;
REVOKE ALL ON FUNCTION public.can_switch_companies() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_switch_companies() TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.get_user_accessible_tenants() RETURNS TABLE(tenant_id uuid,tenant_name text,tenant_subdomain text,access_level text,is_primary boolean,is_active boolean,location_count bigint) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
#variable_conflict use_column
DECLARE v_switch boolean; v_home uuid;
BEGIN
IF auth.uid() IS NULL THEN RETURN; END IF;
v_switch := public.can_switch_companies();
SELECT p.tenant_id INTO v_home FROM public.profiles p WHERE p.id=auth.uid();
RETURN QUERY SELECT t.id,t.name,t.subdomain,CASE WHEN v_switch THEN 'master'::text ELSE 'full'::text END,(t.id=v_home),COALESCE(t.is_active,true),(SELECT count(*) FROM public.locations l WHERE l.tenant_id=t.id AND l.is_active=true) FROM public.tenants t WHERE t.id=v_home OR v_switch ORDER BY t.name;
END; $$;
REVOKE ALL ON FUNCTION public.get_user_accessible_tenants() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_accessible_tenants() TO authenticated, service_role;
CREATE OR REPLACE FUNCTION public.switch_active_tenant(p_tenant_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_home uuid; v_previous uuid; v_name text;
BEGIN
IF auth.uid() IS NULL THEN RETURN jsonb_build_object('success',false,'error','Not signed in'); END IF;
SELECT tenant_id,active_tenant_id INTO v_home,v_previous FROM public.profiles WHERE id=auth.uid();
IF p_tenant_id IS DISTINCT FROM v_home AND NOT public.can_switch_companies() THEN RETURN jsonb_build_object('success',false,'error','Only the developer account can switch companies'); END IF;
SELECT name INTO v_name FROM public.tenants WHERE id=p_tenant_id AND is_active IS DISTINCT FROM false;
IF v_name IS NULL THEN RETURN jsonb_build_object('success',false,'error','Company not found or inactive'); END IF;
UPDATE public.profiles SET active_tenant_id=p_tenant_id WHERE id=auth.uid();
INSERT INTO public.session_activity_log(user_id,email,event_type,success,metadata) SELECT auth.uid(),email,'company_switch',true,jsonb_build_object('from_tenant_id',v_previous,'to_tenant_id',p_tenant_id,'tenant_name',v_name) FROM public.profiles WHERE id=auth.uid();
INSERT INTO public.company_activity_log(tenant_id,user_id,action_type,action_description,metadata,severity) VALUES(p_tenant_id,auth.uid(),'company_switch','User switched to '||v_name,jsonb_build_object('previous_tenant_id',v_previous,'new_tenant_id',p_tenant_id,'tenant_name',v_name),'info');
RETURN jsonb_build_object('success',true,'tenant_name',v_name);
END; $$;
REVOKE ALL ON FUNCTION public.switch_active_tenant(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.switch_active_tenant(uuid) TO authenticated, service_role;
NOTIFY pgrst,'reload schema';