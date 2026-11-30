// payment-api — routed Edge Function.
//
// Canonical invoice payment link route lives here. The frontend never posts an
// amount or tenant_id; it posts an invoice_id + provider, and this function
// resolves tenant / project / contact / balance server-side.

import { createRouter, jsonOk, jsonErr, requireAuth, requireTenant, serviceClient, serveRouter } from "../_shared/router.ts";
import {
  platformStripe,
  stripeMode,
  syncPlanCatalog,
  resolveTenantCustomer,
  ensureTenantStripeCustomer,
  PLAN_CATALOG,
  APP_URL as MEMBERSHIP_APP_URL,
} from "../_shared/membership-billing.ts";
import Stripe from "npm:stripe@14.21.0";
import {
  createSquareInvoicePaymentLink,
  getTenantSquareAccount,
  loadSquareOAuthConfig,
  squareOAuthAuthorizeBase,
  SQUARE_OAUTH_SCOPES,
  signSquareOAuthState,
  verifySquareOAuthState,
  exchangeSquareOAuthCode,
  revokeSquareOAuthToken,
  listSquareLocations,
  redactSquareAccount,
  verifySquareWebhookSignature,
  type SquareEnvironment,
} from "../_shared/square.ts";
import {
  loadCentzConnection,
  centzPost,
  centzGet,
  CENTZ_PATHS,
  centsToDecimal,
  validateInvoiceTotals,
  mapCentzPaymentStatus,
} from "../_shared/centzClient.ts";
import { getPublicAppUrl } from "../_shared/public-app-url.ts";
import { loadApprovedStripeMethods } from "../_shared/payments/invoice-payment-methods.ts";

const app = createRouter("payment-api");

app.get("/__health", (c) => jsonOk(c, { fn: "payment-api", ok: true }));

// ------------------------------------------------------------------
// PUBLIC routes (registered BEFORE requireAuth/requireTenant middleware)
//   /square/oauth/callback — browser redirect from Square; uses signed state
//   /square/webhook        — Square server-to-server; signature verified
// ------------------------------------------------------------------

const SQUARE_STATE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const APP_URL = getPublicAppUrl();

app.get("/square/oauth/callback", async (c) => {
  const url = new URL(c.req.url);
  const code = url.searchParams.get("code");
  const stateParam = url.searchParams.get("state");
  const errorParam = url.searchParams.get("error");
  const settingsUrl = `${APP_URL}/settings?tab=payments`;

  if (errorParam) {
    return Response.redirect(`${settingsUrl}&square=error&reason=${encodeURIComponent(errorParam)}`, 302);
  }
  if (!code || !stateParam) {
    return Response.redirect(`${settingsUrl}&square=error&reason=missing_code_or_state`, 302);
  }
  const state = await verifySquareOAuthState(stateParam, SQUARE_STATE_KEY);
  if (!state) {
    return Response.redirect(`${settingsUrl}&square=error&reason=invalid_state`, 302);
  }

  try {
    const cfg = loadSquareOAuthConfig(state.env);
    if (!cfg.appId || !cfg.appSecret) {
      return Response.redirect(`${settingsUrl}&square=error&reason=missing_app_credentials`, 302);
    }
    const tok = await exchangeSquareOAuthCode(cfg, code);
    const svc = serviceClient();
    await svc.from("tenant_square_accounts").upsert(
      {
        tenant_id: state.tenantId,
        environment: state.env,
        access_token: tok.access_token,
        refresh_token: tok.refresh_token ?? null,
        access_token_expires_at: tok.expires_at ?? null,
        merchant_id: tok.merchant_id,
        scopes: SQUARE_OAUTH_SCOPES,
        status: "connected",
        connected_by: state.userId,
        connected_at: new Date().toISOString(),
        disconnected_at: null,
      },
      { onConflict: "tenant_id" },
    );

    // Best-effort merchant name fetch
    try {
      const merchRes = await fetch(
        `${state.env === "production" ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com"}/v2/merchants/${tok.merchant_id}`,
        { headers: { Authorization: `Bearer ${tok.access_token}`, "Square-Version": "2024-09-19" } },
      );
      if (merchRes.ok) {
        const j = await merchRes.json();
        const name = j?.merchant?.business_name ?? null;
        if (name) {
          await svc.from("tenant_square_accounts")
            .update({ merchant_name: name })
            .eq("tenant_id", state.tenantId);
        }
      }
    } catch { /* ignore */ }

    return Response.redirect(`${settingsUrl}&square=connected`, 302);
  } catch (err) {
    console.error("[payment-api] square oauth callback failed", err);
    return Response.redirect(`${settingsUrl}&square=error&reason=exchange_failed`, 302);
  }
});

app.post("/square/webhook", async (c) => {
  const cfg = loadSquareOAuthConfig();
  const sig = c.req.header("x-square-hmacsha256-signature");
  const raw = await c.req.text();
  const notificationUrl =
    Deno.env.get("SQUARE_WEBHOOK_NOTIFICATION_URL") ??
    `${Deno.env.get("SUPABASE_URL") ?? ""}/functions/v1/payment-api/square/webhook`;

  const valid = await verifySquareWebhookSignature({
    signatureHeader: sig,
    notificationUrl,
    body: raw,
    signatureKey: cfg.webhookSignatureKey,
  });

  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(raw); } catch { /* keep empty */ }
  const eventId = String((payload as any)?.event_id ?? crypto.randomUUID());
  const eventType = String((payload as any)?.type ?? "unknown");
  const merchantId = String((payload as any)?.merchant_id ?? "") || null;

  const svc = serviceClient();

  // Idempotent record of the event regardless of validity
  await svc.from("square_webhook_events").upsert(
    {
      event_id: eventId,
      event_type: eventType,
      merchant_id: merchantId,
      signature_valid: valid,
      accepted: false,
      payload,
      received_at: new Date().toISOString(),
    },
    { onConflict: "event_id" },
  );

  if (!valid) return jsonErr(c, "invalid_signature", "Square webhook signature failed", 401);

  if (eventType === "oauth.authorization.revoked" && merchantId) {
    const { data: acct } = await svc
      .from("tenant_square_accounts")
      .select("tenant_id")
      .eq("merchant_id", merchantId)
      .maybeSingle();
    if (acct?.tenant_id) {
      await svc.from("tenant_square_accounts")
        .update({
          status: "needs_reauth",
          access_token: null,
          refresh_token: null,
          disconnected_at: new Date().toISOString(),
          last_webhook_at: new Date().toISOString(),
        })
        .eq("tenant_id", acct.tenant_id);
    }
    await svc.from("square_webhook_events")
      .update({ accepted: true, processed_at: new Date().toISOString() })
      .eq("event_id", eventId);
    return jsonOk(c, { handled: "oauth.authorization.revoked" });
  }

  // Payment-collection events ignored in Phase 2 (not yet enabled).
  await svc.from("square_webhook_events")
    .update({ accepted: true, processed_at: new Date().toISOString(), processing_error: "phase2_collection_disabled" })
    .eq("event_id", eventId);
  return jsonOk(c, { handled: false, reason: "collection_disabled" });
});

app.use("/*", requireAuth);
app.use("/*", requireTenant);

// Master-only gate for Square OAuth admin actions
async function requireMaster(c: any, next: any) {
  const userId = c.get("userId");
  const svc = serviceClient();
  const { data } = await svc.from("profiles").select("role").eq("id", userId).maybeSingle();
  const role = (data as any)?.role ?? "";
  if (role !== "master" && role !== "platform_admin") {
    return jsonErr(c, "forbidden", "Square admin actions are restricted to platform admins.", 403);
  }
  await next();
}

// ------------------------------------------------------------------
// AUTHENTICATED Square OAuth admin routes
// ------------------------------------------------------------------

