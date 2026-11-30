import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import Stripe from "npm:stripe@14.21.0";
import { corsHeaders } from '../_shared/cors.ts';
import { checkoutHasSettled } from '../_shared/payments/payment-policy.ts';

const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY') as string, {
  apiVersion: '2023-10-16',
  httpClient: Stripe.createFetchHttpClient(),
});

const webhookSecret = Deno.env.get('STRIPE_WEBHOOK_SECRET');
const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const signature = req.headers.get('stripe-signature');
  
  if (!signature || !webhookSecret) {
    return new Response(
      JSON.stringify({ error: 'Missing signature or webhook secret' }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  try {
    const body = await req.text();
    const event = await stripe.webhooks.constructEventAsync(body, signature, webhookSecret);
    
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    console.log('Processing webhook event:', event.type);

    // Extract tenant_id from metadata
    const metadata = ((event.data.object as any).metadata || {}) as Record<string, string>;
    const tenantId = metadata.tenant_id;

    if (!tenantId) {
      console.warn('No tenant_id in webhook metadata');
    }

    // Log the event
    await supabase.from('payment_events').insert({
      tenant_id: tenantId,
      stripe_event_id: event.id,
      event_type: event.type,
      event_data: event.data.object as any,
      processed: false,
    });

    // Handle different event types
    switch (event.type) {
      case 'checkout.session.async_payment_succeeded':
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        await handleCheckoutCompleted(supabase, session, tenantId, event.id);
        break;
      }
      
      case 'payment_intent.succeeded': {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        await handlePaymentSucceeded(supabase, paymentIntent, tenantId, event.id);
        break;
      }
      
      case 'payment_intent.payment_failed': {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        await handlePaymentFailed(supabase, paymentIntent, tenantId);
        break;
      }
      
      case 'charge.refunded': {
        const charge = event.data.object as Stripe.Charge;
        await handleChargeRefunded(supabase, charge, tenantId);
        break;
      }
      
      case 'charge.dispute.created': {
        const dispute = event.data.object as Stripe.Dispute;
        await handleDisputeCreated(supabase, dispute, tenantId);
        break;
      }

      // Prize distribution events
      case 'transfer.created': {
        const transfer = event.data.object as Stripe.Transfer;
        await handleTransferCreated(supabase, transfer, tenantId);
        break;
      }

      case 'transfer.paid' as any: {
        const transfer = (event as any).data.object as Stripe.Transfer;
        await handleTransferPaid(supabase, transfer, tenantId);
        break;
      }

      case 'transfer.failed' as any: {
        const transfer = (event as any).data.object as Stripe.Transfer;
        await handleTransferFailed(supabase, transfer, tenantId);
        break;
      }

      case 'payout.paid': {
        const payout = event.data.object as Stripe.Payout;
        await handlePayoutPaid(supabase, payout);
        break;
      }

      case 'account.updated': {
        const account = event.data.object as Stripe.Account;
        await handleAccountUpdated(supabase, account);
        break;
      }

      default:
        console.log('Unhandled event type:', event.type);
    }

    // Mark event as processed
    await supabase
      .from('payment_events')
      .update({ 
        processed: true, 
        processed_at: new Date().toISOString() 
      })
      .eq('stripe_event_id', event.id);

    return new Response(
      JSON.stringify({ received: true }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
    );
  } catch (error) {
    console.error('Webhook error:', error);
    
    return new Response(
      JSON.stringify({ error: error instanceof Error ? error.message : String(error) }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400 }
    );
  }
});

async function handleCheckoutCompleted(
  supabase: any,
  session: Stripe.Checkout.Session,
  tenantId: string,
  eventId: string,
) {
  // Checkout completion is not settlement for delayed ACH payments.
  if (!checkoutHasSettled(session)) return;
  const metadata = session.metadata || {};
  const paymentId = metadata.payment_id;
  const invoiceId = metadata.invoice_id;
  const pipelineEntryId = metadata.pipeline_entry_id;

  // Update legacy payments table if applicable
  if (paymentId) {
    await supabase
      .from('payments')
      .update({
        status: 'completed',
        stripe_payment_intent_id: session.payment_intent,
        payment_date: new Date().toISOString(),
      })
      .eq('id', paymentId)
      .eq('tenant_id', tenantId);

    console.log('Payment completed:', paymentId);
  }

  // Update payment_links status
  const stripePaymentLinkId = (session as any).payment_link;
  if (stripePaymentLinkId) {
    await supabase
      .from('payment_links')
      .update({ status: 'completed', updated_at: new Date().toISOString() })
      .eq('stripe_payment_link_id', stripePaymentLinkId)
      .eq('tenant_id', tenantId);
    
    console.log('Payment link completed:', stripePaymentLinkId);
  }

  if (invoiceId && pipelineEntryId && tenantId) {
    const intentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
    if (session.currency !== 'usd' || !intentId) throw new Error('Invalid invoice settlement');
    await recordInvoiceSettlement(supabase, metadata, intentId, session.amount_total || 0, eventId);
  }
}

async function recordInvoiceSettlement(supabase: any, metadata: Record<string, string>, intentId: string, amountCents: number, eventId: string) {
  const { error } = await supabase.rpc('record_stripe_invoice_settlement', {
    p_tenant_id: metadata.tenant_id,
    p_invoice_id: metadata.invoice_id,
    p_pipeline_entry_id: metadata.pipeline_entry_id,
    p_connected_account: metadata.connected_account,
    p_payment_intent_id: intentId,
    p_amount_cents: amountCents,
    p_event_id: eventId,
  });
  if (error) throw new Error(`Invoice settlement failed: ${error.message}`);
}

async function handlePaymentSucceeded(
  supabase: any,
  paymentIntent: Stripe.PaymentIntent,
  tenantId: string,
  eventId: string,
) {
  const metadata = paymentIntent.metadata || {};
  if (metadata.invoice_id && metadata.pipeline_entry_id && metadata.connected_account) {
    if (paymentIntent.status !== 'succeeded' || paymentIntent.currency !== 'usd') throw new Error('Invalid invoice settlement');
    await recordInvoiceSettlement(supabase, metadata, paymentIntent.id, paymentIntent.amount_received, eventId);
  }
  const paymentId = metadata.payment_id;

  if (paymentId) {
    await supabase
      .from('payments')
      .update({
        status: 'completed',
        stripe_payment_intent_id: paymentIntent.id,
        payment_date: new Date().toISOString(),
      })
      .eq('id', paymentId)
      .eq('tenant_id', tenantId);

    console.log('Payment intent succeeded:', paymentId);
  }
}

async function handlePaymentFailed(
  supabase: any,
  paymentIntent: Stripe.PaymentIntent,
  tenantId: string
) {
  const metadata = paymentIntent.metadata || {};
  const paymentId = metadata.payment_id;

  if (paymentId) {
    await supabase
      .from('payments')
      .update({
        status: 'failed',
        stripe_payment_intent_id: paymentIntent.id,
      })
      .eq('id', paymentId)
      .eq('tenant_id', tenantId);

    console.log('Payment failed:', paymentId);
  }
}

async function handleChargeRefunded(
  supabase: any,
  charge: Stripe.Charge,
  tenantId: string
) {
  // Find payment by charge/payment intent
  const { data: payment } = await supabase
    .from('payments')
    .select('id')
    .eq('stripe_payment_intent_id', charge.payment_intent)
    .eq('tenant_id', tenantId)
    .single();

  if (payment) {
    await supabase
      .from('payments')
      .update({
        status: 'refunded',
      })
      .eq('id', payment.id);

    console.log('Payment refunded:', payment.id);
  }
}

async function handleDisputeCreated(
  supabase: any,
  dispute: Stripe.Dispute,
  tenantId: string
) {
  // Find payment by charge
  const { data: payment } = await supabase
    .from('payments')
    .select('id')
    .eq('stripe_payment_intent_id', dispute.payment_intent)
    .eq('tenant_id', tenantId)
    .single();

  if (payment) {
    await supabase
      .from('payments')
      .update({
        status: 'disputed',
      })
      .eq('id', payment.id);

    console.log('Payment disputed:', payment.id);
  }
}

async function handleTransferCreated(
  supabase: any,
  transfer: Stripe.Transfer,
  tenantId: string
) {
  console.log('Transfer created:', transfer.id);

  await supabase
    .from('payout_transactions')
    .update({
      status: 'processing',
    })
    .eq('stripe_transfer_id', transfer.id);
}

async function handleTransferPaid(
  supabase: any,
  transfer: Stripe.Transfer,
  tenantId: string
) {
  console.log('Transfer paid:', transfer.id);

  const { data: payoutTransaction } = await supabase
    .from('payout_transactions')
    .update({
      status: 'completed',
      completed_at: new Date().toISOString(),
    })
    .eq('stripe_transfer_id', transfer.id)
    .select()
    .single();

  if (payoutTransaction) {
    await supabase
      .from('achievement_rewards')
      .update({
        status: 'completed',
        delivered_at: new Date().toISOString(),
      })
      .eq('id', payoutTransaction.reward_id);

    console.log('Updated reward status to completed:', payoutTransaction.reward_id);
  }
}

async function handleTransferFailed(
  supabase: any,
  transfer: Stripe.Transfer,
  tenantId: string
) {
  const failureMessage = (transfer as any).failure_message || (transfer as any).description || 'Transfer failed';
  console.log('Transfer failed:', transfer.id, failureMessage);

  const { data: payoutTransaction } = await supabase
    .from('payout_transactions')
    .update({
      status: 'failed',
      failure_reason: failureMessage,
    })
    .eq('stripe_transfer_id', transfer.id)
    .select()
    .single();

  if (payoutTransaction) {
    await supabase
      .from('achievement_rewards')
      .update({
        status: 'pending',
        notes: `Transfer failed: ${failureMessage}`,
      })
      .eq('id', payoutTransaction.reward_id);
  }
}

async function handlePayoutPaid(
  supabase: any,
  payout: Stripe.Payout
) {
  console.log('Payout paid to bank account:', payout.id);

  await supabase
    .from('payout_transactions')
    .update({
      stripe_payout_id: payout.id,
    })
    .eq('stripe_transfer_id', payout.id);
}

async function handleAccountUpdated(
  supabase: any,
  account: Stripe.Account
) {
  console.log('Stripe account updated:', account.id);

  await supabase
    .from('stripe_connect_accounts')
    .update({
      onboarding_complete: account.details_submitted || false,
      payouts_enabled: account.payouts_enabled || false,
      charges_enabled: account.charges_enabled || false,
      details_submitted: account.details_submitted || false,
      metadata: {
        capabilities: account.capabilities,
        requirements: account.requirements,
      },
      updated_at: new Date().toISOString(),
    })
    .eq('stripe_account_id', account.id);
}
