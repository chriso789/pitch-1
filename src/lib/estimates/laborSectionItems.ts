/**
 * The project Labor tab edits both `line_items.labor` and `line_items.turnkey`.
 * Turnkey rows are tagged with `_section: 'turnkey'` while on screen and are
 * written back to their own key on save, so the estimate builder keeps them
 * as turnkey items.
 */
export type SectionTag = 'labor' | 'turnkey';

export function collectLaborSectionItems<T extends Record<string, any>>(
  lineItems: Record<string, T[] | undefined> | null | undefined,
): (T & { _section: SectionTag })[] {
  const labor = lineItems?.labor || [];
  const turnkey = lineItems?.turnkey || [];
  return [
    ...labor.map((i) => ({ ...i, _section: 'labor' as const })),
    ...turnkey.map((i) => ({ ...i, _section: 'turnkey' as const })),
  ];
}

export function splitLaborSectionItems<T extends { _section?: SectionTag }>(items: T[]) {
  const strip = (i: T) => {
    const { _section, ...rest } = i as any;
    return rest as Omit<T, '_section'>;
  };
  return {
    labor: items.filter((i) => i._section !== 'turnkey').map(strip),
    turnkey: items.filter((i) => i._section === 'turnkey').map(strip),
  };
}
