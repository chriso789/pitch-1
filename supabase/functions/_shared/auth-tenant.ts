// Shared JWT + tenant verification for edge functions.
// Usage:
//   const auth = await verifyAuthAndTenant(req, requestedTenantId);
//   if (auth.error) return auth.error;
//   const supabase = auth.supabase; // service-role client, safe to use after verification
import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-pitch-tenant",
};

export type AuthResult =
  | { error: Response }
  | { error: null; userId: string; tenantId: string; isMaster: boolean; supabase: any };

export function selectVerifiedTenant(
  requestedTenantId: string | null | undefined,
  profile: { tenant_id: string | null; active_tenant_id: string | null },
  accessibleTenants: Set<string>,
  isMaster: boolean,
): string | null {
  const tenantId = requestedTenantId ?? profile.active_tenant_id ?? profile.tenant_id ?? null;
  if (!tenantId || (!isMaster && !accessibleTenants.has(tenantId))) return null;
  return tenantId;
}

export function collectAccessibleTenants(
  profile: { tenant_id: string | null },
  accessRows: Array<{ tenant_id: string | null }>,
): Set<string> {
  // active_tenant_id is a selection, not proof of membership. Only the home
  // company and active access grants authorize a company.
  return new Set<string>([
    ...(profile.tenant_id ? [profile.tenant_id] : []),
    ...accessRows.map((row) => row.tenant_id).filter((tenantId): tenantId is string => Boolean(tenantId)),
  ]);
}

function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

/**
 * Validates the caller's JWT and confirms they belong to the requested tenant.
 * Returns a service-role supabase client only after verification succeeds.
 * Master users bypass the tenant-membership check (cross-tenant audit access).
 */
export async function verifyAuthAndTenant(
  req: Request,
  requestedTenantId: string | null | undefined,
): Promise<AuthResult> {
  const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
  const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return { error: jsonError("Missing Authorization header", 401) } as AuthResult;
  }

  // Validate JWT against auth.users via the anon client + bearer token.
  const userClient = createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) {
    return { error: jsonError("Invalid or expired token", 401) } as AuthResult;
  }
  const userId = userData.user.id;

  // Service client for verified lookups
  const supabase = createClient(SUPABASE_URL, SERVICE_KEY);

  // Pull profile to determine tenant + role
  const { data: profile, error: profErr } = await supabase
    .from("profiles")
    .select("tenant_id, active_tenant_id")
    .eq("id", userId)
    .maybeSingle();
  if (profErr || !profile) {
    return { error: jsonError("Profile not found", 403) } as AuthResult;
  }

  // Check master role via user_roles table (proper RBAC)
  const { data: roleRow } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", userId)
    .eq("role", "master")
    .maybeSingle();
  const isMaster = !!roleRow;

  // Collect every tenant the user has access to
  const { data: accessRows } = await supabase
    .from("user_company_access")
    .select("tenant_id")
    .eq("user_id", userId)
    .eq("is_active", true);
  const accessibleTenants = collectAccessibleTenants(profile, accessRows ?? []);

  const tenantId = selectVerifiedTenant(requestedTenantId, profile, accessibleTenants, isMaster);
  if (!tenantId) {
    return { error: jsonError("Forbidden: not an active member of requested tenant", 403) } as AuthResult;
  }

  return { error: null, userId, tenantId, isMaster, supabase };
}

export { corsHeaders };
