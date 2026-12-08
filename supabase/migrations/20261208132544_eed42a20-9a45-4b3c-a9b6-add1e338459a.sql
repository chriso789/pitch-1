CREATE OR REPLACE FUNCTION public.switch_active_tenant(p_tenant_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_has_access BOOLEAN; v_tenant_name TEXT; v_previous_tenant_id UUID;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not signed in');
  END IF;
  SELECT active_tenant_id INTO v_previous_tenant_id FROM profiles WHERE id = auth.uid();
  SELECT name INTO v_tenant_name FROM tenants WHERE id = p_tenant_id;
  IF v_tenant_name IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Company not found');
  END IF;
  -- Same access rule as get_user_accessible_tenants (the switcher list)
  SELECT EXISTS(
    SELECT 1 FROM profiles WHERE id = auth.uid() AND (tenant_id = p_tenant_id OR role = 'master')
    UNION ALL
    SELECT 1 FROM user_roles WHERE user_id = auth.uid() AND role = 'master'
    UNION ALL
    SELECT 1 FROM user_company_access WHERE user_id = auth.uid() AND tenant_id = p_tenant_id AND is_active = true
  ) INTO v_has_access;
  IF NOT v_has_access THEN
    RETURN jsonb_build_object('success', false, 'error', 'Access denied to this company');
  END IF;
  UPDATE profiles SET active_tenant_id = p_tenant_id WHERE id = auth.uid();
  INSERT INTO session_activity_log (user_id, email, event_type, success, metadata)
  SELECT auth.uid(), email, 'company_switch', true,
    jsonb_build_object('from_tenant_id', v_previous_tenant_id, 'to_tenant_id', p_tenant_id, 'tenant_name', v_tenant_name)
  FROM profiles WHERE id = auth.uid();
  INSERT INTO company_activity_log (tenant_id, user_id, action_type, action_description, metadata, severity)
  VALUES (p_tenant_id, auth.uid(), 'company_switch', 'User switched to ' || v_tenant_name,
    jsonb_build_object('previous_tenant_id', v_previous_tenant_id, 'new_tenant_id', p_tenant_id, 'tenant_name', v_tenant_name), 'info');
  RETURN jsonb_build_object('success', true, 'tenant_name', v_tenant_name);
END;
$function$;
REVOKE EXECUTE ON FUNCTION public.switch_active_tenant(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.switch_active_tenant(uuid) TO authenticated, service_role;