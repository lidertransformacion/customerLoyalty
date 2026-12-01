import type { MenuItem } from "@/src/data/menu";

/**
 * The moments of the day Home suggests for («Ahora»): breakfast, mid-morning, lunch, mid-afternoon
 * and the evening. Pure: the hour comes from the caller, never from a clock read here.
 */
export const DAYPARTS = ["breakfast", "midMorning", "lunch", "midAfternoon", "evening"] as const;
export type Daypart = (typeof DAYPARTS)[number];

/** The moment an hour (0 to 23, local) belongs to. The night and the small hours are «tarde y noche». */
export function daypartOf(hour: number): Daypart {
  if (hour >= 5 && hour < 10) return "breakfast";
  if (hour >= 10 && hour < 12) return "midMorning";
  if (hour >= 12 && hour < 15) return "lunch";
  if (hour >= 15 && hour < 18) return "midAfternoon";
  return "evening";
}

/**
 * What the house suggests for each moment, one or two per chapter. An id is either an exact item of the
 * catalog (`co-flat-white-so`) or a product (`co-bowl-pollo`), which stands for its first line.
 */
export const DAYPART_PICKS: Record<Daypart, readonly string[]> = {
  breakfast: ["co-filtrado-paz-1-taza", "co-cappuccino", "co-croissant-sencillo", "co-huevos-gratinados", "co-bowl-de-granola", "co-pandeyuca"],
  midMorning: ["co-flat-white-so", "co-latte", "co-croissant-almendra", "co-parfait-de-frutos-rojos", "co-matcha-latte", "co-galleta-chips-de-chocolate"],
  lunch: ["co-bowl-pollo", "co-sandwich-jamon-serrano", "co-tostada-aguacate", "co-crema-de-tomate", "co-cold-brew-en-lata", "co-soda-maracuya"],
  midAfternoon: ["co-iced-latte", "co-espresso-so", "co-torta-de-zanahoria", "co-pistacho-crush", "co-cheesecake-de-arequipe", "co-chai-tradicional"],
  evening: ["co-bruma", "co-carajillo", "co-esencia", "co-affogato", "co-chai-chocolate", "co-volcan-de-chocolate"],
};

/** The item an id names: the exact one, or the first line of that product. Missing ones are left out. */
export function resolveItems(ids: readonly string[], items: readonly MenuItem[]): MenuItem[] {
  const found: MenuItem[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    const item = items.find((candidate) => candidate.id === id) ?? items.find((candidate) => candidate.id.startsWith(`${id}-`));
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    found.push(item);
  }
  return found;
}
