import { assertEquals } from 'https://deno.land/std@0.224.0/assert/mod.ts';
import { validateInvoiceLines } from '../_shared/invoice-lines.ts';

const repair = { description: 'Repair', qty: 1, unit_cost: 4000, line_total: 4000 };
Deno.test('accepts a discount while retaining a positive invoice total', () => {
  assertEquals(validateInvoiceLines([repair, { description: 'Discount', qty: 1, unit_cost: -100, line_total: -100 }]), null);
});
Deno.test('rejects a discount that makes the net invoice zero or negative', () => {
  for (const discount of [-4000, -4001]) {
    assertEquals(validateInvoiceLines([repair, { description: 'Discount', qty: 1, unit_cost: discount, line_total: discount }]), 'Invoice total must be greater than zero');
  }
});
Deno.test('rejects nonfinite amounts and invalid quantities', () => {
  assertEquals(validateInvoiceLines([{ ...repair, line_total: Infinity }]), 'Line item amounts must be finite and quantity must be greater than zero');
  assertEquals(validateInvoiceLines([{ ...repair, qty: 0 }]), 'Line item amounts must be finite and quantity must be greater than zero');
});