app.post("/square/oauth/start", requireMaster, async (c) => {
  let body: { environment?: string } = {};
  try { body = await c.req.json(); } catch { /* optional */ }
  const env: SquareEnvironment = body.environment === "production" ? "production" : "sandbox";
  const cfg = loadSquareOAuthConfig(env);
  if (!cfg.appId) return jsonErr(c, "missing_app_credentials", "SQUARE_APP_ID not configured", 503);

  const tenantId = c.get("tenantId")!;
  const userId = c.get("userId")!;
  const state = await signSquareOAuthState(
    {
      tenantId,
      userId,
      env,
      nonce: crypto.randomUUID(),
      exp: Math.floor(Date.now() / 1000) + 600, // 10 min
    },
    SQUARE_STATE_KEY,
  );

  const authorizeUrl = new URL(squareOAuthAuthorizeBase(env));
  authorizeUrl.searchParams.set("client_id", cfg.appId);
  authorizeUrl.searchParams.set("scope", SQUARE_OAUTH_SCOPES.join(" "));
  authorizeUrl.searchParams.set("session", "false");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("redirect_uri", cfg.redirectUri);

  return jsonOk(c, { authorize_url: authorizeUrl.toString(), environment: env, redirect_uri: cfg.redirectUri });
});
app.get("/square/oauth/start", requireMaster, async (c) => {
  // Convenience GET (sandbox default) so the frontend can pass a single URL fetch.
  const cfg = loadSquareOAuthConfig("sandbox");
  if (!cfg.appId) return jsonErr(c, "missing_app_credentials", "SQUARE_APP_ID not configured", 503);
  const tenantId = c.get("tenantId")!;
  const userId = c.get("userId")!;
  const state = await signSquareOAuthState(
    { tenantId, userId, env: "sandbox", nonce: crypto.randomUUID(), exp: Math.floor(Date.now() / 1000) + 600 },
    SQUARE_STATE_KEY,
  );
  const authorizeUrl = new URL(squareOAuthAuthorizeBase("sandbox"));
  authorizeUrl.searchParams.set("client_id", cfg.appId);
  authorizeUrl.searchParams.set("scope", SQUARE_OAUTH_SCOPES.join(" "));
  authorizeUrl.searchParams.set("session", "false");
  authorizeUrl.searchParams.set("state", state);
  authorizeUrl.searchParams.set("redirect_uri", cfg.redirectUri);
  return jsonOk(c, { authorize_url: authorizeUrl.toString(), environment: "sandbox", redirect_uri: cfg.redirectUri });
});

app.get("/square/status", async (c) => {
  const tenantId = c.get("tenantId")!;
  const svc = serviceClient();
  const account = await getTenantSquareAccount(svc, tenantId);
  return jsonOk(c, redactSquareAccount(account));
});

app.post("/square/disconnect", requireMaster, async (c) => {
  const tenantId = c.get("tenantId")!;
  const svc = serviceClient();
  const account = await getTenantSquareAccount(svc, tenantId);
  if (account?.access_token && account.merchant_id) {
    try {
      const cfg = loadSquareOAuthConfig(account.environment);
      await revokeSquareOAuthToken(cfg, account.access_token, account.merchant_id);
    } catch (err) {
      console.warn("[payment-api] square revoke failed (continuing)", err);
    }
  }
  await svc.from("tenant_square_accounts")
    .update({
      status: "disconnected",
      access_token: null,
      refresh_token: null,
      selected_location_id: null,
      selected_location_name: null,
      disconnected_at: new Date().toISOString(),
    })
    .eq("tenant_id", tenantId);
  return jsonOk(c, { disconnected: true });
});

app.get("/square/locations", requireMaster, async (c) => {
  const tenantId = c.get("tenantId")!;
  const svc = serviceClient();
  const account = await getTenantSquareAccount(svc, tenantId);
  if (!account || account.status !== "connected" || !account.access_token) {
    return jsonErr(c, "not_connected", "Square is not connected for this tenant", 412);
  }
  try {
    const locations = await listSquareLocations(account);
    return jsonOk(c, { locations });
  } catch (err) {
    console.error("[payment-api] listSquareLocations failed", err);
    return jsonErr(c, "locations_failed", err instanceof Error ? err.message : String(err), 502);
  }
});

app.post("/square/location", requireMaster, async (c) => {
  let body: { location_id?: string; location_name?: string } = {};
  try { body = await c.req.json(); } catch {
    return jsonErr(c, "invalid_json", "Body must be JSON", 400);
  }
  const locationId = String(body.location_id ?? "");
  if (!locationId) return jsonErr(c, "location_id_required", "location_id required", 400);
  const tenantId = c.get("tenantId")!;
  const svc = serviceClient();
  const { error } = await svc.from("tenant_square_accounts")
    .update({
      selected_location_id: locationId,
      selected_location_name: body.location_name ?? null,
    })
    .eq("tenant_id", tenantId);
  if (error) return jsonErr(c, "update_failed", error.message, 500);
  return jsonOk(c, { selected_location_id: locationId });
});



