import type { UsualItemView } from "@/src/contract/api";
import type { MenuItem } from "@/src/data/menu";

/**
 * «¿Lo de siempre?» on the menu of the city. The server names items as the app sent them: the exact
 * item (`co-cappuccino`), an item with its size (`co-latte-12-oz`), or a product (`co-bowl-pollo`).
 * Pure: the catalog comes from the caller.
 */

/** The menu item an id names: the exact one, the item it is a size of, or the first line of that product. */
export function usualItem(itemId: string, items: readonly MenuItem[]): MenuItem | null {
  const exact = items.find((item) => item.id === itemId);
  if (exact) return exact;
  // `co-latte-12-oz` is a size of `co-latte`: the longest id that the usual starts with
  const parent = items.filter((item) => itemId.startsWith(`${item.id}-`)).sort((a, b) => b.id.length - a.id.length)[0];
  if (parent) return parent;
  return items.find((item) => item.id.startsWith(`${itemId}-`)) ?? null;
}

export type Usual = { item: MenuItem; ordered: number; looked: number; lastOrderedAt: string | null };

/** The usuals on this menu, in the server's order; two ids that name one item become one row; the rest are left out. */
export function resolveUsuals(usuals: readonly UsualItemView[], items: readonly MenuItem[]): Usual[] {
  const out: Usual[] = [];
  const byId = new Map<string, Usual>();
  for (const usual of usuals) {
    const item = usualItem(usual.itemId, items);
    if (!item) continue;
    const seen = byId.get(item.id);
    if (seen) {
      seen.ordered += usual.ordered;
      seen.looked += usual.looked;
      if (usual.lastOrderedAt && (!seen.lastOrderedAt || usual.lastOrderedAt > seen.lastOrderedAt)) seen.lastOrderedAt = usual.lastOrderedAt;
      continue;
    }
    const row: Usual = { item, ordered: usual.ordered, looked: usual.looked, lastOrderedAt: usual.lastOrderedAt };
    byId.set(item.id, row);
    out.push(row);
  }
  return out;
}
