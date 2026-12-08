import { describe, expect, it } from 'vitest';
import { budgetEstimateIds, invoiceEstimateGroup, scaleSelectedInvoiceGroups, selectedInvoiceLines } from '../estimateSelection';
import { selectedGroupsTotal } from '../invoiceBalance';

const estimates = [
  { id: 'new-draft', estimate_number: 'EST-003', selling_price: 9000 },
  { id: 'roof', estimate_number: 'EST-001', selling_price: 4000 },
  { id: 'siding', estimate_number: 'EST-002', selling_price: 2000 },
];

describe('invoice estimate selection', () => {
  it('normalizes a negative-quantity $250 credit without changing the $3,750 invoice', () => {
    const lines = selectedInvoiceLines([
      invoiceEstimateGroup({ id: 'repair', selling_price: 4000 }, [], true),
      { key: 'credit', kind: 'custom', label: 'Discount', selected: true,
        children: [{ description: 'Discount', qty: -1, unit_cost: 250, line_total: -250, selected: true }] },
    ]);
    expect(lines[1]).toEqual({ description: 'Discount', qty: 1, unit: 'ea', unit_cost: -250, line_total: -250 });
    expect(lines.reduce((sum, line) => sum + line.line_total, 0)).toBe(3750);
  });
  it('retains selected item details, estimate identity and a negative discount in the saved invoice', () => {
    const group = invoiceEstimateGroup({ id: 'repair', estimate_number: 'OBR-00123', selling_price: 1500 }, [
      { description: 'Remove Tile & Replace Lead Pipe', qty: 1, unit: 'ea', unit_cost: 100, line_total: 100 },
    ], true);
    const lines = selectedInvoiceLines([group, {
      key: 'discount', kind: 'custom', label: 'Custom line', selected: true,
      children: [{ selected: true, description: 'Discount', qty: 1, unit_cost: -100, line_total: -100 }],
    }]);
    expect(lines).toEqual([
      { description: 'OBR-00123 — Remove Tile & Replace Lead Pipe', qty: 1, unit: 'ea', unit_cost: 1500, line_total: 1500 },
      { description: 'Discount', qty: 1, unit: 'ea', unit_cost: -100, line_total: -100 },
    ]);
    expect(lines.reduce((sum, line) => sum + line.line_total, 0)).toBe(1400);
    group.children[0].selected = false;
    expect(selectedInvoiceLines([group])).toEqual([]);
  });
  it('uses both budget-selected estimates instead of the newest draft', () => {
    expect(budgetEstimateIds({ combine_estimates: true, selected_estimate_ids: ['roof', 'siding'] }, estimates))
      .toEqual(['roof', 'siding']);
  });
  it('uses the selected single estimate when combine mode is off', () => {
    expect(budgetEstimateIds({ selected_estimate_id: 'roof', selected_estimate_ids: ['roof', 'siding'] }, estimates))
      .toEqual(['roof']);
  });
  it('keeps an explicitly cleared budget selection empty', () => {
    expect(budgetEstimateIds({ selected_estimate_id: null, selected_estimate_ids: [] }, estimates)).toEqual([]);
  });
  it('uses the linked legacy primary before choosing a fallback', () => {
    expect(budgetEstimateIds({ enhanced_estimate_id: 'siding' }, estimates)).toEqual(['siding']);
  });
  it('ignores ids outside the project', () => {
    expect(budgetEstimateIds({ combine_estimates: true, selected_estimate_ids: ['other-project', 'roof'] }, estimates))
      .toEqual(['roof']);
  });
  it('provides the contract price for a fixed-price estimate without cost items', () => {
    const group = invoiceEstimateGroup(estimates[1], [], true);
    expect(selectedGroupsTotal([group])).toBe(4000);
  });
  it('keeps same-trade estimates separate and allows selecting and unselecting independently', () => {
    const groups = estimates.slice(1).map(estimate => invoiceEstimateGroup(estimate, [], true));
    expect(groups.map(group => group.key)).toEqual(['estimate:roof', 'estimate:siding']);
    expect(selectedGroupsTotal(groups)).toBe(6000);
    groups[0].selected = false;
    expect(selectedGroupsTotal(groups)).toBe(2000);
    groups[0].selected = true;
    expect(selectedGroupsTotal(groups)).toBe(6000);
  });
  it('scales only selected estimates after payments, without diluting them with an unchecked draft', () => {
    const groups = estimates.map(estimate => invoiceEstimateGroup(estimate, [], estimate.id !== 'new-draft'));
    const scaled = scaleSelectedInvoiceGroups(groups, 3500);
    expect(selectedGroupsTotal(scaled)).toBe(3500);
    expect(scaled[0].children[0].line_total).toBe(9000);
    expect(scaled[0].selected).toBe(false);
  });
  it('retains exact selling price when item markup rounds to pennies', () => {
    const group = invoiceEstimateGroup({ id: 'roof', selling_price: 4000 }, [
      { qty: 1, line_total: 3, selected: true }, { qty: 1, line_total: 3, selected: true },
      { qty: 1, line_total: 3, selected: true },
    ], true);
    expect(selectedGroupsTotal([group])).toBe(4000);
  });
  it('keeps saved estimate prices when an existing invoice leaves nothing available to bill', () => {
    const groups = [
      invoiceEstimateGroup({ id: 'repair', selling_price: 1500 }, [], true),
      invoiceEstimateGroup({ id: 'tile', selling_price: 2500 }, [], true),
    ];
    const scaled = scaleSelectedInvoiceGroups(groups, 0);
    expect(scaled.map(group => group.estimatePrice)).toEqual([1500, 2500]);
    expect(selectedGroupsTotal(scaled)).toBe(0);
    expect(groups.map(group => group.children[0].line_total)).toEqual([1500, 2500]);
  });
});