// ------------------------------------------------------------------
// POST /create-invoice-payment-link
// Body: { invoice_id: string, provider: 'stripe' | 'zelle' | 'square' }
// Tenant comes from the JWT (requireTenant). Amount comes from the invoice
// balance, never from the client.
// ------------------------------------------------------------------
app.post("/create-invoice-payment-link", async (c) => {
  let body: { invoice_id?: string; provider?: string };
  try {
    body = await c.req.json();
  } catch {
    return jsonErr(c, "invalid_json", "Body must be JSON", 400);
  }
  const invoiceId = String(body.invoice_id ?? "");
  const provider = String(body.provider ?? "").toLowerCase();
  if (!invoiceId) return jsonErr(c, "invoice_id_required", "invoice_id is required", 400);
  if (!["stripe", "zelle", "square"].includes(provider)) {
    return jsonErr(c, "invalid_provider", "provider must be stripe | zelle | square", 400);
  }

  const tenantId = c.get("tenantId")!;
  const userId = c.get("userId") ?? null;
  const service = serviceClient();

  // Resolve invoice scoped to tenant. NEVER trust client amount.
  const { data: invoice, error: invErr } = await service
    .from("project_invoices")
    .select("id, tenant_id, pipeline_entry_id, invoice_number, amount, balance, status")
    .eq("id", invoiceId)
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (invErr) return jsonErr(c, "invoice_lookup_failed", invErr.message, 500);
  if (!invoice) return jsonErr(c, "invoice_not_found", "Invoice not found for this tenant", 404);

  const balance = Number(invoice.balance ?? 0);
  if (!(balance > 0)) {
    return jsonErr(c, "invoice_zero_balance", "Invoice has no outstanding balance", 400);
  }

  // Resolve contact from pipeline_entry (best-effort, optional).
  let contactId: string | null = null;
  let buyerEmail: string | null = null;
  if (invoice.pipeline_entry_id) {
    const { data: entry } = await service
      .from("pipeline_entries")
      .select("contact_id, contacts:contact_id ( id, email )")
      .eq("id", invoice.pipeline_entry_id)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (entry?.contact_id) {
      contactId = entry.contact_id as string;
      // @ts-ignore — supabase-js dynamic
      buyerEmail = entry?.contacts?.email ?? null;
    }
  }

  const description = `Invoice ${invoice.invoice_number ?? invoiceId.slice(0, 8)}`;
  const currency = "usd";
  const amountCents = Math.round(balance * 100);

  // ---------------- STRIPE ----------------
  if (provider === "stripe") {
    try {
      const result = await createStripeInvoicePaymentLink(service, {
        tenantId,
        invoice,
        contactId,
        buyerEmail,
        description,
        currency,
        amountCents,
      });

      const { data: linkRow, error: linkErr } = await service
        .from("payment_links")
        .insert({
          tenant_id: tenantId,
          invoice_id: invoiceId,
          pipeline_entry_id: invoice.pipeline_entry_id,
          contact_id: contactId,
          amount: balance,
          currency,
          description,
          status: "active",
          payment_type: "stripe",
          provider: "stripe",
          stripe_payment_link_id: result.providerPaymentLinkId,
          stripe_payment_link_url: result.url,
          provider_payment_link_id: result.providerPaymentLinkId,
          provider_payment_link_url: result.url,
          provider_status: "active",
          created_by: userId,
        })
        .select("id")
        .single();

      if (linkErr) console.error("[payment-api] payment_links insert error", linkErr);

      return jsonOk(c, {
        provider: "stripe",
        invoice_id: invoiceId,
        amount: balance,
        currency,
        url: result.url,
        payment_link_id: linkRow?.id ?? null,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[payment-api] stripe link failed", msg);
      return jsonErr(c, "stripe_link_failed", msg, 400);
    }
  }

  // ---------------- ZELLE ----------------
  if (provider === "zelle") {
    // Verify tenant has Zelle enabled.
    const { data: settings } = await service
      .from("tenant_settings")
      .select("zelle_enabled, zelle_email, zelle_phone")
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (!settings?.zelle_enabled || (!settings.zelle_email && !settings.zelle_phone)) {
      return jsonErr(c, "zelle_not_configured", "Zelle is not enabled for this company", 400);
    }

    const token = crypto.randomUUID().replace(/-/g, "");
    const { data: linkRow, error: linkErr } = await service
      .from("payment_links")
      .insert({
        tenant_id: tenantId,
        invoice_id: invoiceId,
        pipeline_entry_id: invoice.pipeline_entry_id,
        contact_id: contactId,
        amount: balance,
        currency,
        description,
        status: "active",
        payment_type: "zelle",
        provider: "zelle",
        shareable_token: token,
        zelle_confirmation_status: "pending",
        provider_status: "pending",
        created_by: userId,
      })
      .select("id")
      .single();

    if (linkErr) return jsonErr(c, "zelle_link_failed", linkErr.message, 500);

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const projectRef = supabaseUrl.replace(/^https?:\/\//, "").split(".")[0];
    const url = `https://${projectRef}.functions.supabase.co/zelle-payment-page?token=${token}`;

    return jsonOk(c, {
      provider: "zelle",
      invoice_id: invoiceId,
      amount: balance,
      currency,
      url,
      payment_link_id: linkRow?.id ?? null,
      shareable_token: token,
    });
  }

  // ---------------- SQUARE (disabled) ----------------
  if (provider === "square") {
    const account = await getTenantSquareAccount(service, tenantId);
    if (!account) {
      return jsonErr(
        c,
        "square_not_connected",
        "This company has not connected a Square account.",
        400,
      );
    }
    try {
      // Will throw `square_collection_disabled` in this phase.
      await createSquareInvoicePaymentLink(service, {
        tenantId,
        invoiceId,
        amountCents,
        currency,
        description,
        buyerEmail,
      });
      return jsonErr(c, "square_collection_disabled", "Square collection not yet enabled", 503);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return jsonErr(c, msg === "square_collection_disabled" ? "square_collection_disabled" : "square_link_failed", msg, 503);
    }
  }

  return jsonErr(c, "invalid_provider", "Unsupported provider", 400);
});

// ------------------ Stripe helper ------------------
async function createStripeInvoicePaymentLink(
  service: ReturnType<typeof serviceClient>,
  opts: {
    tenantId: string;
    invoice: { id: string; pipeline_entry_id: string | null; invoice_number: string | null };
    contactId: string | null;
    buyerEmail: string | null;
    description: string;
    currency: string;
    amountCents: number;
  },
): Promise<{ url: string; providerPaymentLinkId: string }> {
  const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
  if (!stripeKey) throw new Error("stripe_secret_not_configured");

  const stripe = new Stripe(stripeKey, {
    apiVersion: "2023-10-16",
    httpClient: Stripe.createFetchHttpClient(),
  });

  const { connected, methods } = await loadApprovedStripeMethods(service, opts.tenantId);
  if (!connected || !methods.length) throw new Error('No approved Stripe payment methods enabled for this company');
  const price = await stripe.prices.create({
    currency: opts.currency, unit_amount: opts.amountCents, product_data: { name: opts.description },
  });

  const link = await stripe.paymentLinks.create({
    line_items: [{ price: price.id, quantity: 1 }],
    payment_method_types: methods,
    restrictions: { completed_sessions: { limit: 1 } },
    on_behalf_of: connected,
    transfer_data: { destination: connected },
    after_completion: {
      type: "hosted_confirmation",
      hosted_confirmation: { custom_message: "Thank you for your payment!" },
    },
    payment_intent_data: { metadata: {
      tenant_id: opts.tenantId, invoice_id: opts.invoice.id,
      pipeline_entry_id: opts.invoice.pipeline_entry_id ?? '', connected_account: connected,
    } },
    metadata: {
      tenant_id: opts.tenantId,
      invoice_id: opts.invoice.id,
      pipeline_entry_id: opts.invoice.pipeline_entry_id ?? "",
      contact_id: opts.contactId ?? "",
      connected_account: connected,
    },
  });

  return { url: link.url, providerPaymentLinkId: link.id };
}

// ------------------ Legacy scaffolded routes (kept as 501 for clarity) ----
app.post("/stripe/customer-portal", async (c) => jsonErr(c, "not_migrated", "Use stripe-customer-portal until migrated.", 501));
app.post("/stripe/connect/onboard", async (c) => jsonErr(c, "not_migrated", "Use stripe-connect-tenant-onboard until migrated.", 501));
app.post("/stripe/connect/status", async (c) => jsonErr(c, "not_migrated", "Use stripe-connect-tenant-status until migrated.", 501));
app.post("/stripe/connect/tenant/onboard", async (c) => jsonErr(c, "not_migrated", "Use stripe-connect-tenant-onboard until migrated.", 501));
app.post("/stripe/connect/tenant/status", async (c) => jsonErr(c, "not_migrated", "Use stripe-connect-tenant-status until migrated.", 501));
app.post("/zelle/payment-page", async (c) => jsonErr(c, "not_migrated", "Use zelle-payment-page (public) until migrated.", 501));

// ============================================================
// CENTZ — Phase 1: invoice/addUpdate → returned payment link
// ============================================================
// Centz flow (NOT Stripe Checkout):
//   1. POST /api/v3.1/invoice/addUpdate with x-access-token header
//   2. Omit `customer` from payload → Centz returns a `link` for self-checkout
//   3. Include `customer` only when caller wants Centz to text/email instead
// Per-tenant credentials live in public.centz_connections.
// TODO Phase 2: /centz/send-invoice, /centz/get-invoice, /centz/sync-invoices,
//               /centz/upsert-site-setup (all under this same payment-api).

const centzCreateInvoiceLinkHandler = async (c: any) => {
  type LineIn = {
    description?: string;
    product?: { external_id: string; name: string; unit_price: number };
    unit_price: number;
    qty: number;
    total: number;
  };
  type Body = {
    pitch_id?: string;
    pipeline_entry_id?: string;
    contact_id?: string;
    external_id?: string;
    invoice_number: string;
    amount_cents: number;
    taxes_cents?: number;
    description?: string;
    customer?: {
      external_id?: string;
      first_name?: string;
      last_name?: string;
      email?: string;
      mobile_phone?: string;
    };
    send_customer_to_centz?: boolean;
    customer_memo?: string;
    internal_memo?: string;
    invoice_date?: string;
    due_date?: string;
    expire_at?: string;
    purchase_order_number?: string;
    lines?: LineIn[];
    attachments?: unknown[];
    options?: Record<string, unknown>;
  };

  let body: Body;
  try {
    body = await c.req.json();
  } catch {
    return jsonErr(c, "invalid_json", "Body must be JSON", 400);
  }

  if (!body.invoice_number) return jsonErr(c, "invoice_number_required", "invoice_number is required", 400);
  const amountCents = Math.round(Number(body.amount_cents));
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return jsonErr(c, "invalid_amount", "amount_cents must be a positive integer", 400);
  }
  const taxesCents = Math.max(0, Math.round(Number(body.taxes_cents ?? 0)));
  if (!body.lines?.length && !body.description) {
    return jsonErr(c, "description_or_lines_required", "Centz requires lines OR a description", 400);
  }

  const tenantId = c.get("tenantId")!;
  const userId = c.get("userId") ?? null;
  const svc = serviceClient();

  // Load per-tenant Centz connection
  let conn;
  try {
    conn = await loadCentzConnection(svc, tenantId);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, msg === "centz_not_connected" ? "centz_not_connected" : "centz_connection_failed", msg, 400);
  }

  // Stable external_id rule
  const externalId =
    body.external_id ||
    (body.pitch_id ? `pitch_${body.pitch_id}_invoice` : `pitch_manual_${crypto.randomUUID()}`);

  const amountDecimal = centsToDecimal(amountCents);
  const taxesDecimal = centsToDecimal(taxesCents);

  // Build lines (validated)
  const lines = (body.lines ?? []).map((l) => ({
    description: l.description ?? l.product?.name ?? body.description ?? "Payment",
    ...(l.product ? { product: l.product } : {}),
    unit_price: Number(l.unit_price),
    qty: Number(l.qty),
    total: Math.round(Number(l.total) * 100) / 100,
  }));

  if (lines.length) {
    const v = validateInvoiceTotals(lines, amountDecimal);
    if (!v.ok) return jsonErr(c, "invalid_totals", v.error, 400);
  }

  // Webhook URL — Centz posts to our standalone centz-webhook function
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const projectRef = supabaseUrl.replace(/^https?:\/\//, "").split(".")[0];
  const webhookUrl =
    conn.webhook_url ?? `https://${projectRef}.functions.supabase.co/centz-webhook`;

  // Build Centz payload (totals.taxes, NOT totals.tax)
  const payload: Record<string, unknown> = {
    external_id: externalId,
    invoice_number: body.invoice_number,
    description: body.description ?? undefined,
    totals: { taxes: taxesDecimal, total: amountDecimal },
    lines: lines.length ? lines : undefined,
    customer_memo: body.customer_memo,
    internal_memo: body.internal_memo,
    invoice_date: body.invoice_date,
    due_date: body.due_date,
    expire_at: body.expire_at,
    purchase_order_number: body.purchase_order_number,
    active: true,
    webhook_url: webhookUrl,
    webhook_urls: [webhookUrl],
    options: { tippingEnabled: false, ...(body.options ?? {}) },
    attachments: body.attachments ?? [],
  };

  // Only include customer when caller asked Centz to notify them.
  if (body.send_customer_to_centz && body.customer) {
    payload.customer = {
      external_id: body.customer.external_id,
      first_name: body.customer.first_name,
      last_name: body.customer.last_name,
      mobile_phone: body.customer.mobile_phone,
      email: body.customer.email,
    };
  }

  // Strip undefined keys for a clean payload
  for (const k of Object.keys(payload)) if (payload[k] === undefined) delete payload[k];

  // Some Centz tenants use /api/v3.1/site/{site_id}/invoice/addUpdate.
  // If your tenant requires the site-scoped variant, set
  // CENTZ_INVOICE_ADD_UPDATE_PATH=/api/v3.1/site/{site_id}/invoice/addUpdate
  // and the path placeholder below will be filled from the connection row.
  const pathTemplate = CENTZ_PATHS.invoiceAddUpdate;
  const pathParams = {
    site_id: conn.site_centz_id ?? conn.site_external_id ?? undefined,
    merchant_id: conn.merchant_id ?? undefined,
  };

  type CentzInvoiceResp = {
    success?: boolean;
    action?: "added" | "updated";
    id?: string;
    link?: string;
    errors?: string[];
  };

  const result = await centzPost<CentzInvoiceResp>(conn, pathTemplate, payload, pathParams);
  const respData = (result.data ?? {}) as CentzInvoiceResp;

  // Persist local invoice row (raw_request/raw_response always saved)
  const insertRow = {
    tenant_id: tenantId,
    created_by: userId,
    pitch_id: body.pitch_id ?? null,
    pipeline_entry_id: body.pipeline_entry_id ?? null,
    contact_id: body.contact_id ?? null,
    site_external_id: conn.site_external_id,
    site_centz_id: conn.site_centz_id,
    merchant_id: conn.merchant_id,
    external_id: externalId,
    invoice_number: body.invoice_number,
    centz_invoice_id: respData.id ?? null,
    customer_external_id: body.customer?.external_id ?? null,
    customer_first_name: body.customer?.first_name ?? null,
    customer_last_name: body.customer?.last_name ?? null,
    customer_email: body.customer?.email ?? null,
    customer_mobile_phone: body.customer?.mobile_phone ?? null,
    amount_cents: amountCents,
    amount_decimal: amountDecimal,
    taxes_cents: taxesCents,
    currency: "USD",
    description: body.description ?? null,
    customer_memo: body.customer_memo ?? null,
    internal_memo: body.internal_memo ?? null,
    invoice_date: body.invoice_date ?? null,
    due_date: body.due_date ?? null,
    expire_at: body.expire_at ?? null,
    purchase_order_number: body.purchase_order_number ?? null,
    status: !result.ok || respData.success === false
      ? "error"
      : respData.link
        ? "link_created"
        : respData.action === "updated" ? "updated" : "created",
    payment_link: respData.link ?? null,
    webhook_url: webhookUrl,
    lines: lines as unknown as object,
    totals: { taxes: taxesDecimal, total: amountDecimal },
    raw_request: payload,
    raw_response: respData as unknown as object,
  };

  const { data: localRow, error: upsertErr } = await svc
    .from("centz_invoices")
    .upsert(insertRow, { onConflict: "external_id" })
    .select("id, external_id, status, payment_link, centz_invoice_id")
    .single();

  if (upsertErr) console.error("[payment-api] centz_invoices upsert", upsertErr);

  if (!result.ok || respData.success === false) {
    const msg = respData.errors?.join("; ") || `Centz HTTP ${result.status}`;
    return jsonErr(c, "centz_invoice_failed", msg, 400);
  }

  if (!respData.link) {
    // Customer was probably included → Centz notifies, no link returned.
    return jsonOk(c, {
      invoice_id: localRow?.id ?? null,
      external_id: externalId,
      invoice_number: body.invoice_number,
      payment_link: null,
      centz_invoice_id: respData.id ?? null,
      status: localRow?.status ?? "created",
      raw_response: respData,
    });
  }

  return jsonOk(c, {
    invoice_id: localRow?.id ?? null,
    external_id: externalId,
    invoice_number: body.invoice_number,
    payment_link: respData.link,
    centz_invoice_id: respData.id ?? null,
    status: "link_created",
    raw_response: respData,
  });
};

// Canonical route
app.post("/centz/invoice/create-link", centzCreateInvoiceLinkHandler);
// Backwards-compatible alias (original Phase 1 path)
app.post("/centz/create-invoice-link", centzCreateInvoiceLinkHandler);

// ============================================================
// CENTZ — Phase 2A: invoice/get + invoice/send
// ============================================================
// Both routes are authenticated tenant routes. Tenant is resolved server-side
// via requireTenant; external_id is the stable id we wrote during Phase 1.

type CentzInvoiceLookup = {
  id?: string;
  external_id?: string;
  status?: string;
  payment_status?: string;
  link?: string;
  payment_link?: string;
  totals?: { total?: number; taxes?: number; paid?: number };
  customer?: { email?: string; mobile_phone?: string; first_name?: string; last_name?: string };
  errors?: string[];
  success?: boolean;
};

/** GET-style lookup. Manual fallback when webhooks are delayed/malformed. */
const centzGetInvoiceHandler = async (c: any) => {
  let body: { external_id?: string; centz_invoice_id?: string };
  try { body = await c.req.json(); } catch { return jsonErr(c, "invalid_json", "Body must be JSON", 400); }
  const externalId = body.external_id?.trim();
  const centzId = body.centz_invoice_id?.trim();
  if (!externalId && !centzId) {
    return jsonErr(c, "external_id_required", "external_id or centz_invoice_id is required", 400);
  }

  const tenantId = c.get("tenantId")!;
  const svc = serviceClient();

  // Verify the invoice belongs to this tenant before calling Centz (prevents
  // a tenant from probing another tenant's external_ids).
  const localQuery = svc
    .from("centz_invoices")
    .select("id, external_id, centz_invoice_id, status, payment_link")
    .eq("tenant_id", tenantId)
    .limit(1);
  const { data: local, error: localErr } = externalId
    ? await localQuery.eq("external_id", externalId).maybeSingle()
    : await localQuery.eq("centz_invoice_id", centzId!).maybeSingle();
  if (localErr) return jsonErr(c, "lookup_failed", localErr.message, 500);
  if (!local) return jsonErr(c, "not_found", "Invoice not found for this tenant", 404);

  let conn;
  try { conn = await loadCentzConnection(svc, tenantId); }
  catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, msg === "centz_not_connected" ? "centz_not_connected" : "centz_connection_failed", msg, 400);
  }

  const lookupId = local.external_id ?? local.centz_invoice_id!;
  const result = await centzGet<CentzInvoiceLookup>(
    conn,
    CENTZ_PATHS.invoiceGet,
    { external_id: lookupId, site_id: conn.site_centz_id ?? conn.site_external_id ?? undefined, merchant_id: conn.merchant_id ?? undefined },
  );
  const resp = (result.data ?? {}) as CentzInvoiceLookup;

  if (!result.ok || resp.success === false) {
    const msg = resp.errors?.join("; ") || `Centz HTTP ${result.status}`;
    return jsonErr(c, "centz_get_failed", msg, result.status >= 400 && result.status < 600 ? result.status : 502);
  }

  // Sync local mirror from authoritative Centz state.
  const mappedStatus = mapCentzPaymentStatus(resp.payment_status ?? resp.status) ?? local.status;
  const patch: Record<string, unknown> = {
    status: mappedStatus,
    payment_link: resp.link ?? resp.payment_link ?? local.payment_link ?? null,
    centz_invoice_id: resp.id ?? local.centz_invoice_id ?? null,
    last_synced_at: new Date().toISOString(),
    raw_response: resp as unknown as object,
  };
  const { error: updErr } = await svc
    .from("centz_invoices")
    .update(patch)
    .eq("id", local.id)
    .eq("tenant_id", tenantId);
  if (updErr) console.error("[payment-api] centz invoice sync update", updErr);

  return jsonOk(c, {
    invoice_id: local.id,
    external_id: local.external_id,
    centz_invoice_id: resp.id ?? local.centz_invoice_id ?? null,
    status: mappedStatus,
    payment_link: patch.payment_link,
    centz: resp,
  });
};

