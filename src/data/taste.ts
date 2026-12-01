/**
 * «Déjanos conocerte»: what the answers mean for the menu. An explainable rules engine, pure and
 * shared: the API ranks Home's picks with it (`GET /me/home`), the web tests it against its
 * catalogue. No weights learnt from anybody, no purchase history, nothing but the member's own
 * answers and the hour: every pick says why it is there in one key (`TastePickReason`).
 *
 * This file is compiled by the Expo root, `web/` and `api/`: types from the contract only, no Node
 * or DOM API.
 *
 * The answers are used for this and nothing else: never in usage events, campaigns or the admin
 * panel (which sees them only added up, groups under five hidden).
 */

import type { TasteAnswerInput, TastePickReason, TasteQuestion } from "../contract/api";

/** The part of the day the hour falls in, in the house's time zone. */
export type DaySlot = "morning" | "midday" | "afternoon" | "evening";

export function daySlot(hour: number): DaySlot {
  if (hour < 11) return "morning";
  if (hour < 15) return "midday";
  if (hour < 19) return "afternoon";
  return "evening";
}

type DrinkKind = "espresso" | "with_milk" | "filter" | "cold" | "no_coffee";
type FoodKind = "pastry" | "cake" | "eggs" | "toast" | "bowl";
type Profile = "paz" | "libre" | "rock" | "punk";
type Brew = "pour_over" | "french_press" | "moka_espresso" | "capsules";

/** What the engine knows about a line of the menu. Hand-written by a coffee person, read by anyone. */
export type TasteItem = {
  /** A line id of the Colombian menu (`web/src/core/colombia.ts`). */
  id: string;
  group: "drink" | "food" | "home";
  drink?: DrinkKind;
  food?: FoodKind;
  /** It carries milk (a plant-based one is +$4.000 at the bar). */
  milk?: boolean;
  sweet?: boolean;
  savoury?: boolean;
  profile?: Profile;
  /** A single origin, an experimental process, a new signature: what someone who wants the new would try. */
  fresh?: boolean;
  /** Bags and formats: the home methods they suit. */
  brew?: Brew[];
  /** When it suits the day. */
  slots: DaySlot[];
};

const ALL_DAY: DaySlot[] = ["morning", "midday", "afternoon", "evening"];
const DAY: DaySlot[] = ["morning", "midday", "afternoon"];
const MORNING: DaySlot[] = ["morning", "midday"];
const LATER: DaySlot[] = ["midday", "afternoon", "evening"];

