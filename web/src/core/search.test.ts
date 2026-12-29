import { describe, expect, it } from "vitest";

import { catalogFor, translateCatalog } from "./catalog";
import { groupsOf } from "./chile";
import "./colombia";
import { searchGroups } from "./search";

/*
 * The search of the Colombian menu (Bogotá). On the menuColombia branch this file searches the
 * Santiago menu; the loyalty app serves Colombia only, so it reads the same intents here.
 */
const bogota = catalogFor("bogota");
const all = bogota.categories.flatMap((category) => groupsOf(bogota, category.id));
const ids = (query: string, groups = all) => searchGroups(groups, query).map((group) => group.id);
const chapters = (query: string) => new Set(searchGroups(all, query).map((group) => group.chapterId));

describe("searchGroups", () => {
  it("is empty for nothing", () => {
    expect(ids("")).toEqual([]);
    expect(ids("   ")).toEqual([]);
  });

  it("finds a product by its name, exact first, then by a start of a word, ignoring accents", () => {
    expect(ids("cappuccino")[0]).toBe("co-cappuccino");
    expect(ids("cappu")).toContain("co-cappuccino");
    // one slip is forgiven (QA 28-Dec): a letter dropped, added, changed or two swapped
    expect(ids("capuccino")).toContain("co-cappuccino");
    expect(ids("cappucino")).toContain("co-cappuccino");
    expect(ids("cappucicno")).toContain("co-cappuccino");
    expect(ids("cappuccinos")).toContain("co-cappuccino");
    expect(ids("salmón")).toEqual(expect.arrayContaining(["co-tostada-salmon", "co-bowl-salmon"]));
    expect(ids("salmon")).toEqual(ids("salmón"));
  });

  it("reads breakfast as the eggs, the parfaits, the bakery and the toasts", () => {
    const found = chapters("desayunos");
    expect(found).toEqual(new Set(["co-eggs", "co-parfait", "co-bakery", "co-toast"]));
    expect(chapters("algo para el desayuno")).toEqual(found);
  });

  it("reads sweet and savoury", () => {
    expect(ids("postre")).toEqual(expect.arrayContaining(["co-brownie", "co-volcan-de-chocolate", "co-galleta-brownie"]));
    expect(ids("salado")).toEqual(expect.arrayContaining(["co-sandwich-pollo", "co-bowl-salmon", "co-huevos-turcos"]));
    expect(ids("salado")).not.toContain("co-brownie");
  });

  it("reads what to take home", () => {
    expect(chapters("para llevar")).toEqual(new Set(["co-coffee", "co-formats"]));
    expect(ids("cápsulas")[0]).toBe("co-capsulas");
  });

  it("narrows with every word", () => {
    expect(ids("vegetariano frio").length).toBeGreaterThan(0);
  });

  it("answers in English on the English menu", () => {
    const english = translateCatalog(bogota, "en");
    const groups = english.categories.flatMap((category) => groupsOf(english, category.id));
    expect(new Set(searchGroups(groups, "breakfast").map((group) => group.chapterId))).toEqual(new Set(["co-eggs", "co-parfait", "co-bakery", "co-toast"]));
    expect(ids("iced", groups)).toEqual(["co-iced-cappuccino", "co-iced-latte"]);
    expect(ids("avocado", groups)).toContain("co-tostada-aguacate");
  });
});
