import type { HomePick } from "@/src/contract/api";
import type { MenuItem } from "@/src/data/menu";

import { CHILE_PACKS, photoSpec } from "./photos";
import type { QuizQuestion } from "./taste-quiz";

/**
 * The photographs of «Déjanos conocerte»: real menu photographs (the Colombian studio set, on
 * white) for the drinks, the plates and the home methods, and the real bags for the profiles.
 */
const PHOTO_OF: Partial<Record<QuizQuestion, Record<string, string>>> = {
  drink: {
    espresso: "co-p-espresso",
    with_milk: "co-p-cappuccino",
    filter: "co-p-filtrado-paz-v2",
    cold: "co-p-iced-latte",
    no_coffee: "co-p-matcha-latte",
  },
  food: {
    pastry: "co-p-croissant-almendra",
    cake: "co-p-torta-de-zanahoria",
    eggs: "co-p-huevos-turcos",
    toast: "co-p-tostada-aguacate",
    bowl: "co-p-parfait-de-frutos-rojos",
    just_coffee: "co-p-americano",
  },
  home_brew: {
    pour_over: "co-p-filtrado-rock-v2",
    french_press: "/products/kit-prensa-1.webp",
    moka_espresso: "co-p-macchiato",
    capsules: "co-p-capsulas",
    none: "co-p-latte",
  },
};

const BAG_OF: Record<string, string | undefined> = {
  paz: CHILE_PACKS.PAZ,
  libre: CHILE_PACKS.LIBRE,
  rock: CHILE_PACKS.ROCK,
  punk: CHILE_PACKS.PUNK,
};

/** The picture of one answer, or null for a chip without one. */
export function answerImage(question: QuizQuestion, answer: string): string | null {
  if (question === "profile") return BAG_OF[answer] ?? null;
  const key = PHOTO_OF[question]?.[answer];
  if (!key) return null;
  return key.startsWith("/") ? key : photoSpec(key).src;
}

/** Every picture the quiz shows, to warm the cache while the first step is read. */
export function quizImages(): string[] {
  const out: string[] = [];
  for (const [question, answers] of Object.entries(PHOTO_OF) as [QuizQuestion, Record<string, string>][]) {
    for (const answer of Object.keys(answers)) {
      const src = answerImage(question, answer);
      if (src) out.push(src);
    }
  }
  for (const src of Object.values(BAG_OF)) if (src) out.push(src);
  return out;
}

/** A pick with its line of the menu; picks whose line the catalogue does not have are left out. */
export function resolvePicks(picks: readonly HomePick[], items: readonly MenuItem[]): { pick: HomePick; item: MenuItem }[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return picks.flatMap((pick) => {
    const item = byId.get(pick.itemId);
    return item ? [{ pick, item }] : [];
  });
}

/** The ids of the lines the member's picks chose, for the «Para ti» mark of the menu. */
export function pickedIds(picks: readonly HomePick[]): Set<string> {
  return new Set(picks.map((pick) => pick.itemId));
}
