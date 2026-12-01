import { describe, expect, it } from "vitest";

import { itemById, pointsForItem } from "@/src/data/menu";
import { ticketPoints } from "@/src/data/rules";

import { orderTotal } from "./account";
import { catalogFor } from "./catalog";
import { estimatedCerezas } from "./earn";
import "./colombia";

/** What the loyalty app adds to the Colombian menu: the cerezas of a line, and a line found by its id. */
describe("the Colombian menu in the house account", () => {
  it("earns one cereza per COP 1.000, and double on a bag of beans", () => {
    const paz = itemById("co-paz-340-g")!;
    expect(paz.category).toBe("co-coffee");
    expect(pointsForItem(paz)).toBe(Math.floor(paz.price / 1000) * 2);
    // the server's reading of the same bag, rung up alone and declared as beans: the same cerezas
    expect(pointsForItem(paz)).toBe(ticketPoints({ amountCop: paz.price, grainAmountCop: paz.price }).total);
    const cappuccino = itemById("co-cappuccino")!;
    expect(pointsForItem(cappuccino)).toBe(Math.floor(cappuccino.price / 1000));
  });

  it("promises the double on beans only while the counter counts it (grain_at_counter)", () => {
    const paz = itemById("co-paz-340-g")!;
    const cappuccino = itemById("co-cappuccino")!;
    expect(estimatedCerezas(paz, false)).toBe(Math.floor(paz.price / 1000));
    expect(estimatedCerezas(paz, true)).toBe(Math.floor(paz.price / 1000) * 2);
    // what the server gives a bag rung up without declaring the beans
    expect(estimatedCerezas(paz, false)).toBe(ticketPoints({ amountCop: paz.price }).total);
    expect(estimatedCerezas(cappuccino, false)).toBe(estimatedCerezas(cappuccino, true));
  });

  it("adds up an order of the new menu's lines", () => {
    const filter = itemById("co-filtrado-paz-2-tazas")!;
    const bag = itemById("co-paz-340-g")!;
    const total = orderTotal([{ itemId: filter.id, quantity: 2 }, { itemId: bag.id, quantity: 1 }]);
    expect(total.price).toBe(filter.price * 2 + bag.price);
    expect(total.points).toBe(pointsForItem(filter) * 2 + pointsForItem(bag));
    expect(total.count).toBe(3);
  });

  it("finds a line of the new menu and of the base catalog by its id", () => {
    expect(itemById("co-filtrado-paz-2-tazas")?.price).toBe(catalogFor("bogota").items.find((item) => item.id === "co-filtrado-paz-2-tazas")?.price);
    expect(itemById("cap-blend")?.name).toBeTruthy();
    expect(itemById("nothing-here")).toBeUndefined();
  });
});
