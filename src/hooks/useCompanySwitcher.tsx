import { useState, useSyncExternalStore } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { setSwitchingFlag, cacheUserProfile } from '@/components/layout/GlobalLoadingHandler';
import { useUserProfile } from '@/contexts/UserProfileContext';
import { getTabTenantId, getServerTabTenantId, setTabTenantId, seedTabTenantId, clearTabTenantId, subscribeTabTenant } from '@/lib/tabTenant';

interface AccessibleCompany {
  tenant_id: string;
  tenant_name: string;
  tenant_subdomain: string;
  is_primary: boolean;
  is_active: boolean;
  access_level: string;
  location_count: number;
  logo_url?: string | null;
}

export const useCompanySwitcher = () => {
  // Per-tab active company: each browser tab keeps its own selection so working
  // in two companies side by side doesn't cross-contaminate sessions.
  const activeCompanyId = useSyncExternalStore(subscribeTabTenant, getTabTenantId, getServerTabTenantId);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { profile } = useUserProfile();

  const { data: companiesData, isLoading: loading, refetch } = useQuery({
    // Scope to the current user so a previous session's cache (e.g. a non-master
    // user with fewer accessible tenants) can't leak into a master login.
    queryKey: ['accessible-companies', profile?.id || 'anon'],
    enabled: !!profile?.id,
    queryFn: async () => {
      // Parallel fetch: accessible tenants + active tenant ID via RPC
      const [tenantsResult, activeTenantResult, switchPermission] = await Promise.all([
        supabase.rpc('get_user_accessible_tenants'),
        // @ts-ignore - RPC function not yet in generated types
        supabase.rpc('get_user_active_tenant_id'),
        supabase.rpc('can_switch_companies'),
      ]);

      if (tenantsResult.error) throw tenantsResult.error;

      const canSwitchCompanies = !switchPermission.error && switchPermission.data === true;
      let baseCompanies = ((tenantsResult.data as AccessibleCompany[]) || [])
        .filter(company => canSwitchCompanies || company.tenant_id === profile?.tenant_id);

      // Master role fallback: if the RPC returned nothing (e.g. missing
      // user_company_access rows), fall back to every active tenant so the
      // master can still switch companies from the header dropdown.
      if (baseCompanies.length === 0 && canSwitchCompanies) {
        const { data: allTenants } = await supabase
          .from('tenants')
          .select('id, name, subdomain, is_active')
          .order('name');
        baseCompanies = (allTenants || []).map((t: any) => ({
          tenant_id: t.id,
          tenant_name: t.name,
          tenant_subdomain: t.subdomain,
          is_primary: t.id === profile.tenant_id,
          is_active: t.is_active !== false,
          access_level: 'master',
          location_count: 0,
        }));
      }

      // Fetch logo_url for each company from tenants table
      const companyIds = baseCompanies.map(c => c.tenant_id);
      const { data: tenantsData } = companyIds.length
        ? await supabase.from('tenants').select('id, logo_url').in('id', companyIds)
        : { data: [] as any[] };

      // Merge logo_url into companies
      const companies = baseCompanies.map(c => ({
        ...c,
        logo_url: tenantsData?.find((t: any) => t.id === c.tenant_id)?.logo_url || null
      }));

      // Get active tenant from RPC (faster, no RLS overhead)
      const accessible = new Set(companies.map(c => c.tenant_id));
      const isOk = (id: string | null) => !!id && accessible.has(id);
      // A tab can remember a company from a previous sign-in; drop it if this user can't access it.
      const tabId = getTabTenantId();
      if (tabId && !isOk(tabId)) clearTabTenantId();
      const rpcId = activeTenantResult.data as string | null;
      let activeTenantId: string | null = isOk(tabId) ? tabId : isOk(rpcId) ? rpcId : null;

      // Fallback: if no active tenant, use primary or first company
      if (!activeTenantId && companies.length > 0) {
        const primary = companies.find(c => c.is_primary);
        activeTenantId = primary?.tenant_id || companies[0]?.tenant_id || null;
      }

      // Pin this tab to whatever company it resolved to on first load.
      seedTabTenantId(activeTenantId);

      return { companies, activeTenantId, canSwitchCompanies };
    },
    staleTime: 5 * 60 * 1000, // Cache for 5 minutes
    gcTime: 10 * 60 * 1000, // Keep in cache for 10 minutes
  });

  // Update local state when data changes - filter out inactive companies from the switcher
  const allCompanies = companiesData?.companies || [];
  const canSwitchCompanies = companiesData?.canSwitchCompanies === true;
  const companies = allCompanies
    .filter(c => c.is_active !== false && (canSwitchCompanies || c.tenant_id === profile?.tenant_id))
    .sort((a, b) => a.tenant_name.localeCompare(b.tenant_name));
  const tabIsValid = allCompanies.some(c => c.tenant_id === activeCompanyId);
  const computedActiveCompanyId = canSwitchCompanies
    ? (tabIsValid ? activeCompanyId : null) || companiesData?.activeTenantId || null
    : profile?.tenant_id || null;

  const [isSwitching, setIsSwitching] = useState(false);

  const switchCompany = async (tenantId: string) => {
    if (!canSwitchCompanies) {
      toast({ title: 'Company switching unavailable', description: 'Only the developer account can switch companies.', variant: 'destructive' });
      return;
    }
    const targetCompany = companies.find(c => c.tenant_id === tenantId);
    if (!targetCompany) {
      toast({
        title: "Company unavailable",
        description: "Refresh the company list and try again.",
        variant: "destructive",
      });
      return;
    }

    // Cache user profile before reload - only if fully loaded with valid role
    if (profile && profile.profileLoaded && profile.role && profile.id) {
      cacheUserProfile({
        user_id: profile.id,
        first_name: profile.first_name,
        last_name: profile.last_name,
        email: profile.email,
        role: profile.role,
        title: profile.title,
        tenant_id: profile.tenant_id,
        active_tenant_id: tenantId,
      });
    }

    // Show overlay immediately, but do not change the tab until the server
    // confirms access. A failed switch must leave the prior company intact.
    setIsSwitching(true);
    setSwitchingFlag(targetCompany.tenant_name, profile ? `${profile.first_name} ${profile.last_name}` : undefined);

    try {
      // @ts-ignore - RPC function not yet in generated types
      const { data, error } = await supabase.rpc('switch_active_tenant', {
        p_tenant_id: tenantId
      });

      if (error) throw error;

      const result = data as { success: boolean; tenant_name?: string; error?: string };
      if (!result.success) throw new Error(result.error || 'Failed to switch company');

      // This shared store updates the header, dashboard and effective tenant
      // hooks together instead of leaving each component on its own company.
      setTabTenantId(tenantId);
      queryClient.clear();

      // Company switching changes the entire tenant context, so reload into
      // the dashboard after the shared selection has been updated.
      window.location.href = '/dashboard';
    } catch (error: any) {
      setIsSwitching(false);
      localStorage.removeItem('company-switching');
      toast({
        title: "Switch Failed",
        description: error.message,
        variant: "destructive",
      });
    }
  };

  const activeCompany = companies.find(c => c.tenant_id === computedActiveCompanyId);

  return {
    companies,
    canSwitchCompanies,
    activeCompany,
    activeCompanyId: computedActiveCompanyId,
    loading,
    isSwitching,
    switchCompany,
    refetch,
  };
};
