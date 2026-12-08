import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaymentsTab } from '@/components/estimates/PaymentsTab';
import { toast } from 'sonner';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

const { invoke, metadata, fixture } = vi.hoisted(() => ({
  fixture: { invoices: [] as Array<{ id: string; created_at: string; invoice_number: string; amount: number; balance: number; status: string }> },
  invoke: vi.fn(async () => ({ data: { ok: false, error: 'Test stops before saving' }, error: null })),
  metadata: { combine_estimates: true, selected_estimate_ids: ['roof', 'siding'], selected_estimate_id: 'roof' },
}));
vi.mock('@/hooks/useActiveTenantId', () => ({ useActiveTenantId: () => ({ activeTenantId: 'tenant', profile: { role: 'owner' } }) }));
vi.mock('@/hooks/useEffectiveTenantId', () => ({ useEffectiveTenantId: () => 'tenant' }));
vi.mock('@/hooks/useCompanyInfo', () => ({ useCompanyInfo: () => ({ data: {} }) }));
vi.mock('@/lib/edgeApi', () => ({ edgeApi: {} }));
vi.mock('@/lib/invoices/invoicePdfGenerator', () => ({ generateAndSaveInvoicePdf: vi.fn() }));
vi.mock('@/lib/invoices/resolveInvoicePayUrl', () => ({ resolveInvoicePayUrl: vi.fn() }));
vi.mock('@/lib/closeout/closeoutPdfGenerator', () => ({ generateCloseoutDocuments: vi.fn() }));
vi.mock('@/components/invoices/InvoiceEmailActions', () => ({ InvoiceEmailActions: () => null }));
vi.mock('@/components/invoices/InvoiceShareActions', () => ({ InvoiceShareActions: () => null }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: {
  auth: { getUser: async () => ({ data: { user: { id: 'user' } } }) },
  functions: { invoke },
  from: (table: string) => {
    const rows: Record<string, unknown> = {
      pipeline_entries: { metadata },
      enhanced_estimates: [
        { id: 'draft', estimate_number: 'EST-003', display_name: 'New draft', selling_price: 9000, line_items: {} },
        { id: 'roof', estimate_number: 'EST-001', display_name: 'Roofing', selling_price: 4000, line_items: {} },
        { id: 'siding', estimate_number: 'EST-002', display_name: 'Siding', selling_price: 2000, line_items: {} },
      ],
      project_payments: [{ id: 'payment', amount: 2500, payment_date: '2026-07-12', payment_method: 'check' }],
      project_invoices: fixture.invoices,
    };
    const result = { data: rows[table] ?? [], error: null };
    const query = {
      select: () => query, eq: () => query, not: () => query, order: () => query, limit: () => query,
      single: () => query, maybeSingle: () => query,
      then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
    };
    return query;
  },
} }));

describe('project invoice estimate selection', () => {
  beforeEach(() => { fixture.invoices = []; invoke.mockClear(); vi.mocked(toast.error).mockClear(); });
  it('shows the rejected request body and keeps the invoice draft open', async () => {
    invoke.mockResolvedValueOnce({ data: null, error: {
      message: 'Edge Function returned a non-2xx status code',
      context: new Response(JSON.stringify({ error: 'Line item amounts must be finite and quantity must be greater than zero' }), { status: 400 }),
    } } as never);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><MemoryRouter>
      <PaymentsTab pipelineEntryId="project" sellingPrice={6000} />
    </MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Create Invoice', exact: true }));
    fireEvent.click(await screen.findByRole('button', { name: 'Create Invoice — $3,500.00' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Line item amounts must be finite and quantity must be greater than zero'));
    expect(screen.getByRole('button', { name: 'Create Invoice — $3,500.00' })).toBeInTheDocument();
  });
  it('keeps source prices distinct from zero billable amounts when an existing draft covers the contract', async () => {
    fixture.invoices = [{ id: 'invoice', created_at: '2026-12-05T07:00:00Z', invoice_number: 'INV-001', amount: 6000, balance: 6000, status: 'draft' }];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><MemoryRouter>
      <PaymentsTab pipelineEntryId="project" sellingPrice={6000} />
    </MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Create Invoice', exact: true }));
    await screen.findByRole('checkbox', { name: 'Include EST-001 — Roofing on invoice' });
    expect(screen.getByRole('button', { name: 'Create Invoice — $0.00' })).toBeDisabled();
    expect(fixture.invoices[0]).toEqual({ id: 'invoice', created_at: '2026-12-05T07:00:00Z', invoice_number: 'INV-001', amount: 6000, balance: 6000, status: 'draft' });
    expect(invoke).not.toHaveBeenCalled();
  });
  it('loads budget estimates, preserves deselection across payment changes, and submits only selected estimates', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><MemoryRouter>
      <PaymentsTab pipelineEntryId="project" sellingPrice={6000} />
    </MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Create Invoice', exact: true }));
    const roof = await screen.findByRole('checkbox', { name: 'Include EST-001 — Roofing on invoice' });
    const siding = screen.getByRole('checkbox', { name: 'Include EST-002 — Siding on invoice' });
    const draft = screen.getByRole('checkbox', { name: 'Include EST-003 — New draft on invoice' });
    expect(roof).toBeChecked();
    expect(siding).toBeChecked();
    expect(draft).not.toBeChecked();
    await screen.findByRole('button', { name: 'Create Invoice — $3,500.00' });

    fireEvent.click(roof);
    await screen.findByRole('button', { name: 'Create Invoice — $1,166.67' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Apply payment of $2,500.00' }));
    await screen.findByRole('button', { name: 'Create Invoice — $2,000.00' });
    expect(roof).not.toBeChecked();
    expect(siding).toBeChecked();
    expect(metadata.selected_estimate_ids).toEqual(['roof', 'siding']);

    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice — $2,000.00' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('invoice-create', expect.objectContaining({
      body: expect.objectContaining({ line_items: [expect.objectContaining({ description: 'EST-002 — Siding', line_total: 2000 })] }),
    })));
  });
  it('submits a negative-quantity discount and retains it when previous-payment choices change', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><MemoryRouter>
      <PaymentsTab pipelineEntryId="project" sellingPrice={6000} />
    </MemoryRouter></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Create Invoice', exact: true }));
    await screen.findByRole('button', { name: 'Create Invoice — $3,500.00' });
    fireEvent.click(screen.getByRole('button', { name: /Add Line Item/ }));
    // The expanded custom row has qty and unit-cost numeric inputs in its row.
    const qty = screen.getAllByRole('spinbutton').find(input => (input as HTMLInputElement).value === '1');
    const row = qty?.parentElement;
    if (!row) throw new Error('Custom invoice row was not found');
    const text = row.querySelector('input:not([type=number])');
    const cost = row.querySelectorAll('input[type=number]')[1];
    if (!text || !cost || !qty) throw new Error('Custom invoice inputs were not found');
    fireEvent.change(text, { target: { value: 'Discount' } });
    fireEvent.change(qty, { target: { value: '-1' } });
    fireEvent.change(cost, { target: { value: '100' } });
    await screen.findByRole('button', { name: 'Create Invoice — $3,400.00' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Apply payment of $2,500.00' }));
    await screen.findByRole('button', { name: 'Create Invoice — $5,900.00' });
    fireEvent.click(screen.getByRole('button', { name: 'Create Invoice — $5,900.00' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('invoice-create', expect.objectContaining({
      body: expect.objectContaining({ line_items: expect.arrayContaining([
        expect.objectContaining({ description: 'Discount', qty: 1, line_total: -100, unit_cost: -100 }),
      ]) }),
    })));
  });
});