/** The lines the engine may recommend, in the house's order of preference when scores tie. */
export const TASTE_ITEMS: readonly TasteItem[] = [
  // espresso
  { id: "co-cappuccino", group: "drink", drink: "with_milk", milk: true, slots: DAY },
  { id: "co-flat-white", group: "drink", drink: "with_milk", milk: true, slots: DAY },
  { id: "co-latte", group: "drink", drink: "with_milk", milk: true, slots: ALL_DAY },
  { id: "co-flat-white-so", group: "drink", drink: "with_milk", milk: true, fresh: true, slots: DAY },
  { id: "co-mocaccino", group: "drink", drink: "with_milk", milk: true, sweet: true, slots: LATER },
  { id: "co-espresso", group: "drink", drink: "espresso", slots: ALL_DAY },
  { id: "co-espresso-so", group: "drink", drink: "espresso", fresh: true, slots: ALL_DAY },
  { id: "co-americano", group: "drink", drink: "espresso", slots: DAY },
  { id: "co-macchiato", group: "drink", drink: "espresso", milk: true, slots: DAY },
  // filter: the bag's profile in a cup
  { id: "co-filtrado-paz-1-taza", group: "drink", drink: "filter", profile: "paz", slots: DAY },
  { id: "co-filtrado-libre-1-taza", group: "drink", drink: "filter", profile: "libre", slots: DAY },
  { id: "co-filtrado-rock-1-taza", group: "drink", drink: "filter", profile: "rock", fresh: true, slots: DAY },
  { id: "co-filtrado-punk-1-taza", group: "drink", drink: "filter", profile: "punk", fresh: true, slots: DAY },
  { id: "co-filtrado-competition", group: "drink", drink: "filter", fresh: true, slots: DAY },
  // cold
  { id: "co-iced-latte", group: "drink", drink: "cold", milk: true, slots: LATER },
  { id: "co-cold-brew-en-lata", group: "drink", drink: "cold", slots: LATER },
  { id: "co-pistacho-crush", group: "drink", drink: "cold", sweet: true, profile: "paz", fresh: true, slots: LATER },
  { id: "co-berry-cloud", group: "drink", drink: "cold", sweet: true, profile: "paz", slots: LATER },
  { id: "co-iced-cappuccino", group: "drink", drink: "cold", milk: true, slots: LATER },
  { id: "co-maracuya-sun", group: "drink", drink: "cold", sweet: true, profile: "paz", slots: LATER },
  { id: "co-esencia", group: "drink", drink: "cold", fresh: true, slots: LATER },
  { id: "co-bruma", group: "drink", drink: "cold", fresh: true, slots: LATER },
  { id: "co-affogato", group: "drink", drink: "cold", sweet: true, milk: true, slots: ["afternoon", "evening"] },
  // no coffee
  { id: "co-matcha-latte", group: "drink", drink: "no_coffee", milk: true, slots: ALL_DAY },
  { id: "co-matcha-bloom", group: "drink", drink: "no_coffee", sweet: true, fresh: true, slots: LATER },
  { id: "co-chai-tradicional", group: "drink", drink: "no_coffee", milk: true, slots: ALL_DAY },
  { id: "co-golden-milk", group: "drink", drink: "no_coffee", milk: true, slots: ["afternoon", "evening"] },
  { id: "co-chocolate", group: "drink", drink: "no_coffee", milk: true, sweet: true, slots: ALL_DAY },
  // bakery
  { id: "co-croissant-almendra", group: "food", food: "pastry", sweet: true, slots: DAY },
  { id: "co-croissant-sencillo", group: "food", food: "pastry", slots: MORNING },
  { id: "co-mini-pandebonos", group: "food", food: "pastry", savoury: true, slots: DAY },
  { id: "co-croissant-pistacho", group: "food", food: "pastry", sweet: true, slots: DAY },
  { id: "co-arepa-de-queso", group: "food", food: "pastry", savoury: true, slots: MORNING },
  // cakes and cookies
  { id: "co-torta-de-zanahoria", group: "food", food: "cake", sweet: true, slots: LATER },
  { id: "co-cheesecake-de-arequipe", group: "food", food: "cake", sweet: true, slots: LATER },
  { id: "co-brownie", group: "food", food: "cake", sweet: true, slots: LATER },
  { id: "co-volcan-de-chocolate", group: "food", food: "cake", sweet: true, slots: ["afternoon", "evening"] },
  { id: "co-galleta-chips-de-chocolate", group: "food", food: "cake", sweet: true, slots: ALL_DAY },
  // eggs
  { id: "co-huevos-turcos", group: "food", food: "eggs", savoury: true, slots: MORNING },
  { id: "co-huevos-gratinados", group: "food", food: "eggs", savoury: true, slots: MORNING },
  { id: "co-huevos-tomatillos-verdes", group: "food", food: "eggs", savoury: true, slots: MORNING },
  // toasts and sandwiches
  { id: "co-tostada-aguacate", group: "food", food: "toast", savoury: true, slots: DAY },
  { id: "co-tostada-salmon", group: "food", food: "toast", savoury: true, slots: DAY },
  { id: "co-sandwich-pollo", group: "food", food: "toast", savoury: true, slots: ["midday", "afternoon"] },
  { id: "co-sandwich-de-croissant", group: "food", food: "toast", savoury: true, slots: DAY },
  { id: "co-french-toast", group: "food", food: "toast", sweet: true, slots: MORNING },
  // light: bowls and parfaits
  { id: "co-parfait-de-frutos-rojos", group: "food", food: "bowl", sweet: true, slots: MORNING },
  { id: "co-bowl-de-granola", group: "food", food: "bowl", sweet: true, slots: MORNING },
  { id: "co-bowl-vegetariano", group: "food", food: "bowl", savoury: true, slots: ["midday", "afternoon"] },
  { id: "co-chia-pudding", group: "food", food: "bowl", sweet: true, slots: MORNING },
  { id: "co-bowl-pollo", group: "food", food: "bowl", savoury: true, slots: ["midday", "afternoon"] },
  // for the kitchen at home
  { id: "co-paz-340-g", group: "home", profile: "paz", brew: ["pour_over", "french_press", "moka_espresso"], slots: ALL_DAY },
  { id: "co-libre-340-g", group: "home", profile: "libre", brew: ["pour_over", "french_press", "moka_espresso"], slots: ALL_DAY },
  { id: "co-rock-340-g", group: "home", profile: "rock", fresh: true, brew: ["pour_over", "french_press"], slots: ALL_DAY },
  { id: "co-punk", group: "home", profile: "punk", fresh: true, brew: ["pour_over"], slots: ALL_DAY },
  { id: "co-impacto", group: "home", fresh: true, brew: ["pour_over", "french_press"], slots: ALL_DAY },
  { id: "co-capsulas", group: "home", brew: ["capsules"], slots: ALL_DAY },
  { id: "co-drip-coffee", group: "home", brew: ["capsules"], slots: ALL_DAY },
];

