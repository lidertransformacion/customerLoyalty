import { categories as baseCategories, items as baseItems, registerItems, type Category, type MenuItem } from "@/src/data/menu";
import { fold } from "@/src/format";

import { CATEGORIES_EN, ITEMS_EN } from "../i18n/menu-en";

/**
 * The catalog a guest sees. Each city prints its own menu: Bogotá and
 * Medellín share one, Cartagena has another. A city catalog is the base
 * (Bogotá) with price and availability overrides; what is not overridden
 * is the same product at the same price.
 */
export type CityId = "bogota" | "medellin" | "cartagena";

export type City = { id: CityId; name: string; market: "CO" | "CL" };

export const CITIES: readonly City[] = [
  { id: "bogota", name: "Bogotá", market: "CO" },
  { id: "medellin", name: "Medellín", market: "CO" },
  { id: "cartagena", name: "Cartagena", market: "CO" },
];

/**
 * Where the app is open today: Bogotá and Medellín. Cartagena (and Chile, maybe) come later: their
 * houses are mapped, but a phone there keeps the city it had and Home does not name their houses.
 * Launching a city = adding it here (and opening its stores in the panel).
 */
export const LAUNCHED_CITIES: readonly CityId[] = ["bogota", "medellin"];

export function isLaunched(id: CityId): boolean {
  return LAUNCHED_CITIES.includes(id);
}

export type CityOverride = {
  /** Items that are not served in this city. */
  hidden?: string[];
  /** Price in this city when it differs from the base. */
  prices?: Record<string, number>;
  /** Items that only this city serves. */
  extraItems?: MenuItem[];
  /** Categories that only this city serves. */
  extraCategories?: Category[];
};

export type Catalog = { city: City; categories: Category[]; items: MenuItem[] };

const OVERRIDES: Partial<Record<CityId, CityOverride>> = {};

/** Cities whose menu is not the base catalog: every Colombian city serves the 2026 menu (`colombia.ts`). */
const OWN: Partial<Record<CityId, { categories: Category[]; items: MenuItem[] }>> = {};

export function registerCatalog(id: CityId, menu: { categories: Category[]; items: MenuItem[] }): void {
  OWN[id] = menu;
  // what is kept by item id outside the screens (the order on the phone) finds these lines and their prices too
  registerItems(menu.items);
}

const EXTRA_CATEGORIES_EN: Record<string, { name: string; intro: string }> = {};
const EXTRA_ITEMS_EN: Record<string, { name: string; description: string }> = {};

/** English for a city's own menu. */
export function registerTranslations(categories: Record<string, { name: string; intro: string }>, items: Record<string, { name: string; description: string }>): void {
  Object.assign(EXTRA_CATEGORIES_EN, categories);
  Object.assign(EXTRA_ITEMS_EN, items);
}

export function registerCity(id: CityId, override: CityOverride): void {
  OVERRIDES[id] = override;
}

export function cityById(id: string | null | undefined): City {
  return CITIES.find((city) => city.id === id) ?? CITIES[0]!;
}

export function catalogFor(cityId: CityId): Catalog {
  const city = cityById(cityId);
  const own = OWN[cityId];
  if (own) return { city, categories: own.categories, items: own.items };
  const override = OVERRIDES[cityId];
  if (!override) return { city, categories: baseCategories, items: baseItems };
  const hidden = new Set(override.hidden ?? []);
  const items = baseItems
    .filter((item) => !hidden.has(item.id))
    .map((item) => {
      const price = override.prices?.[item.id];
      return price !== undefined ? { ...item, price } : item;
    })
    .concat(override.extraItems ?? []);
  const categories = baseCategories.concat(override.extraCategories ?? []);
  return { city, categories, items };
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
      const text = EXTRA_CATEGORIES_EN[category.id] ?? CATEGORIES_EN[category.id];
      return text ? { ...category, name: text.name, intro: text.intro } : category;
    }),
    items: catalog.items.map((item) => {
      const text = EXTRA_ITEMS_EN[item.id] ?? ITEMS_EN[item.id];
      return text ? { ...item, name: text.name, description: text.description } : item;
    }),
  };
}
