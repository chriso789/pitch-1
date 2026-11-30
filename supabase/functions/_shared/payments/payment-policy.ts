export type StripeInvoiceMethod = 'card' | 'us_bank_account';

export interface CompanyPaymentChoice {
  quickbooks: boolean;
  stripe: boolean;
  stripeBank: boolean;
}

export async function loadInvoicePaymentMethods(service: any, tenantId: string): Promise<CompanyPaymentChoice> {
  const { data, error } = await service.from('tenant_invoice_payment_settings')
    .select('quickbooks_enabled, stripe_enabled, stripe_bank_enabled')
    .eq('tenant_id', tenantId).maybeSingle();
  if (error) throw new Error('Unable to verify company payment settings');
  return { quickbooks: data?.quickbooks_enabled ?? true, stripe: data?.stripe_enabled ?? true, stripeBank: data?.stripe_bank_enabled ?? false };
}

export function approvedStripeMethods(
  settings: CompanyPaymentChoice,
  account: { charges_enabled?: boolean; capabilities?: { card_payments?: string; us_bank_account_ach_payments?: string } } | null,
): StripeInvoiceMethod[] {
  if (!account?.charges_enabled) return [];
  const methods: StripeInvoiceMethod[] = [];
  if (settings.stripe && account.capabilities?.card_payments === 'active') methods.push('card');
  if (settings.stripeBank && account.capabilities?.us_bank_account_ach_payments === 'active') methods.push('us_bank_account');
  return methods;
}

export function checkoutHasSettled(session: { payment_status?: string }): boolean {
  return session.payment_status === 'paid';
}

export function safeQuickBooksPayUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
      (url.hostname === 'intuit.com' || url.hostname.endsWith('.intuit.com')) ? url.href : null;
  } catch { return null; }
}