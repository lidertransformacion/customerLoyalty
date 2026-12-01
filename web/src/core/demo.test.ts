import { itemById } from "@/src/data/menu";
import { describe, expect, it } from "vitest";

import { EMPTY_DEMO, EMPTY_DRAFT, orderTotal, type Action, type Clock, type Demo, type Draft } from "./account";
import type { Courtesy } from "./courtesy";
import { isDemoAction, reduceDemo } from "./demo";

const FIXED = new Date("2026-11-30T10:00:00-05:00");
const clock: Clock = { now: () => new Date(FIXED), random: () => 0.5 };

const ORDER: Draft = { version: 1, table: "7", order: [{ itemId: "croix", quantity: 2 }, { itemId: "paz-340", quantity: 1 }] };

describe("the simulated flows of the trial version (development builds only)", () => {
  it("knows which actions are simulated and which belong to the real app", () => {
    const simulated: Action[] = [
      { type: "topUp", amount: 20000, method: "register", reference: "CAJA-1" },
      { type: "postOrder", mode: "pickup" },
      { type: "clearLastOrder" },
      { type: "claimCourtesy", courtesy: { id: "first:zona-g", kind: "firstVisit", storeId: "zona-g", at: FIXED.toISOString(), claimed: false } },
    ];
    for (const action of simulated) expect(isDemoAction(action)).toBe(true);
    const real: Action[] = [
      { type: "addToTable", itemId: "croix" },
      { type: "removeFromTable", itemId: "croix" },
      { type: "setTable", table: "4" },
      { type: "chooseStore", storeId: "zona-g" },
    ];
    for (const action of real) expect(isDemoAction(action)).toBe(false);
  });

  it("a pretend top-up raises the pretend balance and says it charged nothing", () => {
    const result = reduceDemo(EMPTY_DEMO, EMPTY_DRAFT, "calle-93", { type: "topUp", amount: 50000, method: "pse", bank: "Nequi", reference: "PSE-ABC123" }, clock);
    expect(result.demo.balance).toBe(50000);
    expect(result.demo.walletMovements).toHaveLength(1);
    expect(result.demo.walletMovements[0]).toMatchObject({ amount: 50000, reference: "PSE-ABC123", label: "Recarga PSE · Nequi" });
    expect(result.effect.note).toContain("simulación");
  });

  it("ignores a top-up that is not an amount", () => {
    for (const amount of [0, -5, Number.NaN]) {
      expect(reduceDemo(EMPTY_DEMO, EMPTY_DRAFT, "calle-93", { type: "topUp", amount, method: "register", reference: "x" }, clock).demo).toBe(EMPTY_DEMO);
    }
  });

  it("a pretend order leaves a receipt with an estimate, empties the list and touches nothing else", () => {
    const result = reduceDemo(EMPTY_DEMO, ORDER, "zona-g", { type: "postOrder", mode: "table" }, clock);
    expect(result.draft).toEqual({ version: 1, table: "7", order: [] });
    expect(result.demo.lastOrder).toMatchObject({ mode: "table", table: "7", storeId: "zona-g", lines: ORDER.order, points: orderTotal(ORDER.order).points, paidWith: "register" });
    expect(result.demo.lastOrder?.code).toMatch(/^P-[A-HJ-NP-Z2-9]{4}$/);
    expect(result.demo.balance).toBe(0);
  });

  it("an empty order is refused with a warning", () => {
    const result = reduceDemo(EMPTY_DEMO, EMPTY_DRAFT, "zona-g", { type: "postOrder", mode: "pickup" }, clock);
    expect(result.effect).toEqual({ note: "La mesa está vacía.", warn: true });
    expect(result.demo).toBe(EMPTY_DEMO);
  });

  it("paying with the pretend balance needs enough of it, and takes the price when there is", () => {
    const price = orderTotal(ORDER.order).price;
    const poor = reduceDemo({ balance: price - 1, walletMovements: [] }, ORDER, "zona-g", { type: "postOrder", mode: "pickup", payWith: "balance" }, clock);
    expect(poor.effect.warn).toBe(true);
    expect(poor.draft).toBe(ORDER);

    const rich = reduceDemo({ balance: price + 1000, walletMovements: [] }, ORDER, "zona-g", { type: "postOrder", mode: "pickup", payWith: "balance" }, clock);
    expect(rich.demo.balance).toBe(1000);
    expect(rich.demo.walletMovements[0]?.amount).toBe(-price);
    expect(rich.demo.lastOrder?.paidWith).toBe("balance");
  });

  it("clearing the receipt keeps the pretend balance", () => {
    const withOrder: Demo = reduceDemo({ balance: 9000, walletMovements: [] }, ORDER, "zona-g", { type: "postOrder", mode: "pickup" }, clock).demo;
    const cleared = reduceDemo(withOrder, EMPTY_DRAFT, "zona-g", { type: "clearLastOrder" }, clock).demo;
    expect(cleared.lastOrder).toBeUndefined();
    expect(cleared.balance).toBe(9000);
  });

  it("a courtesy is only said: it writes nothing and adds nothing", () => {
    const courtesy: Courtesy = { id: "first:zona-g", kind: "firstVisit", storeId: "zona-g", at: FIXED.toISOString(), claimed: false };
    const result = reduceDemo(EMPTY_DEMO, EMPTY_DRAFT, "zona-g", { type: "claimCourtesy", courtesy }, clock);
    expect(result.demo).toBe(EMPTY_DEMO);
    expect(result.effect.celebrate).toBe(true);
    expect(result.effect.note).toContain("Primera vez en Zona G");
  });

  it("has no way to hold or change a cereza, a stamp or a level", () => {
    const result = reduceDemo(EMPTY_DEMO, ORDER, "zona-g", { type: "postOrder", mode: "pickup" }, clock);
    const keys = [...Object.keys(result.demo), ...Object.keys(result.draft)];
    for (const forbidden of ["points", "cerezas", "stamps", "stampLog", "level", "movements"]) expect(keys).not.toContain(forbidden);
    // the fixtures exist, so the estimate above is a real number and not zero by accident
    expect(itemById("croix")).toBeDefined();
    expect(result.demo.lastOrder?.points).toBeGreaterThan(0);
  });
});