/** Ask Centz to email/SMS the invoice link to the stored customer. */
const centzSendInvoiceHandler = async (c: any) => {
  let body: { external_id?: string; channel?: "email" | "sms" | "both" };
  try { body = await c.req.json(); } catch { return jsonErr(c, "invalid_json", "Body must be JSON", 400); }
  const externalId = body.external_id?.trim();
  if (!externalId) return jsonErr(c, "external_id_required", "external_id is required", 400);
  const channel = body.channel ?? "both";

  const tenantId = c.get("tenantId")!;
  const svc = serviceClient();

  const { data: local, error: localErr } = await svc
    .from("centz_invoices")
    .select("id, external_id, centz_invoice_id, customer_email, customer_mobile_phone")
    .eq("tenant_id", tenantId)
    .eq("external_id", externalId)
    .maybeSingle();
  if (localErr) return jsonErr(c, "lookup_failed", localErr.message, 500);
  if (!local) return jsonErr(c, "not_found", "Invoice not found for this tenant", 404);
  if (!local.customer_email && !local.customer_mobile_phone) {
    return jsonErr(c, "no_customer_contact", "Invoice has no stored customer email or phone to send to", 400);
  }

  let conn;
  try { conn = await loadCentzConnection(svc, tenantId); }
  catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, msg === "centz_not_connected" ? "centz_not_connected" : "centz_connection_failed", msg, 400);
  }

  const result = await centzPost<{ success?: boolean; errors?: string[] }>(
    conn,
    CENTZ_PATHS.invoiceSend,
    {
      external_id: externalId,
      send_email: channel !== "sms",
      send_sms: channel !== "email",
    },
    { site_id: conn.site_centz_id ?? conn.site_external_id ?? undefined, merchant_id: conn.merchant_id ?? undefined },
  );
  const resp = result.data ?? {};

  if (!result.ok || resp.success === false) {
    const msg = resp.errors?.join("; ") || `Centz HTTP ${result.status}`;
    return jsonErr(c, "centz_send_failed", msg, result.status >= 400 && result.status < 600 ? result.status : 502);
  }

  await svc
    .from("centz_invoices")
    .update({ sent_at: new Date().toISOString() })
    .eq("id", local.id)
    .eq("tenant_id", tenantId);

  return jsonOk(c, { invoice_id: local.id, external_id: externalId, channel, centz: resp });
};

