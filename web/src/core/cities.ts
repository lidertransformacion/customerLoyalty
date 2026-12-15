import { catalogFor, CITIES, type City, type CityId } from "./catalog";
import { groupsOf } from "./chile";
import { coverOf } from "./colombia";
import type { PhotoSpec } from "../motion/living-photo";

/** One city on the chooser: its name, how much its menu holds, and the plate that stands for it. */
export type CityCard = City & { chapters: number; products: number; photo: PhotoSpec | null };

/**
 * The plate that floats on each city's card (Santiago, 2026-12-15): the LIBRE pour for Bogotá, cut off its
 * ground like the chapter covers (scratch cut of Drive «filtrado-libre-chemex.png», published as co-card-bogota);
 * for Medellín and Cartagena, the cover of their signature-drinks chapter (a Freedom Drink, a bebida de autor).
 */
const CARD_PHOTO: Partial<Record<CityId, (city: CityId) => PhotoSpec | undefined>> = {
  bogota: () => ({ src: "/menu/co/co-card-bogota-v1.webp", mood: "still", cutout: true, native: 1100 }),
  medellin: (city) => coverOf("co-signature", city),
  cartagena: (city) => coverOf("co-signature", city),
};

/** The cities of one country, each with the size of its menu, in the order of the house. */
export function cityCards(market: City["market"]): CityCard[] {
  return CITIES.filter((city) => city.market === market).map((city) => {
    const catalog = catalogFor(city.id);
    const chapters = catalog.categories.filter((category) => groupsOf(catalog, category.id).length > 0);
    const products = chapters.reduce((sum, category) => sum + groupsOf(catalog, category.id).length, 0);
    return { ...city, chapters: chapters.length, products, photo: CARD_PHOTO[city.id]?.(city.id) ?? null };
  });
}
