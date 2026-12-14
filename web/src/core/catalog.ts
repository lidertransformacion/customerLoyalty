import { categories as baseCategories, items as baseItems, type Category, type MenuItem } from "@/src/data/menu";
import { fold } from "@/src/format";

import { CATEGORIES_EN, ITEMS_EN } from "../i18n/menu-en";

/**
 * The catalog a guest sees. Each city serves the menu it prints: Bogotá and
 * Medellín share one, Cartagena has another and so does Santiago. A city
 * registers its catalog (`registerCatalog`); one that registers none gets
 * the demo base menu.
 */
export type CityId = "bogota" | "medellin" | "cartagena" | "santiago";

export type City = { id: CityId; name: string; market: "CO" | "CL" };

export const CITIES: readonly City[] = [
  { id: "bogota", name: "Bogotá", market: "CO" },
  { id: "medellin", name: "Medellín", market: "CO" },
  { id: "cartagena", name: "Cartagena", market: "CO" },
  { id: "santiago", name: "Santiago", market: "CL" },
];

export type Catalog = { city: City; categories: Category[]; items: MenuItem[] };

/** The menu each city prints, registered by colombia.ts and chile.ts. */
const OWN: Partial<Record<CityId, { categories: Category[]; items: MenuItem[] }>> = {};

export function registerCatalog(id: CityId, menu: { categories: Category[]; items: MenuItem[] }): void {
  OWN[id] = menu;
}

const EXTRA_CATEGORIES_EN: Record<string, { name: string; intro: string }> = {};
const EXTRA_ITEMS_EN: Record<string, { name: string; description: string }> = {};
/** A city's own wording of a chapter the prints share by id («Bebidas de autor» where Bogotá says «Freedom Drinks»). */
const CITY_CATEGORIES_EN: Partial<Record<CityId, Record<string, { name: string; intro: string }>>> = {};

/** English for a city's own menu; with `city`, the chapter wording holds for that city only. */
export function registerTranslations(categories: Record<string, { name: string; intro: string }>, items: Record<string, { name: string; description: string }>, city?: CityId): void {
  if (city) {
    CITY_CATEGORIES_EN[city] = { ...CITY_CATEGORIES_EN[city], ...categories };
  } else {
    Object.assign(EXTRA_CATEGORIES_EN, categories);
  }
  Object.assign(EXTRA_ITEMS_EN, items);
}

export function cityById(id: string | null | undefined): City {
  return CITIES.find((city) => city.id === id) ?? CITIES[0]!;
}

export function catalogFor(cityId: CityId): Catalog {
  const city = cityById(cityId);
  const own = OWN[cityId];
  if (own) return { city, categories: own.categories, items: own.items };
  return { city, categories: baseCategories, items: baseItems };
}

export type MenuFilter = {
  text: string;
  category: string | null;
  ceiling: number | null;
  plant: boolean;
  noNuts: boolean;
};

export function filterCatalog(catalog: Catalog, filter: MenuFilter): MenuItem[] {
  const text = fold(filter.text.trim());
  return catalog.items.filter((item) => {
    if (item.extra) return false;
    if (filter.category && item.category !== filter.category) return false;
    if (filter.ceiling !== null && item.price > filter.ceiling) return false;
    if (filter.plant && !item.vegan) return false;
    if (filter.noNuts && item.nuts) return false;
    if (!text) return true;
    const chapter = catalog.categories.find((c) => c.id === item.category)?.name ?? "";
    return fold(item.name).includes(text) || fold(item.description).includes(text) || fold(chapter).includes(text);
  });
}

export function itemIn(catalog: Catalog, id: string): MenuItem | undefined {
  return catalog.items.find((item) => item.id === id);
}

/** The same catalog with names and descriptions in English. Spanish stays where there is no translation. */
export function translateCatalog(catalog: Catalog, lang: "es" | "en"): Catalog {
  if (lang !== "en") return catalog;
  return {
    city: catalog.city,
    categories: catalog.categories.map((category) => {
      const text = CITY_CATEGORIES_EN[catalog.city.id]?.[category.id] ?? EXTRA_CATEGORIES_EN[category.id] ?? CATEGORIES_EN[category.id];
      return text ? { ...category, name: text.name, intro: text.intro } : category;
    }),
    items: catalog.items.map((item) => {
      const text = EXTRA_ITEMS_EN[item.id] ?? ITEMS_EN[item.id];
      return text ? { ...item, name: text.name, description: text.description } : item;
    }),
  };
}