// Canonical Phase 2A routes
app.post("/centz/invoice/get", centzGetInvoiceHandler);
app.post("/centz/invoice/send", centzSendInvoiceHandler);
// Backwards-compatible aliases for the earlier names
app.post("/centz/get-invoice", centzGetInvoiceHandler);
app.post("/centz/send-invoice", centzSendInvoiceHandler);

// Phase 2B placeholders — wire after invoice/get is exercised against a real invoice.
app.post("/centz/site/upsert", (c) => jsonErr(c, "not_implemented", "Phase 2B — pending.", 501));
app.post("/centz/upsert-site-setup", (c) => jsonErr(c, "not_implemented", "Phase 2B — pending.", 501));
// Sync worker route — will live in payment-worker, not payment-api.
app.post("/centz/sync-invoices", (c) => jsonErr(c, "not_implemented", "Phase 2B — moves to payment-worker.", 501));

// ==================================================================
// Pitch CRM membership subscriptions (PLATFORM Stripe account only).
// Authenticated tenant routes; /membership/plans/sync is master-only.
// ==================================================================

app.post("/membership/plans/sync", requireMaster, async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const mode = stripeMode();
  if (mode === "live" && body?.allow_live !== true) {
    return jsonErr(c, "live_mode_blocked", "STRIPE_SECRET_KEY is a live key. Pass allow_live:true to sync live prices.", 400);
  }
  try {
    const plans = await syncPlanCatalog(serviceClient());
    return jsonOk(c, { mode, plans });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, "plan_sync_failed", msg, 502);
  }
});

// Master-only: push every Pitch company into the platform Stripe account as a
// Customer. Idempotent — tenants that already carry a stripe_customer_id are
// skipped, and Stripe metadata search prevents duplicates.
app.post("/membership/customers/backfill", requireMaster, async (c) => {
  const body = await c.req.json().catch(() => ({} as Record<string, unknown>));
  const excludeRaw = Array.isArray(body?.exclude_names) ? body.exclude_names as string[] : ["o'brien", "obrien"];
  const exclude = excludeRaw.map((n) => String(n).toLowerCase());
  const svc = serviceClient();

  const { data: tenants, error } = await svc
    .from("tenants")
    .select("id,name,billing_email,stripe_customer_id")
    .order("created_at", { ascending: true });
  if (error) return jsonErr(c, "tenants_read_failed", error.message, 500);

  const results: Array<Record<string, unknown>> = [];
  for (const t of tenants ?? []) {
    const name = String((t as any).name ?? "");
    const normalized = name.toLowerCase().replace(/[’']/g, "'");
    if (exclude.some((x) => normalized.includes(x))) {
      results.push({ tenant_id: t.id, name, status: "excluded" });
      continue;
    }
    if ((t as any).stripe_customer_id) {
      results.push({ tenant_id: t.id, name, status: "already_linked", customer_id: (t as any).stripe_customer_id });
      continue;
    }
    const customerId = await ensureTenantStripeCustomer(svc, t.id as string, (t as any).billing_email ?? null);
    results.push({
      tenant_id: t.id,
      name,
      status: customerId ? "created" : "failed",
      customer_id: customerId,
    });
  }

  const summary = {
    total: results.length,
    created: results.filter((r) => r.status === "created").length,
    already_linked: results.filter((r) => r.status === "already_linked").length,
    excluded: results.filter((r) => r.status === "excluded").length,
    failed: results.filter((r) => r.status === "failed").length,
  };
  return jsonOk(c, { mode: stripeMode(), summary, results });
});


app.post("/membership/plans/list", async (c) => {
  const svc = serviceClient();
  const readPlans = () => svc
    .from("subscription_plans")
    .select("slug,name,tier,description,price_monthly,price_yearly,trial_days,features,limits,stripe_price_id_monthly,stripe_price_id_yearly,sort_order")
    .eq("is_active", true)
    .order("sort_order", { ascending: true });

  let { data, error } = await readPlans();
  if (error) return jsonErr(c, "plans_read_failed", error.message, 500);

  const missingStripeMappings = !data?.length || data.some((p) => !p.stripe_price_id_monthly || !p.stripe_price_id_yearly);
  if (missingStripeMappings) {
    try {
      await syncPlanCatalog(svc);
      const retry = await readPlans();
      data = retry.data;
      error = retry.error;
      if (error) return jsonErr(c, "plans_read_failed", error.message, 500);
    } catch (e) {
      console.warn("[payment-api] membership plan auto-sync failed", e instanceof Error ? e.message : e);
    }
  }

  const plans = data?.length
    ? data
    : PLAN_CATALOG.map((p) => ({
      ...p,
      stripe_price_id_monthly: null,
      stripe_price_id_yearly: null,
    }));
  return jsonOk(c, { mode: stripeMode(), plans });
});


// Returns the tenant's app origin for Stripe redirects. Stripe must send users
// back to the environment they started in (preview, custom domain, etc.), not a
// hardcoded production URL — otherwise the redirect lands on a dead page.
function returnBase(raw: unknown): string {
  if (typeof raw === "string" && /^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      const host = u.hostname;
      const allowed =
        host === "localhost" ||
        host.endsWith("pitch-crm.ai") ||
        host.endsWith("lovable.app") ||
        host.endsWith("lovableproject.com");
      if (allowed) return u.origin;
    } catch { /* fall through */ }
  }
  return MEMBERSHIP_APP_URL;
}

// Memberships bill on the 1st of the month: anchor every new subscription to
// the first of the upcoming month and prorate the partial first period.
function firstOfNextMonthUnix(): number {
  const now = new Date();
  return Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 12, 0, 0) / 1000);
}

