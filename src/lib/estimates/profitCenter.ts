export interface ProfitCenterCostTotals {
  sellingPrice: number;
  originalMaterialCost: number;
  originalLaborCost: number;
  actualMaterialCost: number;
  actualLaborCost: number;
}

export function hasProfitCenterData({
  sellingPrice,
  originalMaterialCost,
  originalLaborCost,
  actualMaterialCost,
  actualLaborCost,
}: ProfitCenterCostTotals): boolean {
  return sellingPrice > 0 && [
    originalMaterialCost,
    originalLaborCost,
    actualMaterialCost,
    actualLaborCost,
  ].some((cost) => cost > 0);
}

export function isContractCommissionStructure(structure?: string | null): boolean {
  return structure === 'percentage_contract_price' ||
    structure === 'percentage_selling_price' ||
    structure === 'percent_of_contract' ||
    structure === 'sales_percentage';
}

interface RepCommissionInput {
  preTaxSellingPrice: number;
  grossProfit: number;
  commissionRate: number;
  commissionStructure?: string | null;
}

export function calculateRepCommission({
  preTaxSellingPrice,
  grossProfit,
  commissionRate,
  commissionStructure,
}: RepCommissionInput): number {
  const commissionBase = isContractCommissionStructure(commissionStructure)
    ? preTaxSellingPrice
    : grossProfit;

  return commissionBase * (commissionRate / 100);
}