export type TastePick = { itemId: string; reason: TastePickReason; score: number };

export type TasteAnswerLike = Pick<TasteAnswerInput, "question" | "answer">;

/** The answers as a set per question. */
export function answerSets(answers: readonly TasteAnswerLike[]): Map<TasteQuestion, Set<string>> {
  const sets = new Map<TasteQuestion, Set<string>>();
  for (const { question, answer } of answers) {
    const set = sets.get(question) ?? new Set<string>();
    set.add(answer);
    sets.set(question, set);
  }
  return sets;
}

const BREW_ORDER: Brew[] = ["pour_over", "french_press", "moka_espresso", "capsules"];

type Contribution = [points: number, reason: TastePickReason | null];

/**
 * How well one line matches. Each rule adds or takes points and names its reason; the pick's
 * reason is the largest positive one (the first, on a tie). The rules, in words:
 * - drink: the way you take your coffee +4 (an iced drink with milk is also +2 «con leche»); a
 *   drink of a way you did not choose −4.
 * - milk: «sin leche» takes −5 from a drink with milk; any other milk +0,5.
 * - food: a kind you chose +4 (dulce, salado or ligero); one you did not −3; «solo café» −6 to all food.
 * - profile: your bag's profile +3 (bags, its filter cup, the cold brews made with PAZ);
 *   «sorpréndeme» +2 to what is new.
 * - moment: it suits this hour +1, or +2 and the reason when you come at this hour, +1 more when it
 *   is made for this hour (it suits two parts of the day at most); it does not suit it −1.
 * - home: a bag that suits how you brew +4; one that does not −2; «no preparo» −5; unanswered −1.
 * - interests: «lanzamientos» +2 to what is new; «catas» +1 to it.
 * - the three questions of the first design read the same way, a little softer.
 */
function contributions(item: TasteItem, sets: Map<TasteQuestion, Set<string>>, slot: DaySlot): Contribution[] {
  const out: Contribution[] = [];
  const get = (question: TasteQuestion) => sets.get(question) ?? new Set<string>();

  const drinks = new Set(get("drink"));
  const style = get("coffee_style");
  if (style.has("black")) {
    drinks.add("espresso");
    drinks.add("filter");
  }
  if (style.has("with_milk") || style.has("plant_milk")) drinks.add("with_milk");
  const milk = get("milk");
  const noMilk = milk.has("none");

  if (item.group === "drink" && item.drink) {
    if (drinks.size > 0) {
      if (drinks.has(item.drink)) out.push([4, item.drink]);
      else if (item.milk && item.drink === "cold" && drinks.has("with_milk")) out.push([2, "with_milk"]);
      else out.push([-4, null]);
    }
    if (item.milk) out.push(noMilk ? [-5, null] : milk.size > 0 || style.has("plant_milk") ? [0.5, null] : [0, null]);
  }

  const foods = get("food");
  const pairing = get("pairing");
  if (item.group === "food" && item.food) {
    const label: TastePickReason = item.food === "bowl" ? "light" : item.sweet ? "sweet" : "savoury";
    if (foods.has("just_coffee") || (foods.size === 0 && pairing.has("just_coffee"))) out.push([-6, null]);
    else if (foods.size > 0) out.push(foods.has(item.food) ? [4, label] : [-3, null]);
    else if (pairing.has("sweet") && item.sweet) out.push([3, "sweet"]);
    else if (pairing.has("savoury") && item.savoury) out.push([3, "savoury"]);
  }

  const profile = get("profile");
  const flavour = get("flavour");
  if (item.profile && profile.has(item.profile)) out.push([3, `profile_${item.profile}`]);
  else if (item.profile && flavour.has("classic") && item.profile === "paz") out.push([2, "profile_paz"]);
  else if (item.profile && flavour.has("fruity") && (item.profile === "libre" || item.profile === "punk")) out.push([2, `profile_${item.profile}`]);
  if (item.fresh && (profile.has("surprise") || flavour.has("surprise"))) out.push([2, "new"]);

  const moments = get("moment");
  if (item.slots.includes(slot)) {
    if (slot !== "evening" && moments.has(slot)) out.push([2, slot]);
    else out.push([1, null]);
    // made for this hour (eggs in the morning, a bowl at midday): a little more than what suits any hour
    if (item.slots.length <= 2) out.push([1, null]);
  } else {
    out.push([-1, null]);
  }

  const brew = get("home_brew");
  if (item.group === "home") {
    if (brew.has("none")) out.push([-5, null]);
    else if (brew.size > 0) {
      const match = BREW_ORDER.find((method) => brew.has(method) && item.brew?.includes(method));
      out.push(match ? [4, `home_${match}`] : [-2, null]);
    } else out.push([-1, null]);
  }

  const interests = get("interests");
  if (item.fresh && interests.has("releases")) out.push([2, "new"]);
  else if (item.fresh && interests.has("tastings")) out.push([1, "new"]);

  return out;
}

