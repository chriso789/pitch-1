import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { useEffectiveTenantId } from "@/hooks/useEffectiveTenantId";
import { toast } from "sonner";

type Methods = { quickbooks_enabled: boolean; stripe_enabled: boolean; stripe_bank_enabled: boolean };

export default function InvoicePaymentMethodsCard() {
  const tenantId = useEffectiveTenantId();
  const qc = useQueryClient();
  const key = ["invoice-payment-methods", tenantId];

  const { data, isLoading } = useQuery({
    queryKey: key,
    enabled: !!tenantId,
    queryFn: async (): Promise<Methods> => {
      const { data, error } = await (supabase as any)
        .from("tenant_invoice_payment_settings")
        .select("quickbooks_enabled, stripe_enabled, stripe_bank_enabled")
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (error) throw error;
      return data ?? { quickbooks_enabled: true, stripe_enabled: true, stripe_bank_enabled: false };
    },
  });

  const save = useMutation({
    mutationFn: async (next: Methods) => {
      const { data: u } = await supabase.auth.getUser();
      const { data: row, error } = await (supabase as any)
        .from("tenant_invoice_payment_settings")
        .upsert({ tenant_id: tenantId, ...next, updated_by: u.user?.id, updated_at: new Date().toISOString() })
        .select("quickbooks_enabled, stripe_enabled, stripe_bank_enabled")
        .maybeSingle();
      if (error) throw error;
      if (!row) throw new Error("Only company owners and office admins can change this.");
      return row as Methods;
    },
    onSuccess: (row) => {
      qc.setQueryData(key, row);
      toast.success("Invoice payment options saved");
    },
    onError: (e: Error) => toast.error(e.message || "Couldn't save payment options"),
  });

  const current = data ?? { quickbooks_enabled: true, stripe_enabled: true, stripe_bank_enabled: false };
  const toggle = (field: keyof Methods, value: boolean) => save.mutate({ ...current, [field]: value });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Invoice payment options</CardTitle>
        <CardDescription>
          Choose which pay links your customers see on invoice emails, texts, PDFs and the customer portal.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor="pm-qbo" className="font-medium">QuickBooks payment link</Label>
            <p className="text-sm text-muted-foreground">Bank or card payments on your secure QuickBooks invoice page, as approved by QuickBooks.</p>
          </div>
          <Switch id="pm-qbo" checked={current.quickbooks_enabled} disabled={isLoading || save.isPending}
            onCheckedChange={(v) => toggle("quickbooks_enabled", v)} />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor="pm-stripe" className="font-medium">Stripe card payment</Label>
            <p className="text-sm text-muted-foreground">Pay by card into your own Stripe account (needs Stripe connected above).</p>
          </div>
          <Switch id="pm-stripe" checked={current.stripe_enabled} disabled={isLoading || save.isPending}
            onCheckedChange={(v) => toggle("stripe_enabled", v)} />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div>
            <Label htmlFor="pm-stripe-bank" className="font-medium">Stripe bank payment (ACH)</Label>
            <p className="text-sm text-muted-foreground">Pay into your own Stripe account. Requires Stripe approval for US bank payments; bank details stay with Stripe.</p>
          </div>
          <Switch id="pm-stripe-bank" checked={current.stripe_bank_enabled} disabled={isLoading || save.isPending}
            onCheckedChange={(v) => toggle("stripe_bank_enabled", v)} />
        </div>
        {!current.quickbooks_enabled && !current.stripe_enabled && !current.stripe_bank_enabled && (
          <p className="text-sm text-muted-foreground">Invoices will be sent without any online pay link.</p>
        )}
      </CardContent>
    </Card>
  );
}
