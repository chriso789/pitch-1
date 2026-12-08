import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCompanySwitcher } from '@/hooks/useCompanySwitcher';
import { clearTabTenantId, getTabTenantId, setTabTenantId } from '@/lib/tabTenant';

const TRISTATE = '76ee42a0-6e96-4161-a7a6-abbdd3a6017d';
const SUMMIT = '11111111-1111-4111-8111-111111111111';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  toast: vi.fn(),
  role: 'master',
  tenantId: '76ee42a0-6e96-4161-a7a6-abbdd3a6017d',
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: mocks.rpc, from: mocks.from },
}));

vi.mock('@/contexts/UserProfileContext', () => ({
  useUserProfile: () => ({
    profile: {
      id: '248aad6c-e652-4645-97c3-675d8feb8730',
      email: 'owner@example.com',
      first_name: 'Test',
      last_name: 'Owner',
      role: mocks.role,
      tenant_id: mocks.tenantId,
      active_tenant_id: TRISTATE,
      profileLoaded: true,
    },
  }),
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('@/components/layout/GlobalLoadingHandler', () => ({
  setSwitchingFlag: vi.fn(),
  cacheUserProfile: vi.fn(),
}));

const companies = [
  {
    tenant_id: TRISTATE,
    tenant_name: 'Tristate Contracting Group',
    tenant_subdomain: 'tristate-contracting-group',
    is_primary: false,
    is_active: true,
    access_level: 'full',
    location_count: 1,
  },
  {
    tenant_id: SUMMIT,
    tenant_name: 'Summit Ridge Roofing (DEMO)',
    tenant_subdomain: 'summit-ridge-demo',
    is_primary: false,
    is_active: true,
    access_level: 'full',
    location_count: 1,
  },
];

function CompanyLabel({ testId }: { testId: string }) {
  const { activeCompany } = useCompanySwitcher();
  return <span data-testid={testId}>{activeCompany?.tenant_name || 'Loading'}</span>;
}

function SwitchButton() {
  const { switchCompany } = useCompanySwitcher();
  return <button onClick={() => void switchCompany(SUMMIT)}>Switch to Summit</button>;
}

function renderSwitchers() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <CompanyLabel testId="header-company" />
      <CompanyLabel testId="dashboard-company" />
      <SwitchButton />
    </QueryClientProvider>,
  );
}

describe('company switcher shared selection', () => {
  beforeEach(() => {
    clearTabTenantId();
    mocks.rpc.mockReset();
    mocks.from.mockReset();
    mocks.toast.mockReset();
    mocks.role = 'master';
    mocks.tenantId = TRISTATE;
    mocks.rpc.mockImplementation((name: string) => {
      if (name === 'get_user_accessible_tenants') return Promise.resolve({ data: companies, error: null });
      if (name === 'get_user_active_tenant_id') return Promise.resolve({ data: TRISTATE, error: null });
      if (name === 'can_switch_companies') return Promise.resolve({ data: true, error: null });
      return Promise.resolve({ data: { success: true }, error: null });
    });
    mocks.from.mockReturnValue({
      select: () => ({ in: () => Promise.resolve({ data: [], error: null }) }),
    });
  });

  it('updates the header and dashboard together when Summit is selected', async () => {
    renderSwitchers();

    await waitFor(() => {
      expect(screen.getByTestId('header-company')).toHaveTextContent('Tristate Contracting Group');
      expect(screen.getByTestId('dashboard-company')).toHaveTextContent('Tristate Contracting Group');
    });

    act(() => setTabTenantId(SUMMIT));

    await waitFor(() => {
      expect(screen.getByTestId('header-company')).toHaveTextContent('Summit Ridge Roofing (DEMO)');
      expect(screen.getByTestId('dashboard-company')).toHaveTextContent('Summit Ridge Roofing (DEMO)');
    });
    expect(getTabTenantId()).toBe(SUMMIT);
  });

  it('keeps a company owner in their home company despite a stale Summit tab and extra list entries', async () => {
    mocks.role = 'owner';
    mocks.tenantId = '14de934e-7964-4afd-940a-620d2ace125d';
    setTabTenantId(SUMMIT);
    mocks.rpc.mockImplementation((name: string) => {
      if (name === 'get_user_accessible_tenants') return Promise.resolve({ data: [
        { ...companies[0], tenant_id: mocks.tenantId, tenant_name: "O'Brien Contracting", is_primary: true }, companies[1],
      ], error: null });
      if (name === 'get_user_active_tenant_id') return Promise.resolve({ data: SUMMIT, error: null });
      if (name === 'can_switch_companies') return Promise.resolve({ data: false, error: null });
      return Promise.resolve({ data: { success: true }, error: null });
    });
    renderSwitchers();
    await waitFor(() => expect(screen.getByTestId('header-company')).toHaveTextContent("O'Brien Contracting"));
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Summit' }));
    expect(mocks.rpc).not.toHaveBeenCalledWith('switch_active_tenant', expect.anything());
    expect(screen.getByTestId('dashboard-company')).toHaveTextContent("O'Brien Contracting");
    await waitFor(() => expect(getTabTenantId()).toBe('14de934e-7964-4afd-940a-620d2ace125d'));
  });

  it('keeps the previous company everywhere when the server rejects a switch', async () => {
    mocks.rpc.mockImplementation((name: string) => {
      if (name === 'get_user_accessible_tenants') return Promise.resolve({ data: companies, error: null });
      if (name === 'get_user_active_tenant_id') return Promise.resolve({ data: TRISTATE, error: null });
      if (name === 'can_switch_companies') return Promise.resolve({ data: true, error: null });
      if (name === 'switch_active_tenant') {
        return Promise.resolve({ data: { success: false, error: 'Access denied to this company' }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });
    renderSwitchers();

    await waitFor(() => {
      expect(screen.getByTestId('header-company')).toHaveTextContent('Tristate Contracting Group');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Summit' }));

    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Switch Failed',
        description: 'Access denied to this company',
      }));
    });
    expect(screen.getByTestId('header-company')).toHaveTextContent('Tristate Contracting Group');
    expect(screen.getByTestId('dashboard-company')).toHaveTextContent('Tristate Contracting Group');
    expect(getTabTenantId()).toBe(TRISTATE);
  });
});