function judge(item: TasteItem, sets: Map<TasteQuestion, Set<string>>, slot: DaySlot): TastePick | null {
  const parts = contributions(item, sets, slot);
  const score = parts.reduce((sum, [points]) => sum + points, 0);
  let best: Contribution | null = null;
  for (const part of parts) {
    if (part[1] !== null && part[0] > 0 && (best === null || part[0] > best[0])) best = part;
  }
  if (score <= 0 || best === null || best[1] === null) return null;
  return { itemId: item.id, reason: best[1], score };
}

/** One line's score and reason, or null when nothing in the answers speaks for it. */
export function scoreItem(item: TasteItem, answers: readonly TasteAnswerLike[], slot: DaySlot): TastePick | null {
  return judge(item, answerSets(answers), slot);
}

/** At most this many of one kind of drink, or of one kind of food, so the row reads as a menu. */
const PER_KIND = 2;
/** At most one bag or format: they are for home, not for now. */
const HOME_MAX = 1;

/** The order the row deals the groups in: two drinks for each plate, the bag fourth. */
const DEAL: ("drink" | "food" | "home")[] = ["drink", "food", "drink", "home", "drink", "food", "drink", "food"];

/**
 * The member's picks for this part of the day: every line scored, the best kept with a little
 * variety (two of a kind at most, one bag at most), then dealt drink, food, drink, bag… so the
 * first three already read like a visit. Empty when there are no answers or nothing scores.
 */
export function rankTastePicks(answers: readonly TasteAnswerLike[], slot: DaySlot, limit = 8, items: readonly TasteItem[] = TASTE_ITEMS): TastePick[] {
  if (answers.length === 0 || limit <= 0) return [];
  const sets = answerSets(answers);
  const scored: { pick: TastePick; item: TasteItem; index: number }[] = [];
  items.forEach((item, index) => {
    const pick = judge(item, sets, slot);
    if (pick) scored.push({ pick, item, index });
  });
  scored.sort((a, b) => b.pick.score - a.pick.score || a.index - b.index);

  const kinds = new Map<string, number>();
  const queues: Record<"drink" | "food" | "home", TastePick[]> = { drink: [], food: [], home: [] };
  for (const { pick, item } of scored) {
    const kind = item.group === "home" ? "home" : `${item.group}:${item.drink ?? item.food}`;
    const cap = item.group === "home" ? HOME_MAX : PER_KIND;
    const used = kinds.get(kind) ?? 0;
    if (used >= cap) continue;
    kinds.set(kind, used + 1);
    queues[item.group].push(pick);
  }

  const out: TastePick[] = [];
  let turn = 0;
  while (out.length < limit && (queues.drink.length || queues.food.length || queues.home.length)) {
    const group = DEAL[turn % DEAL.length]!;
    turn += 1;
    const next = queues[group].shift();
    if (next) out.push(next);
  }
  return out;
}

/**
 * The name of each line as the Colombian menu prints it (Spanish), for the AI layer's catalogue
 * and the admin's Insights: the API does not hold the menu (`web/src/core/colombia-menu.ts`), so
 * the 58 lines the engine knows carry their names here. Kept in step by `test` in the web
 * (`core/taste.test.ts`): every id here is an item of the Bogotá catalogue.
 */
