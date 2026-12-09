import { deepStrictEqual as assertEquals } from 'node:assert/strict';
import { queueWorkflowNotificationEmails } from './workflow-notification-mail.ts';

Deno.test('workflow email handoff preserves audiences and reports queue outcomes', async () => {
  const deliveries = [
    { id: 'staff-1', email: 'staff@example.test', audience: 'staff', event: 'note_added' },
    { id: 'home-1', email: 'home@example.test', audience: 'homeowner', event: 'status_changed' },
    { id: 'staff-2', email: 'staff2@example.test', audience: 'staff', event: 'lead_assigned' },
  ];
  const updates = new Map<string, { state: string; reason: string | null }>();
  const requests = new Map<string, { recipientEmail: string; templateData: { message: string } }>();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    const payload = JSON.parse(String(init?.body));
    requests.set(payload.idempotencyKey, payload);
    if (payload.idempotencyKey === 'staff-2') throw new Error('Connection closed');
    return Response.json(payload.idempotencyKey === 'home-1'
      ? { success: false, reason: 'email_suppressed' }
      : { success: true, queued: true });
  };

  try {
    const admin = {
      rpc: async () => ({ data: deliveries, error: null }),
      from: () => ({
        update: (next: { state: string; reason: string | null }) => ({
          eq: (_field: string, id: string) => ({
            eq: async () => {
              updates.set(id, next);
              return { error: null };
            },
          }),
        }),
      }),
    };
    const summary = await queueWorkflowNotificationEmails(
      admin as unknown as Parameters<typeof queueWorkflowNotificationEmails>[0],
      'https://supabase.example.test',
      'test-credential',
    );
    assertEquals(summary, { claimed: 3, queued: 1, skipped: 1, failed: 1, status_write_failed: 0 });
    assertEquals(updates.get('staff-1'), { state: 'queued', reason: null });
    assertEquals(updates.get('home-1'), { state: 'skipped', reason: 'email_suppressed' });
    assertEquals(updates.get('staff-2'), { state: 'failed', reason: 'email_queue_outcome_unknown' });
    assertEquals(requests.get('home-1')?.recipientEmail, 'home@example.test');
    assertEquals(requests.get('home-1')?.templateData.message,
      'Your contractor marked your project complete. Contact your contractor with any questions.');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
