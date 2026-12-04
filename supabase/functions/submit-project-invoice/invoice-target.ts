export type InvoiceTarget = {
  projectId: string | null;
  pipelineEntryId: string | null;
  changeOrder: { id: string; line_items: unknown } | null;
};

export async function resolveInvoiceTarget(
  supabase: any,
  tenantId: string,
  projectId: string | null,
  pipelineEntryId: string | null,
  changeOrderId: string | null,
): Promise<InvoiceTarget> {
  let effectiveProjectId = projectId;
  let effectivePipelineEntryId = pipelineEntryId;

  if (projectId) {
    const { data: project, error } = await supabase
      .from('projects')
      .select('id, pipeline_entry_id')
      .eq('id', projectId)
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (error || !project) throw new Error('Project not found in your company');
    if (pipelineEntryId && project.pipeline_entry_id !== pipelineEntryId) {
      throw new Error('The selected lead does not belong to this project');
    }
    effectivePipelineEntryId = project.pipeline_entry_id;
  } else if (pipelineEntryId) {
    const { data: entry, error } = await supabase
      .from('pipeline_entries')
      .select('id')
      .eq('id', pipelineEntryId)
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (error || !entry) throw new Error('Lead not found in your company');
  }

  if (!effectiveProjectId && effectivePipelineEntryId) {
    const { data: project, error } = await supabase
      .from('projects')
      .select('id')
      .eq('pipeline_entry_id', effectivePipelineEntryId)
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (error) throw new Error('Unable to verify the invoice project');
    effectiveProjectId = project?.id ?? null;
  }

  let changeOrder: InvoiceTarget['changeOrder'] = null;
  if (changeOrderId) {
    if (!effectiveProjectId) throw new Error('A project is required for a change-order invoice');
    const { data, error } = await supabase
      .from('change_orders')
      .select('id, line_items')
      .eq('id', changeOrderId)
      .eq('project_id', effectiveProjectId)
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (error || !data) throw new Error('Change order not found for this project in your company');
    changeOrder = data;
  }

  return {
    projectId: effectiveProjectId,
    pipelineEntryId: effectivePipelineEntryId,
    changeOrder,
  };
}

export function isTenantInvoiceDocument(documentUrl: string, tenantId: string): boolean {
  if (documentUrl.startsWith(`${tenantId}/`)) return true;
  try {
    const url = new URL(documentUrl);
    const path = decodeURIComponent(url.pathname);
    return path.includes(`/storage/v1/object/`) &&
      path.includes(`/project-invoices/${tenantId}/`);
  } catch {
    return false;
  }
}