app.post("/membership/checkout", async (c) => {
  const tenantId = c.get("tenantId")!;
  const claims = c.get("claims") as Record<string, unknown> | undefined;
  const body = await c.req.json().catch(() => ({}));
  const slug = typeof body?.plan_slug === "string" ? body.plan_slug : "";
  const interval = body?.interval === "yearly" ? "yearly" : "monthly";
  if (!slug) return jsonErr(c, "invalid_request", "plan_slug is required", 400);
  if (slug === "crew_login") return jsonErr(c, "invalid_plan", "Crew logins are billed as an add-on to CRM or CRM + AI Measuring.", 400);

  const svc = serviceClient();
  const loadPlan = async (planSlug: string) =>
    (await svc
      .from("subscription_plans")
      .select("slug,name,tier,trial_days,stripe_price_id_monthly,stripe_price_id_yearly")
      .eq("slug", planSlug)
      .eq("is_active", true)
      .maybeSingle()).data;

  let plan = await loadPlan(slug);
  if (!plan) {
    try {
      await syncPlanCatalog(svc);
      plan = await loadPlan(slug);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return jsonErr(c, "plan_sync_failed", `Stripe catalog sync failed: ${msg}`, 502);
    }
  }
  if (!plan) return jsonErr(c, "plan_not_found", `No active plan '${slug}'.`, 404);

  let priceId = interval === "yearly" ? plan.stripe_price_id_yearly : plan.stripe_price_id_monthly;
  if (!priceId) {
    // Self-heal: the catalog has never been pushed to Stripe. Create the
    // products/prices on the platform account now so checkout can proceed
    // without a separate master-only sync step.
    try {
      await syncPlanCatalog(svc);
      plan = await loadPlan(slug);
      priceId = interval === "yearly" ? plan?.stripe_price_id_yearly : plan?.stripe_price_id_monthly;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return jsonErr(c, "plan_sync_failed", `Stripe catalog sync failed: ${msg}`, 502);
    }
  }
  if (!priceId) return jsonErr(c, "price_not_mapped", `Plan '${slug}' has no ${interval} Stripe price mapped.`, 409);


  try {
    const stripe = platformStripe();
    const { customerId } = await resolveTenantCustomer(svc, stripe, tenantId, (claims?.email as string) ?? null);
    const seats = await countTenantSeats(svc, tenantId);
    const staffQuantity = Math.max(1, seats.billable_seats);
    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [{ price: priceId, quantity: staffQuantity }];

    if (seats.crew.seats > 0) {
      let crewPlan = await loadPlan("crew_login");
      let crewPriceId = interval === "yearly" ? crewPlan?.stripe_price_id_yearly : crewPlan?.stripe_price_id_monthly;
      if (!crewPriceId) {
        await syncPlanCatalog(svc);
        crewPlan = await loadPlan("crew_login");
        crewPriceId = interval === "yearly" ? crewPlan?.stripe_price_id_yearly : crewPlan?.stripe_price_id_monthly;
      }
      if (crewPriceId) lineItems.push({ price: crewPriceId, quantity: seats.crew.seats });
    }

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer: customerId,
      line_items: lineItems,
      allow_promotion_codes: true,
      billing_address_collection: "required",
      client_reference_id: tenantId,
      subscription_data: {
        billing_cycle_anchor: firstOfNextMonthUnix(),
        proration_behavior: "create_prorations",
        metadata: { tenant_id: tenantId, company_id: tenantId, pitch_tenant_id: tenantId, pitch_plan_slug: slug, pitch_interval: interval },
      },
      metadata: { tenant_id: tenantId, company_id: tenantId, pitch_tenant_id: tenantId, pitch_plan_slug: slug, pitch_interval: interval, pitch_product: "crm_membership" },
      success_url: `${returnBase(body?.return_url)}/settings?tab=subscription&billing=payment&membership=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${returnBase(body?.return_url)}/settings?tab=subscription&membership=canceled`,
    });
    return jsonOk(c, { mode: stripeMode(), url: session.url, session_id: session.id });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, "checkout_failed", msg, 502);
  }
});

// Post-redirect confirmation: retrieve the Checkout Session, verify it belongs
// to this tenant, and mirror the resulting subscription onto the tenant row.
app.post("/membership/checkout/confirm", async (c) => {
  const tenantId = c.get("tenantId")!;
  const body = await c.req.json().catch(() => ({}));
  const sessionId = typeof body?.session_id === "string" ? body.session_id : "";
  if (!sessionId) return jsonErr(c, "invalid_request", "session_id is required", 400);

  try {
    const stripe = platformStripe();
    const svc = serviceClient();
    const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["subscription"] });
    const sessionTenant = (session.metadata?.tenant_id as string) || (session.metadata?.pitch_tenant_id as string) || session.client_reference_id || "";
    if (sessionTenant !== tenantId) return jsonErr(c, "forbidden", "Checkout session belongs to another tenant.", 403);

    const sub = typeof session.subscription === "object" ? session.subscription : null;
    const planSlug = (session.metadata?.pitch_plan_slug as string) ?? null;
    const status = sub?.status ?? (session.payment_status === "paid" ? "active" : "incomplete");

    if (sub) {
      const periodEnd = (sub as { current_period_end?: number }).current_period_end;
      await svc
        .from("tenants")
        .update({
          stripe_customer_id: typeof session.customer === "string" ? session.customer : undefined,
          stripe_subscription_id: sub.id,
          subscription_status: status,
          ...(planSlug ? { subscription_tier: planSlug } : {}),
          ...(periodEnd ? { subscription_expires_at: new Date(periodEnd * 1000).toISOString() } : {}),
        })
        .eq("id", tenantId);
    }

    return jsonOk(c, {
      mode: stripeMode(),
      session_status: session.status,
      payment_status: session.payment_status,
      subscription_id: sub?.id ?? null,
      subscription_status: status,
      plan_slug: planSlug,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, "confirm_failed", msg, 502);
  }
});

app.post("/membership/portal", async (c) => {
  const tenantId = c.get("tenantId")!;
  const claims = c.get("claims") as Record<string, unknown> | undefined;
  const body = await c.req.json().catch(() => ({}));
  try {
    const svc = serviceClient();
    const stripe = platformStripe();
    const { customerId } = await resolveTenantCustomer(svc, stripe, tenantId, (claims?.email as string) ?? null);
    const portal = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: `${returnBase(body?.return_url)}/settings?tab=subscription&billing=payment`,
    });
    return jsonOk(c, { url: portal.url });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, "portal_failed", msg, 502);
  }
});

// ------------------------------------------------------------------
// Card on file + seat (login) counting for per-user monthly billing.
// ------------------------------------------------------------------

