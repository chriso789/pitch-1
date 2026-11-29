CREATE TABLE public.tenant_invoice_payment_settings (
  tenant_id uuid PRIMARY KEY,
  quickbooks_enabled boolean NOT NULL DEFAULT true,
  stripe_enabled boolean NOT NULL DEFAULT true,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.tenant_invoice_payment_settings TO authenticated;
GRANT ALL ON public.tenant_invoice_payment_settings TO service_role;
ALTER TABLE public.tenant_invoice_payment_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Company members view invoice payment settings"
  ON public.tenant_invoice_payment_settings FOR SELECT TO authenticated
  USING (public.caller_belongs_to_tenant(tenant_id));

CREATE POLICY "Company admins insert invoice payment settings"
  ON public.tenant_invoice_payment_settings FOR INSERT TO authenticated
  WITH CHECK (public.caller_belongs_to_tenant(tenant_id) AND (
    public.has_role(auth.uid(), 'owner'::app_role) OR public.has_role(auth.uid(), 'corporate'::app_role)
    OR public.has_role(auth.uid(), 'office_admin'::app_role) OR public.has_role(auth.uid(), 'master'::app_role)));

CREATE POLICY "Company admins update invoice payment settings"
  ON public.tenant_invoice_payment_settings FOR UPDATE TO authenticated
  USING (public.caller_belongs_to_tenant(tenant_id) AND (
    public.has_role(auth.uid(), 'owner'::app_role) OR public.has_role(auth.uid(), 'corporate'::app_role)
    OR public.has_role(auth.uid(), 'office_admin'::app_role) OR public.has_role(auth.uid(), 'master'::app_role)))
  WITH CHECK (public.caller_belongs_to_tenant(tenant_id));