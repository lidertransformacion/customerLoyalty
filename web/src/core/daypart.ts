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
 * What the house suggests for each moment, as a barista would: a drink and something to eat, one
 * after the other, so the row reads as pairings. An id is either an exact item of the catalog
 * (`co-flat-white`) or a product (`co-bowl-pollo`), which stands for its first line.
 *   - breakfast: a cappuccino or a filter to wake up, eggs, the bakery of the house, juice.
 *   - mid-morning: a short milk coffee or a matcha with something small (a croissant, pandebonos).
 *   - lunch: a bowl, a sandwich or the soup with something cold, and the espresso to close it.
 *   - mid-afternoon («las onces»): a cold coffee or a signature drink with cake or a cookie.
 *   - evening: less caffeine (chocolate, golden milk, an infusion), dessert, and a coffee cocktail.
 */
export const DAYPART_PICKS: Record<Daypart, readonly string[]> = {
  breakfast: ["co-cappuccino", "co-huevos-turcos", "co-filtrado-paz-1-taza", "co-pandeyuca", "co-jugo-natural", "co-tostada-aguacate", "co-croissant-sencillo", "co-parfait-de-frutos-rojos"],
  midMorning: ["co-flat-white", "co-croissant-almendra", "co-matcha-latte", "co-mini-pandebonos", "co-americano", "co-chia-pudding", "co-arepa-de-queso"],
  lunch: ["co-bowl-pollo", "co-soda-maracuya", "co-sandwich-jamon-serrano", "co-crema-de-tomate", "co-happy-kombucha", "co-bowl-vegetariano", "co-tostada-salmon", "co-espresso"],
  midAfternoon: ["co-iced-latte", "co-torta-de-almojabana", "co-pistacho-crush", "co-cheesecake-de-arequipe", "co-chai-tradicional", "co-galleta-brownie", "co-macchiato"],
  evening: ["co-chocolate", "co-volcan-de-chocolate", "co-golden-milk", "co-affogato", "co-infusion-de-frutos-rojos", "co-carajillo", "co-patron-espresso-martini"],
};

/**
 * Saturday and Sunday mornings are slower: a brunch instead of the weekday breakfast (eggs with
 * chilaquiles, French toast, the oat waffle, coffee for two). The rest of the day is the same.
 */
export const WEEKEND_PICKS: Partial<Record<Daypart, readonly string[]>> = {
  breakfast: ["co-huevos-con-chilaquiles", "co-cappuccino", "co-french-toast", "co-jugo-natural", "co-waffle-de-avena", "co-filtrado-paz-2-tazas", "co-tostada-salmon", "co-mini-pandebonos"],
  midMorning: ["co-flat-white", "co-french-toast", "co-matcha-latte", "co-croissant-pistacho", "co-maracuya-sun", "co-bowl-de-granola", "co-chia-pudding"],
};

/** The suggestions for a moment; `day` is 0 (Sunday) to 6 (Saturday), from the caller's clock. */
export function picksFor(part: Daypart, day: number): readonly string[] {
  const weekend = day === 0 || day === 6;
  return (weekend ? WEEKEND_PICKS[part] : undefined) ?? DAYPART_PICKS[part];
}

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
