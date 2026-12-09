import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

type StaffDelivery = {
  id: string;
  tenant_id: string;
  user_id: string;
  channel: 'sms' | 'push';
  phone: string | null;
  tokens: string[] | null;
};
type Outcome = { state: 'queued' | 'skipped' | 'failed'; reason: string | null };

const staffMessage = 'You have a new staff workflow alert. Sign in to Pitch to view it.';
const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

async function appleProvider() {
  const keyId = Deno.env.get('PITCH_APNS_KEY_ID');
  const teamId = Deno.env.get('PITCH_APNS_TEAM_ID');
  const privateKey = Deno.env.get('PITCH_APNS_PRIVATE_KEY');
  const topic = Deno.env.get('PITCH_APNS_TOPIC');
  const environment = Deno.env.get('PITCH_APNS_ENVIRONMENT');
  if (!keyId || !teamId || !privateKey || topic !== 'ai.pitchcrm.app' ||
      (environment !== 'sandbox' && environment !== 'production')) return null;

  const pem = privateKey.replaceAll('\\n', '\n').replace(/-----[^-]+-----|\s/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const jsonPart = (value: Record<string, string | number>) =>
    base64Url(new TextEncoder().encode(JSON.stringify(value)));
  const input = `${jsonPart({ alg: 'ES256', kid: keyId })}.${jsonPart({ iss: teamId, iat: Math.floor(Date.now() / 1000) })}`;
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(input));
  return {
    host: environment === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com',
    authorization: `bearer ${input}.${base64Url(new Uint8Array(signature))}`,
    topic,
  };
}

async function sendStaffSms(admin: SupabaseClient, baseUrl: string, credential: string, d: StaffDelivery): Promise<Outcome> {
  const { data: location, error } = await admin.from('locations').select('id,telnyx_phone_number')
    .eq('tenant_id', d.tenant_id).eq('is_primary', true).eq('is_active', true).maybeSingle();
  if (error) return { state: 'failed', reason: 'sms_sender_lookup_failed' };
  if (!location?.telnyx_phone_number || !d.phone) return { state: 'skipped', reason: 'sms_sender_or_phone_unavailable' };

  const response = await fetch(`${baseUrl}/functions/v1/telnyx-send-sms`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      tenant_id: d.tenant_id, sent_by: d.user_id, to: d.phone,
      fromNumber: location.telnyx_phone_number, locationId: location.id,
      message: staffMessage,
    }),
  });
  const result = await response.json();
  return response.ok && result.success && result.messageId
    ? { state: 'queued', reason: null }
    : { state: 'failed', reason: 'sms_provider_rejected' };
}

async function sendStaffPush(
  provider: Awaited<ReturnType<typeof appleProvider>>, d: StaffDelivery,
): Promise<Outcome> {
  if (!provider || !d.tokens?.length) return { state: 'skipped', reason: 'push_provider_or_device_unavailable' };
  const results = await Promise.allSettled(d.tokens.map(async token => {
    const response = await fetch(`${provider.host}/3/device/${token}`, {
      method: 'POST',
      headers: {
        Authorization: provider.authorization,
        'apns-topic': provider.topic,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': '0',
        'apns-collapse-id': d.id,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({ aps: { alert: { title: 'Pitch CRM', body: staffMessage }, sound: 'default' } }),
    });
    return response.ok;
  }));
  const accepted = results.filter(result => result.status === 'fulfilled' && result.value).length;
  return accepted
    ? { state: 'queued', reason: accepted === results.length ? null : 'some_devices_rejected' }
    : { state: 'failed', reason: 'push_provider_rejected_or_unreachable' };
}

export async function queueWorkflowStaffMessages(admin: SupabaseClient, baseUrl: string, credential: string) {
  const { data, error } = await admin.rpc('claim_workflow_staff_messages');
  if (error) throw error;
  const deliveries = (data ?? []) as StaffDelivery[];
  const provider = deliveries.some(d => d.channel === 'push') ? await appleProvider().catch(() => null) : null;
  await Promise.all(deliveries.map(async d => {
    let outcome: Outcome;
    try {
      outcome = d.channel === 'sms'
        ? await sendStaffSms(admin, baseUrl, credential, d)
        : await sendStaffPush(provider, d);
    } catch {
      outcome = { state: 'failed', reason: 'provider_outcome_unknown' };
    }
    const { error: saveError } = await admin.from('workflow_notification_deliveries')
      .update(outcome).eq('id', d.id).eq('state', 'processing');
    if (saveError) console.error('[workflow-notifications] staff status update failed', d.id);
  }));
}
