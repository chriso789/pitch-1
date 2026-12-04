REVOKE ALL ON FUNCTION public.caller_belongs_to_tenant(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.caller_belongs_to_tenant(uuid) TO authenticated, service_role;