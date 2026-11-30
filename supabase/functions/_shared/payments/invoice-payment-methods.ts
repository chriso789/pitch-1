// Per-company choice of which payment options appear on customer invoices.
// Missing settings row = both options on (the behaviour before this setting existed).
import { approvedStripeMethods, loadInvoicePaymentMethods, type StripeInvoiceMethod } from './payment-policy.ts';
export { loadInvoicePaymentMethods } from './payment-policy.ts';
export interface InvoicePaymentMethods {
  quickbooks: boolean;
  stripe: boolean;
  stripeBank: boolean;
}

export async function loadApprovedStripeMethods(service: any, tenantId: string): Promise<{ connected: string | null; methods: StripeInvoiceMethod[] }> {
  const settings = await loadInvoicePaymentMethods(service, tenantId);
  const key = Deno.env.get('STRIPE_SECRET_KEY');
  if (!key || (!settings.stripe && !settings.stripeBank)) return { connected: null, methods: [] };
  const { data: account, error } = await service.from('tenant_stripe_accounts')
    .select('stripe_account_id, charges_enabled').eq('tenant_id', tenantId).maybeSingle();
  if (error || !account?.stripe_account_id || !account.charges_enabled) return { connected: null, methods: [] };
  const { default: Stripe } = await import('npm:stripe@14.21.0');
  const stripe = new Stripe(key, { apiVersion: '2023-10-16', httpClient: Stripe.createFetchHttpClient() });
  const liveAccount = await stripe.accounts.retrieve(account.stripe_account_id);
  return { connected: account.stripe_account_id, methods: approvedStripeMethods(settings, liveAccount) };
}

/**
 * Creates a one-use Stripe payment link for an invoice's balance, paid straight
 * into the company's own connected Stripe account. Returns null when Stripe is
 * not configured or the company's account cannot take charges.
 */
export async function createStripeInvoicePaymentLink(service: any, params: {
  tenantId: string;
  invoice: { id: string; invoice_number: string; pipeline_entry_id: string };
  amount: number;
  contactId?: string | null;
  source: string;
  method?: StripeInvoiceMethod;
}): Promise<string | null> {
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key || !(params.amount > 0)) return null;
  const { connected, methods } = await loadApprovedStripeMethods(service, params.tenantId);
  if (!connected || !methods.length || (params.method && !methods.includes(params.method))) return null;
  const { default: Stripe } = await import("npm:stripe@14.21.0");
  const stripe = new Stripe(key, { apiVersion: "2023-10-16", httpClient: Stripe.createFetchHttpClient() });
  const meta = {
    tenant_id: params.tenantId,
    invoice_id: params.invoice.id,
    pipeline_entry_id: params.invoice.pipeline_entry_id,
    contact_id: params.contactId ?? "",
    source: params.source,
    connected_account: connected,
  };
  const price = await stripe.prices.create({
    currency: 'usd',
    product_data: { name: `Invoice ${params.invoice.invoice_number}` },
    unit_amount: Math.round(params.amount * 100),
  });
  const link = await stripe.paymentLinks.create({
    payment_method_types: params.method ? [params.method] : methods,
    line_items: [{ price: price.id, quantity: 1 }],
    on_behalf_of: connected,
    transfer_data: { destination: connected },
    metadata: meta,
    payment_intent_data: { metadata: meta },
    after_completion: { type: 'hosted_confirmation', hosted_confirmation: {
      custom_message: 'Thank you. Your payment has been submitted. Bank payments may take several business days to clear.',
    } },
    restrictions: { completed_sessions: { limit: 1 } },
  } as any);
  await service.from("payment_links").insert({
    tenant_id: params.tenantId,
    contact_id: params.contactId ?? null,
    invoice_id: params.invoice.id,
    pipeline_entry_id: params.invoice.pipeline_entry_id,
    stripe_payment_link_id: link.id,
    stripe_payment_link_url: link.url,
    amount: params.amount,
    currency: "usd",
    description: `Invoice ${params.invoice.invoice_number}`,
    status: "active",
  });
  return link.url as string;
}
