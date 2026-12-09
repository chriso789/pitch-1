import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GlobalLayout } from '@/shared/components/layout/GlobalLayout';
import { useEffectiveTenantId } from '@/hooks/useEffectiveTenantId';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';

const events = {
  job_updated: 'Job details updated',
  note_added: 'Internal note added',
  lead_assigned: 'Lead assigned',
  project_assigned: 'Project assigned',
  invoice_uploaded: 'Invoice document uploaded',
  status_changed: 'Status changed',
} as const;
const eventKeys = Object.keys(events) as Array<keyof typeof events>;
const channels = { in_app: 'In-app', email: 'Email', sms: 'SMS', push: 'iPhone push' } as const;
const channelKeys = Object.keys(channels) as Array<keyof typeof channels>;
type Rule = { audience: string; recipient: string; event: string; channel: string };
type Preference = { event: string; channel: string; enabled: boolean };
type Settings = {
  owner: boolean;
  staff: Array<{ id: string; name: string | null }>;
  preferences: Preference[];
  rules: Rule[];
  deliveries: Array<{ audience: string; event: string; channel: string; state: string; reason: string | null; created_at: string }>;
};
type WorkflowRPC = 'get_workflow_notification_settings' | 'set_workflow_notification_rule' | 'set_workflow_notification_preference';

// Keep the new RPC boundary typed until the deployed schema is regenerated.
const rpc = (name: WorkflowRPC, args: Record<string, string | boolean>) =>
  (supabase.rpc as unknown as (name: WorkflowRPC, args: Record<string, string | boolean>) =>
    Promise<{ data: Settings | null; error: { message: string } | null }>)(name, args);

export default function WorkflowNotificationsPage() {
  const tenant = useEffectiveTenantId();
  return <GlobalLayout>{tenant && <WorkflowSettings key={tenant} tenant={tenant} />}</GlobalLayout>;
}

function WorkflowSettings({ tenant }: { tenant: string }) {
  const cache = useQueryClient();
  const [recipient, setRecipient] = useState('assigned');
  const [error, setError] = useState('');
  const key = ['workflow-notifications', tenant];
  const query = useQuery({
    queryKey: key,
    queryFn: async () => {
      const result = await rpc('get_workflow_notification_settings', { p_tenant: tenant });
      if (result.error || !result.data) throw new Error(result.error?.message ?? 'Could not read settings');
      return result.data;
    },
  });
  const save = useMutation({
    mutationFn: async ({ name, args }: { name: WorkflowRPC; args: Record<string, string | boolean> }) => {
      setError('');
      const result = await rpc(name, { p_tenant: tenant, ...args });
      if (result.error) throw new Error(result.error.message);
    },
    onError: failure => setError(failure.message),
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });

  if (query.isPending) return <p>Loading notification settings…</p>;
  if (query.isError) return <p role="alert">Could not load notification settings. {query.error.message}</p>;
  const settings = query.data;
  const setRule = (audience: string, event: string, target: string, channel: string, enabled: boolean) =>
    save.mutate({ name: 'set_workflow_notification_rule', args: {
      p_audience: audience, p_event: event, p_recipient: target, p_channel: channel, p_enabled: enabled,
    } });
  const ruleEnabled = (audience: string, event: string, target: string, channel: string) => settings.rules.some(
    rule => rule.audience === audience && rule.event === event && rule.recipient === target && rule.channel === channel,
  );

  return (
    <main className="mx-auto max-w-3xl space-y-7 pb-8">
      <h1 className="text-2xl font-semibold">Notification settings</h1>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="text-lg font-semibold">My staff alerts</h2>
        <p className="text-sm text-muted-foreground">Choose which company workflow alerts you receive.</p>
        {eventKeys.map(event => (
          <fieldset key={event} className="grid gap-2 border-t pt-2 sm:grid-cols-2">
            <legend className="font-medium">{events[event]}</legend>
            {channelKeys.map(channel => (
              <label key={channel} className="flex min-h-9 items-center gap-2">
                <input type="checkbox" disabled={save.isPending}
                  checked={settings.preferences.find(p => p.event === event && p.channel === channel)?.enabled ?? (channel === 'in_app' || channel === 'email')}
                  onChange={e => save.mutate({ name: 'set_workflow_notification_preference', args: {
                    p_event: event, p_channel: channel, p_enabled: e.target.checked,
                  } })} />
                {channels[channel]}
              </label>
            ))}
          </fieldset>
        ))}
      </section>
      {settings.owner && <>
        <section className="space-y-3 rounded-lg border p-4">
          <h2 className="text-lg font-semibold">Company staff notifications</h2>
          <label className="flex flex-wrap items-center gap-2">
            Recipient
            <select value={recipient} onChange={e => setRecipient(e.target.value)}
              className="max-w-full rounded-md border bg-background p-2">
              <option value="assigned">Assigned staff</option>
              <option value="owners">Company owners</option>
              {settings.staff.map(member => <option key={member.id} value={member.id}>{member.name || 'Staff member'}</option>)}
            </select>
          </label>
          {eventKeys.map(event => (
            <fieldset key={event} className="grid gap-2 border-t pt-2 sm:grid-cols-2">
              <legend className="font-medium">{events[event]}</legend>
              {channelKeys.map(channel => (
                <label key={channel} className="flex min-h-9 items-center gap-2">
                  <input type="checkbox" disabled={save.isPending}
                    checked={ruleEnabled('staff', event, recipient, channel)}
                    onChange={e => setRule('staff', event, recipient, channel, e.target.checked)} />
                  {channels[channel]}
                </label>
              ))}
            </fieldset>
          ))}
        </section>
        <section className="space-y-2 rounded-lg border p-4">
          <h2 className="text-lg font-semibold">Homeowner notifications</h2>
          <label className="flex min-h-9 items-center gap-2">
            <input type="checkbox" disabled={save.isPending}
              checked={ruleEnabled('homeowner', 'status_changed', 'homeowner', 'email')}
              onChange={e => setRule('homeowner', 'status_changed', 'homeowner', 'email', e.target.checked)} />
            Email the homeowner when their project is marked complete
          </label>
          <p className="text-sm text-muted-foreground">The email contains a brief completion notice.</p>
        </section>
        <section className="space-y-2 rounded-lg border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Recent delivery activity</h2>
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>Refresh</Button>
          </div>
          {settings.deliveries.length === 0 && <p>No workflow notifications yet.</p>}
          <ul className="divide-y">
            {settings.deliveries.map((d, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
                <span>{d.audience} · {events[d.event as keyof typeof events] ?? d.event} · {channels[d.channel as keyof typeof channels] ?? d.channel}</span>
                <span title={d.reason ?? undefined}>{d.state === 'queued' ? 'Accepted for delivery' : d.state}{d.reason ? ` · ${d.reason.replaceAll('_', ' ')}` : ''}</span>
                <time dateTime={d.created_at}>{new Date(d.created_at).toLocaleString()}</time>
              </li>
            ))}
          </ul>
        </section>
      </>}
    </main>
  );
}
