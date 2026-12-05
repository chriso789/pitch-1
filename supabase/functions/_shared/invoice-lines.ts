/** Signed lines are valid invoice adjustments; the net invoice must remain positive. */
export function validateInvoiceLines(lines: unknown[]): string | null {
  if (!lines.length) return 'line_items must contain at least one entry';
  let total = 0;
  for (const value of lines) {
    if (!value || typeof value !== 'object') return 'Invalid invoice line item';
    const line = value as Record<string, unknown>;
    if (typeof line.description !== 'string' || !line.description.trim() ||
      typeof line.qty !== 'number' || typeof line.unit_cost !== 'number' || typeof line.line_total !== 'number') {
      return 'line_items entries must have description, qty, unit_cost, line_total';
    }
    if (![line.qty, line.unit_cost, line.line_total].every(Number.isFinite) || line.qty <= 0) {
      return 'Line item amounts must be finite and quantity must be greater than zero';
    }
    total += line.line_total;
  }
  return Number.isFinite(total) && Math.round(total * 100) > 0
    ? null : 'Invoice total must be greater than zero';
}