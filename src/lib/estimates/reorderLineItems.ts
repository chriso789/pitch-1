type IdentifiedItem = { id: string };

/**
 * Reorder one displayed section while preserving every other estimate section.
 * Returns null when the requested move cannot change the order.
 */
export function buildReorderedItemIds<T extends IdentifiedItem>(
  allItems: T[],
  sectionItems: T[],
  oldIndex: number,
  newIndex: number,
): string[] | null {
  if (
    oldIndex < 0 ||
    newIndex < 0 ||
    oldIndex >= sectionItems.length ||
    newIndex >= sectionItems.length ||
    oldIndex === newIndex
  ) {
    return null;
  }

  const reordered = [...sectionItems];
  const [moved] = reordered.splice(oldIndex, 1);
  reordered.splice(newIndex, 0, moved);

  const sectionIds = new Set(sectionItems.map((item) => item.id));
  const result: string[] = [];
  let sectionInserted = false;

  for (const item of allItems) {
    if (sectionIds.has(item.id)) {
      if (!sectionInserted) {
        result.push(...reordered.map((sectionItem) => sectionItem.id));
        sectionInserted = true;
      }
    } else {
      result.push(item.id);
    }
  }

  if (!sectionInserted) {
    result.push(...reordered.map((item) => item.id));
  }

  return result;
}
