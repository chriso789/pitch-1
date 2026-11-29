// Per-company choice of which payment options appear on customer invoices.
// Missing settings row = both options on (the behaviour before this setting existed).
export interface InvoicePaymentMethods {
  quickbooks: boolean;
  stripe: boolean;
}

export async function loadInvoicePaymentMethods(service: any, tenantId: string): Promise<InvoicePaymentMethods> {
  const { data } = await service
    .from("tenant_invoice_payment_settings")
    .select("quickbooks_enabled, stripe_enabled")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  return {
    quickbooks: data?.quickbooks_enabled ?? true,
    stripe: data?.stripe_enabled ?? true,
  };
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
}): Promise<string | null> {
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key || !(params.amount > 0)) return null;
  const { data: acct } = await service
    .from("tenant_stripe_accounts")
    .select("stripe_account_id, charges_enabled")
    .eq("tenant_id", params.tenantId)
    .maybeSingle();
  if (!acct?.stripe_account_id || !acct.charges_enabled) return null;
  const connected = acct.stripe_account_id as string;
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
  const link = await stripe.paymentLinks.create({
    line_items: [{
      price_data: {
        currency: "usd",
        product_data: { name: `Invoice ${params.invoice.invoice_number}` },
        unit_amount: Math.round(params.amount * 100),
      },
      quantity: 1,
    }],
    on_behalf_of: connected,
    transfer_data: { destination: connected },
    metadata: meta,
    payment_intent_data: { metadata: meta },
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
