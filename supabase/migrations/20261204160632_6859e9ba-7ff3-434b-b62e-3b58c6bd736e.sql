CREATE OR REPLACE FUNCTION public.caller_belongs_to_tenant(_tenant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path TO 'public'
AS $function$
  SELECT _tenant_id IS NOT NULL AND auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND (p.tenant_id = _tenant_id OR p.role = 'master')
    UNION ALL
    SELECT 1 FROM public.user_company_access uca
      WHERE uca.user_id = auth.uid() AND uca.tenant_id = _tenant_id AND uca.is_active = true
  )
$function$;
REVOKE ALL ON FUNCTION public.caller_belongs_to_tenant(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caller_belongs_to_tenant(uuid) TO authenticated, service_role;