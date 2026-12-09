import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export async function queueWorkflowNotificationEmails(
  admin: SupabaseClient,
  baseUrl: string,
  credential: string,
) {
  const { data, error } = await admin.rpc('claim_workflow_notification_emails');
  if (error) throw error;
  const outcomes = await Promise.all((data ?? []).map(async (delivery: {
    id: string;
    email: string;
    audience: string;
    event: string;
  }) => {
    const homeowner = delivery.audience === 'homeowner';
    let state = 'failed';
    let reason: string | null = 'email_queue_error';
    try {
      const response = await fetch(`${baseUrl}/functions/v1/send-transactional-email`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          templateName: 'generic-notification',
          recipientEmail: delivery.email,
          idempotencyKey: delivery.id,
          templateData: {
            heading: homeowner ? 'Your project is complete' : 'Pitch project or lead update',
            message: homeowner
              ? 'Your contractor marked your project complete. Contact your contractor with any questions.'
              : `Event: ${delivery.event.replaceAll('_', ' ')}. Sign in to Pitch to review the update.`,
          },
        }),
      });
      const result = await response.json();
      if (response.ok && result.success && result.queued) {
        state = 'queued';
        reason = null;
      } else if (response.ok && result.reason === 'email_suppressed') {
        state = 'skipped';
        reason = 'email_suppressed';
      }
    } catch {
      reason = 'email_queue_outcome_unknown';
    }
    const { error: updateError } = await admin.from('workflow_notification_deliveries')
      .update({ state, reason }).eq('id', delivery.id).eq('state', 'processing');
    if (updateError) {
      console.error('[workflow-notifications] status update failed', delivery.id);
      return 'status_write_failed';
    }
    return state;
  }));
  return {
    claimed: outcomes.length,
    queued: outcomes.filter(outcome => outcome === 'queued').length,
    skipped: outcomes.filter(outcome => outcome === 'skipped').length,
    failed: outcomes.filter(outcome => outcome === 'failed').length,
    status_write_failed: outcomes.filter(outcome => outcome === 'status_write_failed').length,
  };
}