export const TASTE_ITEM_NAMES: Readonly<Record<string, string>> = {
  "co-cappuccino": "Cappuccino",
  "co-flat-white": "Flat White",
  "co-latte": "Latte",
  "co-flat-white-so": "Flat White · Single Origin",
  "co-mocaccino": "Mocaccino",
  "co-espresso": "Espresso",
  "co-espresso-so": "Espresso · Single Origin",
  "co-americano": "Americano",
  "co-macchiato": "Macchiato",
  "co-filtrado-paz-1-taza": "Filtrado PAZ · 1 taza",
  "co-filtrado-libre-1-taza": "Filtrado LIBRE · 1 taza",
  "co-filtrado-rock-1-taza": "Filtrado ROCK · 1 taza",
  "co-filtrado-punk-1-taza": "Filtrado PUNK · 1 taza",
  "co-filtrado-competition": "Filtrado COMPETITION",
  "co-iced-latte": "Iced Latte",
  "co-cold-brew-en-lata": "Cold Brew en lata",
  "co-pistacho-crush": "Pistacho Crush",
  "co-berry-cloud": "Berry Cloud",
  "co-iced-cappuccino": "Iced Cappuccino",
  "co-maracuya-sun": "Maracuyá Sun",
  "co-esencia": "Esencia",
  "co-bruma": "Bruma",
  "co-affogato": "Affogato",
  "co-matcha-latte": "Matcha Latte",
  "co-matcha-bloom": "Matcha Bloom",
  "co-chai-tradicional": "Chai tradicional",
  "co-golden-milk": "Chai golden milk",
  "co-chocolate": "Chocolate",
  "co-croissant-almendra": "Croissant de almendra",
  "co-croissant-sencillo": "Croissant sencillo",
  "co-mini-pandebonos": "Mini pandebonos",
  "co-croissant-pistacho": "Croissant de pistacho",
  "co-arepa-de-queso": "Arepa de queso",
  "co-torta-de-zanahoria": "Torta de zanahoria",
  "co-cheesecake-de-arequipe": "Cheesecake de arequipe",
  "co-brownie": "Brownie",
  "co-volcan-de-chocolate": "Volcán de chocolate",
  "co-galleta-chips-de-chocolate": "Galleta de chips de chocolate",
  "co-huevos-turcos": "Huevos turcos",
  "co-huevos-gratinados": "Huevos gratinados",
  "co-huevos-tomatillos-verdes": "Huevos tomatillos verdes",
  "co-tostada-aguacate": "Tostada de aguacate",
  "co-tostada-salmon": "Tostada de salmón",
  "co-sandwich-pollo": "Sándwich de pollo",
  "co-sandwich-de-croissant": "Sándwich de croissant",
  "co-french-toast": "French Toast",
  "co-parfait-de-frutos-rojos": "Parfait de frutos rojos",
  "co-bowl-de-granola": "Bowl de granola",
  "co-bowl-vegetariano": "Bowl vegetariano",
  "co-chia-pudding": "Chia Pudding",
  "co-bowl-pollo": "Bowl de pollo",
  "co-paz-340-g": "PAZ · 340 g",
  "co-libre-340-g": "LIBRE · 340 g",
  "co-rock-340-g": "ROCK · 340 g",
  "co-punk": "PUNK",
  "co-impacto": "IMPACTO",
  "co-capsulas": "Cápsulas",
  "co-drip-coffee": "Drip Coffee",
};

const TASTE_IDS: ReadonlySet<string> = new Set(TASTE_ITEMS.map((item) => item.id));

/**
 * The line of `TASTE_ITEMS` an item id of the menu belongs to, or null. Ids of the menu add the
 * size or blend to the product (`co-latte-12-oz`, `co-filtrado-paz-2-tazas`); the engine knows one
 * line per product. Exact id first, then the id without its last parts, then the first known line
 * of the same named product (`co-filtrado-paz-2-tazas` → `co-filtrado-paz-1-taza`).
 */
export function tasteLineOf(itemId: string): string | null {
  if (TASTE_IDS.has(itemId)) return itemId;
  const parts = itemId.split("-");
  for (let end = parts.length - 1; end >= 2; end -= 1) {
    const base = parts.slice(0, end).join("-");
    if (TASTE_IDS.has(base)) return base;
    // a sibling only under a named product (three parts or more): «co-croissant» is a chapter, not a product
    const sibling = end >= 3 ? TASTE_ITEMS.find((item) => item.id.startsWith(`${base}-`)) : undefined;
    if (sibling) return sibling.id;
  }
  return null;
}

/** The name of a line or item id of the menu, when the engine knows it. */
export function tasteNameOf(itemId: string): string | null {
  const line = tasteLineOf(itemId);
  return line ? (TASTE_ITEM_NAMES[line] ?? null) : null;
}
