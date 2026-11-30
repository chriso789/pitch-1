import { assertEquals, assertRejects } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { loadInvoicePaymentMethods } from '../_shared/payments/payment-policy.ts';

function settingsService(data: unknown, error: unknown = null) {
  const filters: Array<[string, string]> = [];
  const query = {
    select: (_columns: string) => query,
    eq: (column: string, value: string) => { filters.push([column, value]); return query; },
    maybeSingle: () => Promise.resolve({ data, error }),
  };
  return { filters, from: (_table: string) => query };
}

Deno.test('Company payment lookup uses the selected company only', async () => {
  const service = settingsService({ quickbooks_enabled: true, stripe_enabled: false, stripe_bank_enabled: true });
  assertEquals(await loadInvoicePaymentMethods(service, 'contractor-company'), { quickbooks: true, stripe: false, stripeBank: true });
  assertEquals(service.filters, [['tenant_id', 'contractor-company']]);
});

Deno.test('Existing contractors do not silently opt into ACH', async () => {
  assertEquals(await loadInvoicePaymentMethods(settingsService(null), 'contractor-company'), { quickbooks: true, stripe: true, stripeBank: false });
});

Deno.test('All company switches can disable payment options independently', async () => {
  assertEquals(await loadInvoicePaymentMethods(settingsService({ quickbooks_enabled: false, stripe_enabled: false, stripe_bank_enabled: false }), 'contractor-company'), { quickbooks: false, stripe: false, stripeBank: false });
});

Deno.test('Unavailable settings fail closed instead of enabling payments', async () => {
  await assertRejects(() => loadInvoicePaymentMethods(settingsService(null, { message: 'unavailable' }), 'contractor-company'), Error, 'Unable to verify company payment settings');
});