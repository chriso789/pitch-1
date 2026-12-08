import { scaleGroupsToInvoiceBalance, type InvoiceGroupLike, type InvoiceLineItemLike } from './invoiceBalance';

export interface InvoiceEstimate {
  id: string;
  estimate_number?: string | null;
  display_name?: string | null;
  selling_price?: number | string | null;
}

/** Honor explicit budget selection, including an explicitly empty selection. */
export function budgetEstimateIds(metadata: unknown, estimates: InvoiceEstimate[]): string[] {
  const meta = (metadata && typeof metadata === 'object' ? metadata : {}) as Record<string, unknown>;
  const primary = meta.selected_estimate_id ?? meta.enhanced_estimate_id;
  let ids: string[];
  if (meta.combine_estimates && Array.isArray(meta.selected_estimate_ids)) {
    ids = meta.selected_estimate_ids.filter((id): id is string => typeof id === 'string');
  } else if (typeof primary === 'string') {
    ids = [primary];
  } else if (Array.isArray(meta.selected_estimate_ids)) {
    ids = meta.selected_estimate_ids.filter((id): id is string => typeof id === 'string').slice(0, 1);
  } else {
    const highest = [...estimates].sort((a, b) => Number(b.selling_price || 0) - Number(a.selling_price || 0))[0];
    ids = highest ? [highest.id] : [];
  }
  return [...new Set(ids)].filter(id => estimates.some(estimate => estimate.id === id));
}

/** Keep estimates distinct even when they contain the same trade. */
export function invoiceEstimateGroup<T extends InvoiceLineItemLike>(
  estimate: InvoiceEstimate, items: T[], selected: boolean,
): InvoiceGroupLike & { estimatePrice: number } {
  const label = [estimate.estimate_number, estimate.display_name].filter(Boolean).join(' — ') || 'Estimate';
  const price = Math.max(0, Number(estimate.selling_price || 0));
  const cost = items.reduce((sum, item) => sum + Number(item.line_total || 0), 0);
  let children: InvoiceLineItemLike[] = items.map(item => ({ ...item, selected: true }));
  if (cost > 0 && price > 0) {
    let allocated = 0;
    children = children.map((item, index) => {
      const total = index === children.length - 1
        ? Math.round((price - allocated) * 100) / 100
        : Math.round(Number(item.line_total || 0) * price / cost * 100) / 100;
      allocated += total;
      const qty = Number(item.qty) || 1;
      return { ...item, line_total: total, unit_cost: Math.round(total / qty * 100) / 100 };
    });
  } else if (cost === 0 && price > 0) {
    children = [{ description: label, qty: 1, unit: 'lot', unit_cost: price, line_total: price, selected: true }];
  }
  return { key: `estimate:${estimate.id}`, kind: 'trade', label, selected, expanded: false, children, estimatePrice: price };
}

/** Unchecked estimates keep their own price and cannot dilute selected estimates. */
export function scaleSelectedInvoiceGroups<G extends InvoiceGroupLike>(groups: G[], remaining: number): G[] {
  const scaled = new Map(scaleGroupsToInvoiceBalance(groups.filter(group => group.selected), remaining)
    .map(group => [group.key, group]));
  return groups.map(group => scaled.get(group.key) ?? group);
}

/** Invoice snapshots retain selected item details and signed adjustments, not just group totals. */
export function selectedInvoiceLines(groups: InvoiceGroupLike[]) {
  return groups.filter(group => group.selected).flatMap(group =>
    group.children.filter(item => item.selected !== false).map(item => ({
      description: group.kind === 'custom'
        ? (item.description?.trim() || group.label)
        : item.description === group.label ? group.label : `${group.label} — ${item.description || 'Item'}`,
      // A credit entered as negative quantity must use a positive quantity
      // and signed unit price in the invoice API; retain its exact total.
      qty: Math.abs(Number(item.qty ?? 1)),
      unit: item.unit || 'ea',
      unit_cost: Number(item.unit_cost ?? 0) * (Number(item.qty ?? 1) < 0 ? -1 : 1),
      line_total: Number(item.line_total ?? 0),
    })),
  );
}