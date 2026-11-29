import { describe, expect, it } from 'vitest';
import { buildReorderedItemIds } from './reorderLineItems';

const items = (ids: string[]) => ids.map((id) => ({ id }));

describe('buildReorderedItemIds', () => {
  it('moves a phone item down within its section', () => {
    expect(buildReorderedItemIds(items(['a', 'b', 'c']), items(['a', 'b', 'c']), 0, 1))
      .toEqual(['b', 'a', 'c']);
  });

  it('moves a phone item up within its section', () => {
    expect(buildReorderedItemIds(items(['a', 'b', 'c']), items(['a', 'b', 'c']), 2, 1))
      .toEqual(['a', 'c', 'b']);
  });

  it('preserves materials, labor, turnkey, and change-order items outside the moved section', () => {
    const all = items(['m1', 'm2', 'l1', 'l2', 't1', 'c1']);
    expect(buildReorderedItemIds(all, items(['l1', 'l2']), 1, 0))
      .toEqual(['m1', 'm2', 'l2', 'l1', 't1', 'c1']);
  });

  it('does not save moves beyond the top or bottom of the list', () => {
    expect(buildReorderedItemIds(items(['a', 'b']), items(['a', 'b']), 0, -1)).toBeNull();
    expect(buildReorderedItemIds(items(['a', 'b']), items(['a', 'b']), 1, 2)).toBeNull();
  });
});
