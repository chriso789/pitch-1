CREATE OR REPLACE FUNCTION public.resolve_request_tenant_id() RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE v_raw text; v_tenant uuid; v_home uuid;
BEGIN
IF auth.uid() IS NULL THEN RETURN NULL; END IF;
SELECT tenant_id INTO v_home FROM public.profiles WHERE id=auth.uid();
IF NOT public.can_switch_companies() THEN RETURN v_home; END IF;
BEGIN v_raw:=current_setting('request.headers',true)::json ->> 'x-pitch-tenant'; EXCEPTION WHEN OTHERS THEN RETURN NULL; END;
IF v_raw IS NULL OR v_raw !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN RETURN NULL; END IF;
v_tenant:=v_raw::uuid;
IF EXISTS(SELECT 1 FROM public.tenants WHERE id=v_tenant AND is_active IS DISTINCT FROM false) THEN RETURN v_tenant; END IF;
RETURN NULL;
END; $$;
CREATE OR REPLACE FUNCTION public.get_user_active_tenant_id() RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_active uuid;v_home uuid;v_request uuid;
BEGIN
IF auth.uid() IS NULL THEN RETURN NULL; END IF;
SELECT active_tenant_id,tenant_id INTO v_active,v_home FROM public.profiles WHERE id=auth.uid();
IF NOT public.can_switch_companies() THEN RETURN v_home; END IF;
v_request:=public.resolve_request_tenant_id();
RETURN COALESCE(v_request,v_active,v_home);
END; $$;
CREATE OR REPLACE FUNCTION public.get_user_tenant_ids() RETURNS TABLE(tid uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$ SELECT public.get_user_active_tenant_id() WHERE auth.uid() IS NOT NULL; $$;
NOTIFY pgrst,'reload schema';