const CREW_ROLES = new Set(["crew", "crew_member", "crew_lead", "field_crew", "installer"]);

async function countTenantSeats(svc: ReturnType<typeof serviceClient>, tenantId: string) {
  const { data, error } = await svc
    .from("profiles")
    .select("id,role,is_active,is_suspended,is_ghost_account,is_hidden,password_set_at")
    .eq("tenant_id", tenantId);
  if (error) throw new Error(error.message);
  const rows = (data ?? []).filter(
    (p) => p.is_active !== false && p.is_suspended !== true && p.is_ghost_account !== true && p.is_hidden !== true,
  );
  const isCrew = (p: { role?: string | null }) => CREW_ROLES.has(String(p.role ?? "").toLowerCase());
  const staff = rows.filter((p) => !isCrew(p));
  const crew = rows.filter(isCrew);
  const bucket = (list: typeof rows) => ({
    seats: list.length,
    activated: list.filter((p) => !!p.password_set_at).length,
    pending: list.filter((p) => !p.password_set_at).length,
  });
  return {
    billable_seats: staff.length,
    activated_logins: staff.filter((p) => !!p.password_set_at).length,
    pending_logins: staff.filter((p) => !p.password_set_at).length,
    total_profiles: (data ?? []).length,
    staff: bucket(staff),
    crew: bucket(crew),
  };
}

app.post("/membership/billing/overview", async (c) => {
  const tenantId = c.get("tenantId")!;
  const claims = c.get("claims") as Record<string, unknown> | undefined;
  const svc = serviceClient();
  try {
    const seats = await countTenantSeats(svc, tenantId);
    const stripe = platformStripe();
    const { customerId } = await resolveTenantCustomer(svc, stripe, tenantId, (claims?.email as string) ?? null);

    const customer = await stripe.customers.retrieve(customerId, {
      expand: ["invoice_settings.default_payment_method"],
    });
    const methods = await stripe.paymentMethods.list({ customer: customerId, type: "card", limit: 5 });
    const defaultPm =
      typeof customer !== "string" && !("deleted" in customer && customer.deleted)
        ? (customer.invoice_settings?.default_payment_method as Stripe.PaymentMethod | null)
        : null;
    const primary = defaultPm ?? methods.data[0] ?? null;

    const { data: tenant } = await svc
      .from("tenants")
      .select("subscription_tier,subscription_status,subscription_expires_at,stripe_subscription_id,billing_email")
      .eq("id", tenantId)
      .maybeSingle();

    let subscription: Record<string, unknown> | null = null;
    let upcoming: Record<string, unknown> | null = null;
    if (tenant?.stripe_subscription_id) {
      try {
        const sub = await stripe.subscriptions.retrieve(tenant.stripe_subscription_id as string);
        const item = sub.items.data.find((subItem) => subItem.price.metadata?.pitch_plan_slug !== "crew_login") ?? sub.items.data[0];
        subscription = {
          id: sub.id,
          status: sub.status,
          quantity: item?.quantity ?? 1,
          unit_amount: item?.price?.unit_amount ?? null,
          currency: sub.currency,
          interval: item?.price?.recurring?.interval ?? null,
          current_period_end: (sub as { current_period_end?: number }).current_period_end ?? null,
          cancel_at_period_end: sub.cancel_at_period_end,
          plan_slug: (sub.metadata?.pitch_plan_slug as string) ?? null,
        };
      } catch { /* subscription may not exist in this mode */ }
      try {
        const inv = await (stripe.invoices as unknown as {
          retrieveUpcoming: (a: Record<string, unknown>) => Promise<Stripe.Invoice>;
        }).retrieveUpcoming({ customer: customerId });
        upcoming = {
          amount_due: inv.amount_due,
          currency: inv.currency,
          period_end: inv.period_end ?? null,
          next_payment_attempt: inv.next_payment_attempt ?? null,
        };
      } catch { /* no upcoming invoice yet */ }
    }

    // Pricing comes exclusively from the canonical membership catalog
    // (public.subscription_plans, seeded by _shared/membership-billing.ts).
    const activeSlug = (subscription?.plan_slug as string) ?? (tenant?.subscription_tier as string) ?? null;
    const { data: dbPlans } = await svc
      .from("subscription_plans")
      .select("slug,name,tier,description,price_monthly,price_yearly,features,sort_order")
      .eq("is_active", true)
      .order("sort_order", { ascending: true });
    const catalogPlans = PLAN_CATALOG.map((p) => ({
      slug: p.slug,
      name: p.name,
      tier: p.tier,
      description: p.description,
      price_monthly: p.price_monthly,
      price_yearly: p.price_yearly,
      features: p.features,
      sort_order: p.sort_order,
    }));
    const plans = dbPlans?.length ? dbPlans : catalogPlans;
    // Legacy tiers (e.g. "pro") aren't in the catalog — fall back to the base
    // CRM plan so pricing always renders from the canonical catalog.
    const plan =
      plans.find((p) => p.slug === activeSlug) ??
      plans.find((p) => p.slug === "crm") ??
      plans.find((p) => p.slug !== "crew_login") ??
      null;
    const crewPlan = plans.find((p) => p.slug === "crew_login") ?? null;

    return jsonOk(c, {
      mode: stripeMode(),
      seats,
      payment_method: primary
        ? {
            brand: primary.card?.brand ?? null,
            last4: primary.card?.last4 ?? null,
            exp_month: primary.card?.exp_month ?? null,
            exp_year: primary.card?.exp_year ?? null,
            is_default: !!defaultPm && defaultPm.id === primary.id,
          }
        : null,
      card_count: methods.data.length,
      customer_exists: true,
      tenant: tenant
        ? {
            subscription_tier: tenant.subscription_tier,
            subscription_status: tenant.subscription_status,
            subscription_expires_at: tenant.subscription_expires_at,
            billing_email: tenant.billing_email,
          }
        : null,
      subscription,
      upcoming,
      plan,
      crew_plan: crewPlan,
      next_billing_anchor: firstOfNextMonthUnix(),
      plans,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, "billing_overview_failed", msg, 502);
  }
});

// Save a card without charging: Stripe Checkout in setup mode.
app.post("/membership/payment-method/setup", async (c) => {
  const tenantId = c.get("tenantId")!;
  const claims = c.get("claims") as Record<string, unknown> | undefined;
  const body = await c.req.json().catch(() => ({}));
  try {
    const svc = serviceClient();
    const stripe = platformStripe();
    const { customerId } = await resolveTenantCustomer(svc, stripe, tenantId, (claims?.email as string) ?? null);
    const session = await stripe.checkout.sessions.create({
      mode: "setup",
      customer: customerId,
      payment_method_types: ["card"],
      client_reference_id: tenantId,
      metadata: { pitch_tenant_id: tenantId, pitch_product: "crm_membership_card" },
      success_url: `${returnBase(body?.return_url)}/settings?tab=subscription&billing=payment&card=saved&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${returnBase(body?.return_url)}/settings?tab=subscription&billing=payment&card=canceled`,
    });
    return jsonOk(c, { url: session.url, session_id: session.id });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, "setup_failed", msg, 502);
  }
});

// After the setup redirect: attach the new card as the default for future charges.
app.post("/membership/payment-method/confirm", async (c) => {
  const tenantId = c.get("tenantId")!;
  const body = await c.req.json().catch(() => ({}));
  const sessionId = typeof body?.session_id === "string" ? body.session_id : "";
  if (!sessionId) return jsonErr(c, "invalid_request", "session_id is required", 400);
  try {
    const stripe = platformStripe();
    const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ["setup_intent"] });
    const sessionTenant = (session.metadata?.pitch_tenant_id as string) || session.client_reference_id || "";
    if (sessionTenant !== tenantId) return jsonErr(c, "forbidden", "Setup session belongs to another tenant.", 403);

    const si = typeof session.setup_intent === "object" ? session.setup_intent : null;
    const pmId = typeof si?.payment_method === "string" ? si.payment_method : si?.payment_method?.id;
    const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id;
    if (!pmId || !customerId) return jsonErr(c, "no_payment_method", "No card was saved.", 409);

    await stripe.customers.update(customerId, { invoice_settings: { default_payment_method: pmId } });
    const svc = serviceClient();
    const { data: tenant } = await svc
      .from("tenants")
      .select("stripe_subscription_id")
      .eq("id", tenantId)
      .maybeSingle();
    if (tenant?.stripe_subscription_id) {
      await stripe.subscriptions.update(tenant.stripe_subscription_id as string, {
        default_payment_method: pmId,
      });
    }
    const pm = await stripe.paymentMethods.retrieve(pmId);
    return jsonOk(c, {
      payment_method: { id: pm.id, brand: pm.card?.brand ?? null, last4: pm.card?.last4 ?? null },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, "confirm_card_failed", msg, 502);
  }
});

