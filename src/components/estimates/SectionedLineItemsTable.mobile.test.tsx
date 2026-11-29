import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { LineItem } from '@/hooks/useEstimatePricing';
import { SectionedLineItemsTable } from './SectionedLineItemsTable';

vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => true }));

const item = (id: string, item_name: string): LineItem => ({
  id,
  item_name,
  item_type: 'material',
  qty: 1,
  unit: 'ea',
  unit_cost: 10,
  line_total: 10,
});

describe('SectionedLineItemsTable phone reordering', () => {
  it('saves a down move through the existing estimate reorder callback', () => {
    const onReorderItems = vi.fn();
    render(
      <SectionedLineItemsTable
        materialItems={[item('m1', 'Shingles'), item('m2', 'Underlayment')]}
        laborItems={[{ ...item('l1', 'Installation'), item_type: 'labor' }]}
        materialsTotal={20}
        laborTotal={10}
        onUpdateItem={vi.fn()}
        onReorderItems={onReorderItems}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Move Shingles down' }));

    expect(onReorderItems).toHaveBeenCalledWith(['m2', 'm1', 'l1']);
  });

  it('prevents moves beyond the top and bottom of a phone list', () => {
    render(
      <SectionedLineItemsTable
        materialItems={[item('m1', 'Shingles'), item('m2', 'Underlayment')]}
        laborItems={[]}
        materialsTotal={20}
        laborTotal={0}
        onUpdateItem={vi.fn()}
        onReorderItems={vi.fn()}
      />,
    );

    expect((screen.getByRole('button', { name: 'Move Shingles up' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Move Underlayment down' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
