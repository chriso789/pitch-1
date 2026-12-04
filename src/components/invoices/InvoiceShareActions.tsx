import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { edgeApi } from '@/lib/edgeApi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Eye, Loader2, Mail, MessageSquare, Share2 } from 'lucide-react';
import { toast } from 'sonner';
import { InvoiceReadStatus } from './InvoiceReadStatus';
import { InvoicePreviewDialog } from './InvoicePreviewDialog';

interface Props {
  invoiceId: string;
  tenantId: string;
  pipelineEntryId: string;
  invoiceNumber: string;
  defaultEmail?: string | null;
  defaultPhone?: string | null;
  isVoid?: boolean;
  /** Rebuilds and saves the invoice PDF when it is missing. */
  onEnsurePdf?: () => Promise<boolean>;
}

type Channel = 'email' | 'sms';

export function InvoiceShareActions({
  invoiceId,
  tenantId,
  pipelineEntryId,
  invoiceNumber,
  defaultEmail,
  defaultPhone,
  isVoid,
  onEnsurePdf,
}: Props) {
  const [viewing, setViewing] = useState(false);
  const [openChannel, setOpenChannel] = useState<Channel | null>(null);
  const [recipient, setRecipient] = useState('');
  const [note, setNote] = useState('');
  const [includeQbo, setIncludeQbo] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [fetchedEmail, setFetchedEmail] = useState<string | null>(null);
  const [sentCount, setSentCount] = useState(0);

  // Prefill from the project's contact when the invoice has no saved email
  useEffect(() => {
    if (defaultEmail || !pipelineEntryId) return;
    let cancelled = false;
    (async () => {
      const { data: pe } = await supabase
        .from('pipeline_entries')
        .select('contact_id, contacts!pipeline_entries_contact_id_fkey(email)')
        .eq('id', pipelineEntryId)
        .maybeSingle();
      const email = (pe as any)?.contacts?.email?.trim() || null;
      if (!cancelled && email) setFetchedEmail(email);
    })();
    return () => { cancelled = true; };
  }, [defaultEmail, pipelineEntryId]);

  const safeNumber = invoiceNumber.replace(/[^A-Za-z0-9_-]/g, '_');
  const pdfPath = `${tenantId}/${pipelineEntryId}/invoices/${safeNumber}.pdf`;

  const pdfExists = async () => {
    const { data, error } = await supabase.storage.from('documents').createSignedUrl(pdfPath, 60);
    return !error && !!data?.signedUrl;
  };
  // Make sure the PDF is saved; rebuild it once if it is missing.
  const ensurePdf = async () => {
    if (await pdfExists()) return true;
    if (!onEnsurePdf) return false;
    const ok = await onEnsurePdf();
    return ok && (await pdfExists());
  };

  const [previewOpen, setPreviewOpen] = useState(false);
  const openView = async () => {
    setViewing(true);
    try {
      // Confirm the PDF exists, then show it in-app (never navigate to the storage host,
      // which ad/privacy blockers often block).
      if (!(await ensurePdf())) throw new Error('no_url');
      setPreviewOpen(true);
    } catch (e) {
      toast.error("Couldn't create the invoice PDF. Please try again.");
    } finally {
      setViewing(false);
    }
  };


  const openShare = (channel: Channel) => {
    setOpenChannel(channel);
    setRecipient(channel === 'email' ? (defaultEmail ?? fetchedEmail ?? '') : (defaultPhone ?? ''));
    setNote('');
  };

  const submitShare = async () => {
    if (!openChannel) return;
    // Email supports multiple recipients separated by commas
    const targets =
      openChannel === 'email'
        ? recipient.split(/[,\s;]+/).map((t) => t.trim()).filter(Boolean)
        : [recipient.trim()].filter(Boolean);
    if (targets.length === 0) {
      toast.error(openChannel === 'email' ? 'Enter an email' : 'Enter a phone number');
      return;
    }
    if (openChannel === 'email') {
      const bad = targets.filter((t) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t));
      if (bad.length > 0) {
        toast.error(`Invalid email: ${bad[0]}`);
        return;
      }
    }
    setSubmitting(true);
    try {
      if (!(await ensurePdf())) throw new Error("Couldn't create the invoice PDF to send. Please try again.");
      let sent = 0;
      let lastError: string | null = null;
      for (const target of targets) {
        const { data, error } = await edgeApi<{ channel: Channel; to: string }>('email-api', '/invoice/share', {
          invoice_id: invoiceId,
          channel: openChannel,
          recipient: target,
          message: note || undefined,
          include_qbo_link: includeQbo,
        });
        if (error || !data) {
          lastError = error || 'Send failed';
        } else {
          sent += 1;
        }
      }
      if (sent === 0) throw new Error(lastError ?? 'Send failed');
      if (lastError) {
        toast.warning(`Sent to ${sent} of ${targets.length} recipients. Last error: ${lastError}`);
      } else {
        toast.success(
          openChannel === 'email'
            ? targets.length > 1
              ? `Invoice emailed to ${sent} recipients`
              : 'Invoice emailed'
            : 'Invoice texted',
        );
      }
      setOpenChannel(null);
      setSentCount((n) => n + 1);
    } catch (e: any) {
      toast.error(e?.message ?? 'Send failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex items-center gap-1">
      <InvoiceReadStatus invoiceId={invoiceId} tenantId={tenantId} refreshKey={sentCount} />
      <InvoicePreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        urlOrPath={previewOpen ? `/storage/v1/object/sign/documents/${pdfPath}` : null}
        title={`Invoice ${invoiceNumber}`}
      />
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7"
        onClick={openView}
        disabled={viewing}
        title="View invoice PDF"
      >
        {viewing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={isVoid}
            title="Share invoice"
          >
            <Share2 className="h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => openShare('email')}>
            <Mail className="h-4 w-4 mr-2" /> Send via Email
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => openShare('sms')}>
            <MessageSquare className="h-4 w-4 mr-2" /> Send via Text
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={!!openChannel} onOpenChange={(v) => !v && setOpenChannel(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {openChannel === 'email' ? 'Email invoice' : 'Text invoice'} {invoiceNumber}
            </DialogTitle>
            <DialogDescription>
              Sends a secure link to the invoice PDF{includeQbo ? ' plus the QuickBooks payment link when available' : ''}.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>{openChannel === 'email' ? 'Recipient email(s)' : 'Recipient phone'}</Label>
              <Input
                type={openChannel === 'email' ? 'text' : 'tel'}
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder={openChannel === 'email' ? 'name@example.com, another@example.com' : '+15551234567'}
              />
              {openChannel === 'email' && (
                <p className="text-xs text-muted-foreground">
                  The project's email is prefilled. Add more emails separated by commas.
                </p>
              )}
            </div>
            <div>
              <Label>Short note (optional)</Label>
              <Textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={openChannel === 'sms' ? 2 : 4}
                maxLength={500}
                placeholder={openChannel === 'sms' ? 'Kept short for text.' : 'Add a personal note.'}
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={includeQbo} onCheckedChange={(v) => setIncludeQbo(!!v)} />
              Include QuickBooks payment link if available
            </label>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpenChannel(null)} disabled={submitting}>
              Cancel
            </Button>
            <Button onClick={submitShare} disabled={submitting}>
              {submitting ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}
              Send
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