// Align the Stripe subscription quantity with the tenant's active seat count.
app.post("/membership/seats/sync", async (c) => {
  const tenantId = c.get("tenantId")!;
  try {
    const svc = serviceClient();
    const stripe = platformStripe();
    const seats = await countTenantSeats(svc, tenantId);
    const { data: tenant } = await svc
      .from("tenants")
      .select("stripe_subscription_id")
      .eq("id", tenantId)
      .maybeSingle();
    if (!tenant?.stripe_subscription_id) {
      return jsonErr(c, "no_subscription", "No active membership subscription to update.", 409);
    }
    const sub = await stripe.subscriptions.retrieve(tenant.stripe_subscription_id as string);
    const staffItem = sub.items.data.find((item) => item.price.metadata?.pitch_plan_slug !== "crew_login") ?? sub.items.data[0];
    const crewItem = sub.items.data.find((item) => item.price.metadata?.pitch_plan_slug === "crew_login") ?? null;
    if (!staffItem) return jsonErr(c, "no_subscription_item", "Subscription has no billable item.", 409);

    const updateItems: Stripe.SubscriptionUpdateParams.Item[] = [
      { id: staffItem.id, quantity: Math.max(1, seats.billable_seats) },
    ];

    if (seats.crew.seats > 0) {
      if (crewItem) {
        updateItems.push({ id: crewItem.id, quantity: seats.crew.seats });
      } else {
        const interval = staffItem.price.recurring?.interval === "year" ? "yearly" : "monthly";
        const { data: crewPlan } = await svc
          .from("subscription_plans")
          .select("stripe_price_id_monthly,stripe_price_id_yearly")
          .eq("slug", "crew_login")
          .eq("is_active", true)
          .maybeSingle();
        let crewPriceId = interval === "yearly" ? crewPlan?.stripe_price_id_yearly : crewPlan?.stripe_price_id_monthly;
        if (!crewPriceId) {
          await syncPlanCatalog(svc);
          const { data: syncedCrewPlan } = await svc
            .from("subscription_plans")
            .select("stripe_price_id_monthly,stripe_price_id_yearly")
            .eq("slug", "crew_login")
            .eq("is_active", true)
            .maybeSingle();
          crewPriceId = interval === "yearly" ? syncedCrewPlan?.stripe_price_id_yearly : syncedCrewPlan?.stripe_price_id_monthly;
        }
        if (crewPriceId) updateItems.push({ price: crewPriceId, quantity: seats.crew.seats });
      }
    } else if (crewItem) {
      updateItems.push({ id: crewItem.id, deleted: true });
    }

    const updated = await stripe.subscriptions.update(sub.id, {
      items: updateItems,
      proration_behavior: "create_prorations",
    });
    const updatedStaff = updated.items.data.find((item) => item.price.metadata?.pitch_plan_slug !== "crew_login") ?? updated.items.data[0];
    return jsonOk(c, { seats, quantity: updatedStaff?.quantity ?? null });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, "seat_sync_failed", msg, 502);
  }
});

// Stripe invoice history for the tenant's platform customer.
app.post("/membership/invoices", async (c) => {
  const tenantId = c.get("tenantId")!;
  const claims = c.get("claims") as Record<string, unknown> | undefined;
  try {
    const svc = serviceClient();
    const stripe = platformStripe();
    const { customerId } = await resolveTenantCustomer(svc, stripe, tenantId, (claims?.email as string) ?? null);
    const list = await stripe.invoices.list({ customer: customerId, limit: 12 });
    return jsonOk(c, {
      invoices: list.data.map((inv) => ({
        number: inv.number ?? inv.id,
        created: inv.created,
        amount_due: inv.amount_due,
        amount_paid: inv.amount_paid,
        currency: inv.currency,
        status: inv.status,
        hosted_invoice_url: inv.hosted_invoice_url ?? null,
        invoice_pdf: inv.invoice_pdf ?? null,
      })),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, "invoices_failed", msg, 502);
  }
});

// Cancel at period end / resume a scheduled cancellation.
// deno-lint-ignore no-explicit-any
async function setCancelAtPeriodEnd(c: any, cancel: boolean) {
  const tenantId = c.get("tenantId") as string;
  try {
    const svc = serviceClient();
    const stripe = platformStripe();
    const { data: tenant } = await svc
      .from("tenants")
      .select("stripe_subscription_id")
      .eq("id", tenantId)
      .maybeSingle();
    if (!tenant?.stripe_subscription_id) {
      return jsonErr(c, "no_subscription", "No active membership subscription.", 409);
    }
    const sub = await stripe.subscriptions.update(tenant.stripe_subscription_id as string, {
      cancel_at_period_end: cancel,
    });
    await svc
      .from("tenants")
      .update({ subscription_status: cancel ? "canceling" : sub.status })
      .eq("id", tenantId);
    return jsonOk(c, { cancel_at_period_end: sub.cancel_at_period_end, status: sub.status });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, "subscription_update_failed", msg, 502);
  }
}

app.post("/membership/subscription/cancel", (c) => setCancelAtPeriodEnd(c, true));
app.post("/membership/subscription/resume", (c) => setCancelAtPeriodEnd(c, false));

// Switch the existing subscription to another catalog plan (upgrade/downgrade).
app.post("/membership/subscription/change-plan", async (c) => {
  const tenantId = c.get("tenantId")!;
  const body = await c.req.json().catch(() => ({}));
  const slug = typeof body?.plan_slug === "string" ? body.plan_slug : "";
  const interval = body?.interval === "yearly" ? "yearly" : "monthly";
  if (!slug) return jsonErr(c, "invalid_request", "plan_slug is required", 400);
  try {
    const svc = serviceClient();
    const stripe = platformStripe();
    const { data: plan } = await svc
      .from("subscription_plans")
      .select("slug,stripe_price_id_monthly,stripe_price_id_yearly")
      .eq("slug", slug)
      .eq("is_active", true)
      .maybeSingle();
    if (!plan) return jsonErr(c, "plan_not_found", `No active plan '${slug}'.`, 404);
    const priceId = interval === "yearly" ? plan.stripe_price_id_yearly : plan.stripe_price_id_monthly;
    if (!priceId) return jsonErr(c, "price_not_mapped", `Plan '${slug}' has no ${interval} price mapped.`, 409);

    const { data: tenant } = await svc
      .from("tenants")
      .select("stripe_subscription_id")
      .eq("id", tenantId)
      .maybeSingle();
    if (!tenant?.stripe_subscription_id) {
      return jsonErr(c, "no_subscription", "Start a membership from the plans page first.", 409);
    }
    const current = await stripe.subscriptions.retrieve(tenant.stripe_subscription_id as string);
    const item = current.items.data.find((subItem) => subItem.price.metadata?.pitch_plan_slug !== "crew_login") ?? current.items.data[0];
    if (!item) return jsonErr(c, "no_subscription_item", "Subscription has no billable item.", 409);
    const updated = await stripe.subscriptions.update(current.id, {
      items: [{ id: item.id, price: priceId, quantity: item.quantity ?? 1 }],
      proration_behavior: "create_prorations",
      billing_cycle_anchor: "unchanged",
      metadata: { ...(current.metadata ?? {}), pitch_plan_slug: slug, pitch_interval: interval },
    });
    await svc.from("tenants").update({ subscription_tier: slug, subscription_status: updated.status }).eq("id", tenantId);
    return jsonOk(c, { plan_slug: slug, status: updated.status });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return jsonErr(c, "change_plan_failed", msg, 502);
  }
});

serveRouter(app);


