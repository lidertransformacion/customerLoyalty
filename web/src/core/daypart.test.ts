import type { MenuItem } from "@/src/data/menu";
import { describe, expect, it } from "vitest";

import { catalogFor } from "./catalog";
import "./colombia";
import { DAYPART_PICKS, DAYPARTS, daypartOf, resolveItems } from "./daypart";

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

  it("every moment has at least four suggestions on the Bogotá menu", () => {
    const catalog = catalogFor("bogota");
    for (const part of DAYPARTS) expect(resolveItems(DAYPART_PICKS[part], catalog.items).length, part).toBeGreaterThanOrEqual(4);
  });
});
