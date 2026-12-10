import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { supabase } from '@/integrations/supabase/client';

type Company = {
  tenant_id: string;
  company: string;
  enabled: boolean | null;
  folder_id: string | null;
  retention_days: number | null;
  last_attempt: string | null;
  state: string | null;
  attempts: number | null;
  next_attempt_at: string | null;
  error_code: string | null;
  recovery_point: string | null;
  verified_at: string | null;
  metrics: { records: number; files: number; bytes: number } | null;
};

const api = supabase.rpc.bind(supabase) as unknown as (
  name: 'drive_backup_admin_status' | 'drive_backup_admin_enqueue',
  args?: { p_tenant: string },
) => Promise<{ data: unknown; error: { message: string } | null }>;
const queryKey = ['platform-drive-backup-status'];
const timestamp = (value: string | null) => value ? new Date(value).toLocaleString() : '—';

export function DriveBackupDashboard() {
  const cache = useQueryClient();
  const status = useQuery({
    queryKey,
    refetchInterval: 30_000,
    queryFn: async () => {
      const result = await api('drive_backup_admin_status');
      if (result.error) throw new Error(result.error.message);
      return result.data as Company[];
    },
  });
  const queue = useMutation({
    mutationFn: async (tenant: string) => {
      const result = await api('drive_backup_admin_enqueue', { p_tenant: tenant });
      if (result.error) throw new Error(result.error.message);
    },
    onSuccess: () => cache.invalidateQueries({ queryKey }),
  });

  return <Card>
    <CardHeader><CardTitle>Google Drive backups</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      {status.isPending && <p role="status">Loading Drive backup status…</p>}
      {status.isError && <p role="alert">Drive backup status is unavailable. {status.error.message}</p>}
      {queue.isError && <p role="alert">{queue.error.message}</p>}
      {queue.isSuccess && <p role="status">Backup request queued.</p>}
      {status.data?.map(company => (
        <section key={company.tenant_id} className="space-y-2 rounded-md border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">{company.company}</h3>
            <Button size="sm" variant="outline" disabled={!company.enabled || queue.isPending}
              onClick={() => queue.mutate(company.tenant_id)}>Back up now</Button>
          </div>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div><dt>Destination</dt><dd className="break-all">{company.folder_id ?? 'Not provisioned'}</dd></div>
            <div><dt>Latest run</dt><dd>{company.enabled ? (company.state ?? 'No runs') : 'Disabled'}</dd></div>
            <div><dt>Last request</dt><dd>{timestamp(company.last_attempt)}</dd></div>
            <div><dt>Last verified</dt><dd>{timestamp(company.verified_at)}</dd></div>
            <div><dt>Recovery point</dt><dd>{timestamp(company.recovery_point)}</dd></div>
            <div><dt>Verified contents</dt><dd>{company.metrics
              ? `${company.metrics.records} records, ${company.metrics.files} files, ${company.metrics.bytes.toLocaleString()} bytes`
              : '—'}</dd></div>
            {company.error_code && <div><dt>Failure</dt><dd>{company.error_code}</dd></div>}
            {company.state === 'pending' && <div><dt>Next attempt</dt><dd>{timestamp(company.next_attempt_at)}</dd></div>}
          </dl>
        </section>
      ))}
    </CardContent>
  </Card>;
}
