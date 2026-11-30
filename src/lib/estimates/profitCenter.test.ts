import { describe, expect, it } from 'vitest';
import { calculateRepCommission, hasProfitCenterData } from './profitCenter';

describe('Profit Center data availability', () => {
  it('shows the profit summary when actual invoices exist without budgeted costs', () => {
    expect(hasProfitCenterData({
      sellingPrice: 37211.33,
      originalMaterialCost: 0,
      originalLaborCost: 0,
      actualMaterialCost: 11410.23,
      actualLaborCost: 6370,
    })).toBe(true);
  });

  it('stays empty when there are no budgeted or actual costs', () => {
    expect(hasProfitCenterData({
      sellingPrice: 37211.33,
      originalMaterialCost: 0,
      originalLaborCost: 0,
      actualMaterialCost: 0,
      actualLaborCost: 0,
    })).toBe(false);
  });
});

describe('Profit Center rep commission', () => {
  it('uses the contract price for a percent-of-contract rep', () => {
    expect(calculateRepCommission({
      preTaxSellingPrice: 37211.33,
      grossProfit: 15709.97,
      commissionRate: 12,
      commissionStructure: 'percentage_contract_price',
    })).toBeCloseTo(4465.36, 2);
  });

  it('uses gross profit for a profit-split rep', () => {
    expect(calculateRepCommission({
      preTaxSellingPrice: 37211.33,
      grossProfit: 15709.97,
      commissionRate: 12,
      commissionStructure: 'profit_split',
    })).toBeCloseTo(1885.20, 2);
  });
});
