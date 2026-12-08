## Tenant Isolation Audit — company switch correction

### Gate 1 — Schema
- Reviewed profiles, user_company_access, user_roles, tenants, company_activity_log and session_activity_log. Membership/company activity tenant IDs are non-null; profiles uses home tenant. User roles and session activity are identity/platform tables. No new table or storage object is proposed.
### Gate 2 — RLS
- All five queried application tables have RLS enabled. Existing block_deactivated_company ALL policies are permissive and not tenant boundaries; broader RLS audit is not a PASS and is outside this correction. Existing membership grants are the demonstrated source of this support account's demo access. No policies will be widened or changed.
### Gate 3 — Storage
- No storage path, bucket or policy touched; no full storage audit performed.
### Gate 4 — Telnyx
- Not touched; no telecom isolation sign-off issued.
### Gate 5 — Integration credentials
- Not touched; no credential read or integration change proposed.
### Gate 6 — Code-level
- Read company switcher hook/menu, effective/active tenant hooks, profile bootstrap/cache/context and WrongCompanyNotice. Found stale tab selection can override ordinary profiles, and the direct notice exposes another switch entry. Read get_user_accessible_tenants, switch_active_tenant, resolve_request_tenant_id, get_user_active_tenant_id, get_user_tenant_ids and caller_belongs_to_tenant. Existing switch/list allow active membership grants, including the erroneous demo grant. Correction: remove only that grant, restrict switch/list to server-validated developer capability, constrain non-developer profile contexts to home company, and use the common hook for the notice action.
### Verdict
- FAIL for full isolation sign-off: broader existing RLS and unexecuted signed-in tests remain. Scoped correction is permitted without changing other permissions/data; no claims of full tenant audit completion.
- Master access in scope: existing list/switch master branches; replace with explicit trusted developer identity AND protected master role, preserving activity logs.
- Authenticated path: UNVERIFIED; external user-managed Supabase cannot mint a sandbox session. Ownership/auth mode is unchanged; no guest writes introduced.
