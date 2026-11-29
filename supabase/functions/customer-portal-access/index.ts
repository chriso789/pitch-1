import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { corsHeaders } from '../_shared/cors.ts';
import { getPublicAppUrl } from "../_shared/public-app-url.ts";
import { loadInvoicePaymentMethods } from "../_shared/payments/invoice-payment-methods.ts";

const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

function generateToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  const stripeSecretKey = Deno.env.get('STRIPE_SECRET_KEY');

  try {
    const body = await req.json();
    const { token, project_id, contact_id, message, amount, invoice_id } = body;
    // Link views send only a token; treat that as a validation request.
    const action = body.action || (token ? 'validate' : undefined);

    // Action: Generate new portal access token
    if (action === 'generate') {
      const authHeader = req.headers.get('Authorization');
      if (!authHeader) {
        throw new Error('Authorization required');
      }

      const jwtToken = authHeader.replace('Bearer ', '');
      const { data: { user }, error: userError } = await supabase.auth.getUser(jwtToken);
      if (userError || !user) {
        throw new Error('Unauthorized');
      }

      if (!contact_id) throw new Error('Contact required');

      // Resolve the company from the records themselves, never from the caller's body.
      const { data: contactRow } = await supabase
        .from('contacts')
        .select('id, tenant_id')
        .eq('id', contact_id)
        .maybeSingle();
      if (!contactRow?.tenant_id) throw new Error('Contact not found');

      if (project_id) {
        const { data: projectRow } = await supabase
          .from('projects')
          .select('id, tenant_id, pipeline_entry_id, pipeline_entries(contact_id)')
          .eq('id', project_id)
          .maybeSingle();
        const projectContact = (projectRow as any)?.pipeline_entries?.contact_id;
        if (!projectRow || projectRow.tenant_id !== contactRow.tenant_id || (projectContact && projectContact !== contact_id)) {
          throw new Error('Project does not belong to this customer');
        }
      }

      const userClient = createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: authHeader } },
      });
      const { data: allowed } = await userClient.rpc('caller_belongs_to_tenant', { _tenant_id: contactRow.tenant_id });
      if (allowed !== true) throw new Error('Unauthorized');
      const profile = { tenant_id: contactRow.tenant_id as string };

      // Generate unique token
      const accessToken = generateToken();
      const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000); // 30 days

      const { data: tokenRecord, error: insertError } = await supabase
        .from('customer_portal_tokens')
        .insert({
          tenant_id: profile.tenant_id,
          project_id,
          contact_id,
          token: accessToken,
          expires_at: expiresAt.toISOString(),
          created_by: user.id,
        })
        .select()
        .single();

      if (insertError) throw insertError;

      // No-sign-in customer view on the production domain.
      const portalUrl = `${getPublicAppUrl()}/portal/${accessToken}`;

      return new Response(JSON.stringify({
        success: true,
        token: accessToken,
        portal_url: portalUrl,
        expires_at: expiresAt.toISOString(),
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Action: Validate token and get project data
    if (action === 'validate') {
      if (!token) {
        throw new Error('Token required');
      }

      // Get token record
      const { data: tokenRecord, error: tokenError } = await supabase
        .from('customer_portal_tokens')
        .select('id, tenant_id, project_id, contact_id, expires_at, access_count, contacts(id, first_name, last_name, address_street, address_city, address_state, address_zip)')
        .eq('token', token)
        .maybeSingle();

      if (tokenError || !tokenRecord) {
        return new Response(JSON.stringify({
          success: false,
          error: 'Invalid or expired access link',
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 401,
        });
      }

      // Check expiration
      if (new Date(tokenRecord.expires_at) < new Date()) {
        return new Response(JSON.stringify({
          success: false,
          error: 'Access link has expired',
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 401,
        });
      }

      // Update access count
      await supabase
        .from('customer_portal_tokens')
        .update({
          last_accessed_at: new Date().toISOString(),
          access_count: (tokenRecord.access_count || 0) + 1,
        })
        .eq('id', tokenRecord.id);

      // Resolve project_id: token may not have one — fall back to most recent project for the contact
      let resolvedProjectId = tokenRecord.project_id as string | null;
      if (!resolvedProjectId && tokenRecord.contact_id) {
        const { data: pipelineForContact } = await supabase
          .from('pipeline_entries')
          .select('id')
          .eq('contact_id', tokenRecord.contact_id)
          .order('created_at', { ascending: false });
        const pipelineIds = (pipelineForContact || []).map((p: any) => p.id);
        if (pipelineIds.length > 0) {
          const { data: projectByPipeline } = await supabase
            .from('projects')
            .select('id')
            .in('pipeline_entry_id', pipelineIds)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (projectByPipeline?.id) resolvedProjectId = projectByPipeline.id;
        }
      }

      // Get project details with related data
      const { data: project } = resolvedProjectId
        ? await supabase
            .from('projects')
            .select(`
              id, name, status, description, start_date, estimated_completion_date, pipeline_entry_id,
              pipeline_entries!inner(id, contact_id, roof_type, source, lead_type),
              estimates(id, status, selling_price, created_at)
            `)
            .eq('id', resolvedProjectId)
            .eq('tenant_id', tokenRecord.tenant_id)
            .maybeSingle()
        : { data: null as any };

      // Get invoices from project_invoices table
      const pipelineEntryId = project?.pipeline_entries?.[0]?.id || project?.pipeline_entry_id;

      // Fall back to enhanced_estimates for selling price (the canonical source) and expose it
      // on project.estimates[0].selling_price so the frontend keeps working unchanged.
      if (project && pipelineEntryId) {
        const { data: enhanced } = await supabase
          .from('enhanced_estimates')
          .select('id, selling_price, line_items, updated_at')
          .eq('pipeline_entry_id', pipelineEntryId)
          .order('updated_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const existingEstimateSellingPrice = Number(project?.estimates?.[0]?.selling_price || 0);
        if (!existingEstimateSellingPrice && enhanced?.selling_price) {
          project.estimates = [
            {
              ...(project.estimates?.[0] || {}),
              id: enhanced.id,
              selling_price: enhanced.selling_price,
            },
            ...((project.estimates || []).slice(1)),
          ];
        }

        // Derive brand/material highlights from line items for the homeowner header
        const items = Array.isArray(enhanced?.line_items) ? enhanced!.line_items : [];
        const brands = new Set<string>();
        const primaryMaterials: string[] = [];
        for (const it of items as any[]) {
          const brand = it?.brand || it?.metadata?.brand || it?.material_brand;
          if (brand && typeof brand === 'string') brands.add(brand);
          const name = it?.name || it?.description || it?.material_name;
          const cat = (it?.category || it?.material_category || '').toString().toLowerCase();
          if (name && (cat.includes('shingle') || cat.includes('roof') || cat.includes('material'))) {
            if (primaryMaterials.length < 3) primaryMaterials.push(name);
          }
        }
        (project as any).highlights = {
          roof_type: project?.pipeline_entries?.[0]?.roof_type || null,
          job_type: project?.pipeline_entries?.[0]?.source || project?.pipeline_entries?.[0]?.lead_type || null,
          brands: Array.from(brands),
          materials: primaryMaterials,
        };
      }
      
      const project_entry = pipelineEntryId || null;
      const tid = tokenRecord.tenant_id;
      const none = { data: [] as any[] };

      const { data: customerEstimates } = project_entry
        ? await supabase
            .from('enhanced_estimates')
            .select('id, estimate_number, display_name, status, selling_price, created_at')
            .eq('tenant_id', tid)
            .eq('pipeline_entry_id', project_entry)
            .not('status', 'in', '(draft,preview)')
            .order('created_at', { ascending: false })
        : none;

      const { data: invoices } = project_entry
        ? await supabase
            .from('project_invoices')
            .select('id, invoice_number, amount, balance, status, due_date, sent_at, created_at')
            .eq('tenant_id', tid)
            .eq('pipeline_entry_id', project_entry)
            .neq('status', 'draft')
            .order('created_at', { ascending: false })
        : none;

      const { data: projectPayments } = project_entry
        ? await supabase
            .from('project_payments')
            .select('id, amount, payment_date, created_at')
            .eq('tenant_id', tid)
            .eq('pipeline_entry_id', project_entry)
            .order('payment_date', { ascending: false })
        : none;

      const { data: paymentLinks } = resolvedProjectId
        ? await supabase
            .from('payment_links')
            .select('id, stripe_payment_link_url, amount, currency, description, status, created_at')
            .eq('tenant_id', tid)
            .eq('project_id', resolvedProjectId)
            .eq('status', 'active')
            .order('created_at', { ascending: false })
        : none;

      const { data: messages } = resolvedProjectId
        ? await supabase
            .from('customer_messages')
            .select('id, sender_type, message, created_at')
            .eq('tenant_id', tid)
            .eq('project_id', resolvedProjectId)
            .order('created_at', { ascending: true })
        : none;

      // Only customer-facing document types; costs, invoices from suppliers and internal files stay private.
      const CUSTOMER_DOC_TYPES = ['estimate', 'contract', 'signed_contract', 'change_order', 'completion_certificate', 'permit', 'notice_of_commencement', 'warranty', 'proposal'];
      const { data: documents } = project_entry
        ? await supabase
            .from('documents')
            .select('id, filename, document_type, created_at')
            .eq('tenant_id', tid)
            .eq('pipeline_entry_id', project_entry)
            .in('document_type', CUSTOMER_DOC_TYPES)
            .order('created_at', { ascending: false })
        : none;

      const estimatesOut = (customerEstimates || []).map((e: any) => ({
        id: e.id,
        name: e.display_name || e.estimate_number || 'Estimate',
        total_amount: Number(e.selling_price || 0),
        status: e.status,
        created_at: e.created_at,
      }));

      // Get project photos with signed URLs
      let photos: any[] = [];
      if (resolvedProjectId) {
        const { data: photoRows } = await supabase
          .from('project_photos')
          .select('id, filename, storage_path, phase, ai_description, capture_timestamp, created_at')
          .eq('tenant_id', tokenRecord.tenant_id)
          .eq('project_id', resolvedProjectId)
          .order('created_at', { ascending: false });

        if (photoRows && photoRows.length > 0) {
          const paths = photoRows.map((p: any) => p.storage_path).filter(Boolean);
          const { data: signed } = await supabase.storage
            .from('smartdoc-assets')
            .createSignedUrls(paths, 60 * 60 * 24);
          const urlByPath = new Map((signed || []).map((s: any) => [s.path, s.signedUrl]));
          photos = photoRows.map((p: any) => ({
            id: p.id,
            url: urlByPath.get(p.storage_path) || null,
            caption: p.ai_description || p.filename || '',
            category: p.phase || 'progress',
            created_at: p.created_at,
          })).filter((p: any) => p.url);
        }
      }


      // Get tenant settings for Zelle config
      const { data: tenantSettings } = await supabase
        .from('tenant_settings')
        .select('zelle_enabled, zelle_email, zelle_phone, zelle_display_name')
        .eq('tenant_id', tokenRecord.tenant_id)
        .single();

      // Get company info
      const { data: tenant } = await supabase
        .from('tenants')
        .select('name, logo_url, primary_color, secondary_color, phone, email, website')
        .eq('id', tokenRecord.tenant_id)
        .single();

      return new Response(JSON.stringify({
        success: true,
        project,
        contact: tokenRecord.contacts,
        estimates: estimatesOut,
        milestones: [],
        invoices: invoices || [],
        payments: projectPayments || [],
        payment_links: paymentLinks || [],
        messages: messages || [],
        documents: documents || [],
        photos,
        company: tenant,

        zelle_enabled: tenantSettings?.zelle_enabled || false,
        card_payments_enabled: (await loadInvoicePaymentMethods(supabase, tokenRecord.tenant_id)).stripe,
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Action: Send customer message
    if (action === 'send_message') {
      if (!token || !message) {
        throw new Error('Token and message required');
      }

      // Validate token
      const { data: tokenRecord, error: tokenError } = await supabase
        .from('customer_portal_tokens')
        .select('*')
        .eq('token', token)
        .gt('expires_at', new Date().toISOString())
        .single();

      if (tokenError || !tokenRecord) {
        throw new Error('Invalid or expired access link');
      }

      // Insert message
      const { data: newMessage, error: msgError } = await supabase
        .from('customer_messages')
        .insert({
          tenant_id: tokenRecord.tenant_id,
          project_id: tokenRecord.project_id,
          contact_id: tokenRecord.contact_id,
          sender_type: 'customer',
          message,
        })
        .select()
        .single();

      if (msgError) throw msgError;

      return new Response(JSON.stringify({
        success: true,
        message: newMessage,
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Action: Request payment link
    if (action === 'request_payment_link') {
      if (!token) {
        throw new Error('Token required');
      }

      // Validate token
      const { data: tokenRecord, error: tokenError } = await supabase
        .from('customer_portal_tokens')
        .select('*, projects(name), contacts(email, first_name, last_name)')
        .eq('token', token)
        .gt('expires_at', new Date().toISOString())
        .single();

      if (tokenError || !tokenRecord) {
        throw new Error('Invalid or expired access link');
      }

      if (!(await loadInvoicePaymentMethods(supabase, tokenRecord.tenant_id)).stripe) {
        throw new Error('This company does not accept card payments online. Please contact them to pay.');
      }
      if (!stripeSecretKey) {
        throw new Error('Payment processing is not configured');
      }

      // Dynamic import of Stripe
      const { default: Stripe } = await import('npm:stripe@14.21.0');
      const stripe = new Stripe(stripeSecretKey, {
        apiVersion: '2023-10-16',
        httpClient: Stripe.createFetchHttpClient(),
      });

      // Each company is paid into its own connected Stripe account, never the platform's.
      const { data: tenantStripe } = await supabase
        .from('tenant_stripe_accounts')
        .select('stripe_account_id, charges_enabled')
        .eq('tenant_id', tokenRecord.tenant_id)
        .maybeSingle();
      if (!tenantStripe?.stripe_account_id || !tenantStripe.charges_enabled) {
        throw new Error('Online card payments are not set up for this company yet. Please contact them to pay.');
      }
      const connectedAccount = tenantStripe.stripe_account_id as string;

      const projectName = tokenRecord.projects?.name || 'Project Payment';
      const contactEmail = tokenRecord.contacts?.email;
      const paymentAmount = amount || 0;

      if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
        throw new Error('Invalid payment amount');
      }

      // Card payments are always tied to one sent invoice of this customer's project,
      // so the Stripe webhook can record the payment against it and lower its balance.
      if (typeof invoice_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(invoice_id)) {
        throw new Error('Choose an invoice to pay');
      }
      const { data: projForBalance } = tokenRecord.project_id
        ? await supabase.from('projects').select('pipeline_entry_id').eq('id', tokenRecord.project_id).eq('tenant_id', tokenRecord.tenant_id).maybeSingle()
        : { data: null as any };
      if (!projForBalance?.pipeline_entry_id) {
        throw new Error('No invoices are available for this project');
      }
      const { data: payInvoice } = await supabase
        .from('project_invoices')
        .select('id, invoice_number, balance, status')
        .eq('id', invoice_id)
        .eq('tenant_id', tokenRecord.tenant_id)
        .eq('pipeline_entry_id', projForBalance.pipeline_entry_id)
        .not('status', 'in', '(draft,paid,void,cancelled)')
        .maybeSingle();
      if (!payInvoice) {
        throw new Error('This invoice is not available for payment');
      }
      const owed = Math.max(0, Number(payInvoice.balance || 0));
      if (owed <= 0) {
        throw new Error('This invoice is already paid');
      }
      if (paymentAmount > owed + 0.005) {
        throw new Error('Payment amount is more than the balance due');
      }

      // Create or get Stripe customer
      let stripeCustomerId: string | undefined;
      if (contactEmail) {
        const existingCustomers = await stripe.customers.list({
          email: contactEmail,
          limit: 1,
        });

        if (existingCustomers.data.length > 0) {
          stripeCustomerId = existingCustomers.data[0].id;
        } else {
          const customer = await stripe.customers.create({
            email: contactEmail,
            name: `${tokenRecord.contacts?.first_name || ''} ${tokenRecord.contacts?.last_name || ''}`.trim() || undefined,
            metadata: {
              contact_id: tokenRecord.contact_id,
              tenant_id: tokenRecord.tenant_id,
              project_id: tokenRecord.project_id,
            },
          });
          stripeCustomerId = customer.id;

          // Update contact with Stripe customer ID
          await supabase
            .from('contacts')
            .update({ stripe_customer_id: customer.id })
            .eq('id', tokenRecord.contact_id);
        }
      }

      // Create Stripe Payment Link
      const paymentLink = await stripe.paymentLinks.create({
        line_items: [
          {
            price_data: {
              currency: 'usd',
              product_data: {
                name: payInvoice.invoice_number ? `Invoice ${payInvoice.invoice_number} - ${projectName}` : `Payment for ${projectName}`,
              },
              unit_amount: Math.round(paymentAmount * 100),
            },
            quantity: 1,
          },
        ] as any,
        on_behalf_of: connectedAccount,
        transfer_data: { destination: connectedAccount },
        after_completion: {
          type: 'hosted_confirmation',
          hosted_confirmation: {
            custom_message: 'Thank you for your payment! Your payment has been received and will be processed.',
          },
        },
        metadata: {
          tenant_id: tokenRecord.tenant_id,
          contact_id: tokenRecord.contact_id || '',
          project_id: tokenRecord.project_id || '',
          source: 'customer_portal',
          invoice_id: payInvoice.id,
          pipeline_entry_id: projForBalance.pipeline_entry_id,
          connected_account: connectedAccount,
        },
        payment_intent_data: {
          metadata: {
            tenant_id: tokenRecord.tenant_id,
            invoice_id: payInvoice.id,
            pipeline_entry_id: projForBalance.pipeline_entry_id,
            source: 'customer_portal',
          },
        },
        // One payment per link, so a reused link can't charge the customer twice.
        restrictions: { completed_sessions: { limit: 1 } },
      } as any);

      // Save payment link to database
      const { data: paymentLinkRecord, error: plError } = await supabase
        .from('payment_links')
        .insert({
          tenant_id: tokenRecord.tenant_id,
          contact_id: tokenRecord.contact_id,
          project_id: tokenRecord.project_id,
          invoice_id: payInvoice.id,
          pipeline_entry_id: projForBalance.pipeline_entry_id,
          stripe_payment_link_id: paymentLink.id,
          stripe_payment_link_url: paymentLink.url,
          amount: paymentAmount,
          currency: 'usd',
          description: `Payment for ${projectName}`,
          status: 'active',
        })
        .select()
        .single();

      if (plError) {
        console.error('Error saving payment link:', plError);
      }

      // Log the payment request
      await supabase.from('customer_messages').insert({
        tenant_id: tokenRecord.tenant_id,
        project_id: tokenRecord.project_id,
        contact_id: tokenRecord.contact_id,
        sender_type: 'system',
        message: `Customer requested payment link for $${paymentAmount.toLocaleString()}`,
      });

      return new Response(JSON.stringify({
        success: true,
        payment_link_id: paymentLink.id,
        payment_link_url: paymentLink.url,
        amount: paymentAmount,
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    throw new Error('Invalid action');

  } catch (error) {
    console.error('Customer portal error:', error);
    return new Response(JSON.stringify({
      success: false,
      error: error instanceof Error ? error.message : String(error) || 'An error occurred',
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});