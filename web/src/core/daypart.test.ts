import type { MenuItem } from "@/src/data/menu";
import { describe, expect, it } from "vitest";

import { catalogFor } from "./catalog";
import "./colombia";
import { DAYPART_PICKS, DAYPARTS, daypartOf, picksFor, resolveItems, WEEKEND_PICKS } from "./daypart";

describe("daypartOf: the moment of the day", () => {
  it("splits the day in five moments", () => {
    expect([5, 9, 10, 11, 12, 14, 15, 17, 18, 23, 0, 4].map(daypartOf)).toEqual([
      "breakfast",
      "breakfast",
      "midMorning",
      "midMorning",
      "lunch",
      "lunch",
      "midAfternoon",
      "midAfternoon",
      "evening",
      "evening",
      "evening",
      "evening",
    ]);
  });
});

describe("resolveItems: the suggestions on the menu of the city", () => {
  it("finds an exact line or the first line of a product, and drops what is missing", () => {
    const items = [{ id: "co-latte" }, { id: "co-bowl-pollo-grande" }, { id: "co-bowl-pollo-mediano" }] as MenuItem[];
    expect(resolveItems(["co-latte", "co-bowl-pollo", "co-nothing", "co-latte"], items).map((item) => item.id)).toEqual(["co-latte", "co-bowl-pollo-grande"]);
  });

  it("every moment has at least six suggestions on the Bogotá menu, every id on it", () => {
    const catalog = catalogFor("bogota");
    for (const part of DAYPARTS) {
      const ids = DAYPART_PICKS[part];
      expect(resolveItems(ids, catalog.items).length, part).toBe(ids.length);
      expect(ids.length, part).toBeGreaterThanOrEqual(6);
    }
    for (const [part, ids] of Object.entries(WEEKEND_PICKS)) expect(resolveItems(ids, catalog.items).length, `weekend ${part}`).toBe(ids.length);
  });

  it("the weekend morning is a brunch; the rest of the weekend, and every weekday, is the usual", () => {
    expect(picksFor("breakfast", 6)).toBe(WEEKEND_PICKS.breakfast);
    expect(picksFor("breakfast", 0)).toBe(WEEKEND_PICKS.breakfast);
    expect(picksFor("breakfast", 3)).toBe(DAYPART_PICKS.breakfast);
    expect(picksFor("lunch", 6)).toBe(DAYPART_PICKS.lunch);
  });
});
