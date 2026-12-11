import { describe, it, expect } from 'vitest';
import { collectLaborSectionItems, splitLaborSectionItems } from './laborSectionItems';

describe('labor tab includes turnkey items', () => {
  it('shows labor and turnkey items together', () => {
    const items = collectLaborSectionItems({
      labor: [{ id: 'a', line_total: 100 }],
      turnkey: [{ id: 't', line_total: 900 }],
    });
    expect(items.map((i) => [i.id, i._section])).toEqual([['a', 'labor'], ['t', 'turnkey']]);
  });

  it('saves edited turnkey items back as turnkey, not labor', () => {
    const items = collectLaborSectionItems({ labor: [{ id: 'a', line_total: 1 }], turnkey: [{ id: 't', line_total: 2 }] });
    const edited = items.map((i) => (i.id === 't' ? { ...i, line_total: 500 } : i));
    const out = splitLaborSectionItems(edited);
    expect(out.labor).toEqual([{ id: 'a', line_total: 1 }]);
    expect(out.turnkey).toEqual([{ id: 't', line_total: 500 }]);
  });
});
