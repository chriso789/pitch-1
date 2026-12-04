import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { collectAccessibleTenants, selectVerifiedTenant } from './auth-tenant.ts';

const HOME = '11111111-1111-1111-1111-111111111111';
const GRANTED = '22222222-2222-2222-2222-222222222222';
const REVOKED = '33333333-3333-3333-3333-333333333333';
const profile = { tenant_id: HOME, active_tenant_id: GRANTED };

Deno.test('Active home and granted companies are accepted', () => {
  const access = new Set([HOME, GRANTED]);
  assertEquals(selectVerifiedTenant(HOME, profile, access, false), HOME);
  assertEquals(selectVerifiedTenant(GRANTED, profile, access, false), GRANTED);
});

Deno.test('Revoked or foreign company selection is rejected', () => {
  const access = new Set([HOME, GRANTED]);
  assertEquals(selectVerifiedTenant(REVOKED, profile, access, false), null);
  assertEquals(selectVerifiedTenant('44444444-4444-4444-4444-444444444444', profile, access, false), null);
});

Deno.test('A stale active company is not trusted without active membership', () => {
  const access = collectAccessibleTenants(profile, [{ tenant_id: HOME }, { tenant_id: GRANTED }]);
  assertEquals(selectVerifiedTenant(null, { tenant_id: HOME, active_tenant_id: REVOKED }, access, false), null);
});

Deno.test('Master access remains available for platform administration', () => {
  assertEquals(selectVerifiedTenant(REVOKED, profile, new Set([HOME]), true), REVOKED);
});
