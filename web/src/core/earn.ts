import { pointsForItem, type MenuItem } from "@/src/data/menu";
import { pointsForPrice } from "@/src/data/rules";

/**
 * The cerezas a piece of the menu says it earns at the counter. Pure.
 *
 * A bag of whole beans earns double only when the counter can declare it (`grain_at_counter`):
 * while that switch is off, the whole ticket earns one cereza per COP 1.000, so the carta, Home
 * and the product page must not promise the double (30-Nov review). The menu-only build never
 * asks the server for its switches and so always says the plain number.
 */
export function estimatedCerezas(item: MenuItem, grainDouble: boolean): number {
  return grainDouble ? pointsForItem(item) : pointsForPrice(item.price);
}
