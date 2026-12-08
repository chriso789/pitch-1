import { deepStrictEqual as equal } from 'node:assert/strict';
import { queueWorkflowStaffMessages } from './workflow-notification-staff.ts';

Deno.test('staff SMS uses its company sender and push skips without APNs credentials', async () => {
  const tenant = 'summit-test';
  const rows = [
    { id: 'sms-1', tenant_id: tenant, user_id: 'rep-1', channel: 'sms', phone: '+15555550123', tokens: null },
    { id: 'push-1', tenant_id: tenant, user_id: 'rep-1', channel: 'push', phone: null, tokens: ['a'.repeat(64)] },
  ];
  const outcomes: Record<string, unknown> = {};
  const destinations: string[] = [];
  const previousFetch = globalThis.fetch;
  const key = 'PITCH_APNS_KEY_ID';
  const previousKey = Deno.env.get(key);
  Deno.env.delete(key);
  try {
    globalThis.fetch = async (_input, init) => {
      const payload = JSON.parse(String(init?.body));
      equal(payload.tenant_id, tenant);
      equal(payload.fromNumber, '+15555550111');
      destinations.push(payload.to);
      return Response.json({ success: true, messageId: 'accepted-1' });
    };
    const admin = {
      rpc: async () => ({ data: rows, error: null }),
      from: (table: string) => {
        if (table === 'locations') {
          const query = {
            select: () => query,
            eq: (field: string, value: unknown) => {
              if (field === 'tenant_id') equal(value, tenant);
              return query;
            },
            maybeSingle: async () => ({ data: { id: 'location-1', telnyx_phone_number: '+15555550111' }, error: null }),
          };
          return query;
        }
        return {
          update: (outcome: unknown) => ({
            eq: (_field: string, id: string) => ({
              eq: async () => {
                outcomes[id] = outcome;
                return { error: null };
              },
            }),
          }),
        };
      },
    };
    await queueWorkflowStaffMessages(admin as unknown as Parameters<typeof queueWorkflowStaffMessages>[0],
      'https://supabase.example.test', 'fake-key');
    equal(destinations, ['+15555550123']);
    equal(outcomes, {
      'sms-1': { state: 'queued', reason: null },
      'push-1': { state: 'skipped', reason: 'push_provider_or_device_unavailable' },
    });
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey !== undefined) Deno.env.set(key, previousKey);
  }
});
