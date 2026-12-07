INSERT INTO public.user_company_access (
  user_id,
  tenant_id,
  granted_by,
  is_active,
  access_level
)
SELECT
  p.id,
  t.id,
  p.id,
  true,
  'full'
FROM public.profiles p
CROSS JOIN public.tenants t
WHERE p.id = '248aad6c-e652-4645-97c3-675d8feb8730'
  AND t.id = '11111111-1111-4111-8111-111111111111'
  AND t.is_active = true
ON CONFLICT (user_id, tenant_id) DO UPDATE
SET is_active = true,
    access_level = 'full',
    updated_at = now();

UPDATE public.profiles
SET active_tenant_id = '11111111-1111-4111-8111-111111111111'
WHERE id = '248aad6c-e652-4645-97c3-675d8feb8730'
  AND EXISTS (
    SELECT 1
    FROM public.user_company_access uca
    WHERE uca.user_id = public.profiles.id
      AND uca.tenant_id = '11111111-1111-4111-8111-111111111111'
      AND uca.is_active = true
  );