import { describe, expect, it } from "vitest";

import type { StoreView } from "@/src/contract/api";
import { registerItems } from "@/src/data/menu";

import { buildOrder, canCancel, cleanNote, openOrders, orderStore, splitName, stageOf, statusSteps, tableNumber } from "./orders";

registerItems([
  { id: "co-latte-12-oz", name: "Latte · 12 oz", category: "co-espresso", price: 12_900, description: "", vegan: false, nuts: false, extra: false },
  { id: "co-croissant", name: "Croissant", category: "co-bakery", price: 9_500, description: "", vegan: false, nuts: false, extra: false },
]);

const PILOT: StoreView[] = [
  { id: "zona-g", name: "Zona G", city: "Bogotá", pilot: true },
  { id: "calle-93", name: "Calle 93", city: "Bogotá", pilot: true },
];

describe("what the phone sends", () => {
  it("splits the size off the menu's name", () => {
    expect(splitName("Latte · 12 oz")).toEqual({ name: "Latte", size: "12 oz" });
    expect(splitName("Croissant")).toEqual({ name: "Croissant", size: null });
  });

  it("reads a table number and a note the way the server will", () => {
    expect(tableNumber("4")).toBe(4);
    expect(tableNumber(" 12 ")).toBe(12);
    expect(tableNumber("")).toBeNull();
    expect(tableNumber("0")).toBeNull();
    expect(tableNumber("1000")).toBeNull();
    expect(cleanNote("  sin   azúcar ")).toBe("sin azúcar");
    expect(cleanNote("   ")).toBeNull();
    expect(cleanNote("x".repeat(200))?.length).toBe(80);
  });

  it("builds two lines for table 4 from the registered menu, with the note and the Spanish names", () => {
    const built = buildOrder({ storeId: "calle-93", mode: "table", table: "4", lines: [{ itemId: "co-latte-12-oz", quantity: 1 }, { itemId: "co-croissant", quantity: 2 }, { itemId: "gone", quantity: 1 }], notes: { "co-latte-12-oz": "leche de avena" } });
    expect(built).toEqual({
      ok: true,
      request: {
        storeId: "calle-93",
        mode: "table",
        table: 4,
        lines: [
          { itemId: "co-latte-12-oz", name: "Latte", size: "12 oz", quantity: 1, unitPriceCop: 12_900, note: "leche de avena" },
          { itemId: "co-croissant", name: "Croissant", size: null, quantity: 2, unitPriceCop: 9_500, note: null },
        ],
      },
    });
  });

  it("says why it cannot send: no table, nothing on it, no store", () => {
    const lines = [{ itemId: "co-croissant", quantity: 1 }];
    expect(buildOrder({ storeId: "calle-93", mode: "table", table: "", lines, notes: {} })).toEqual({ ok: false, reason: "table" });
    expect(buildOrder({ storeId: "calle-93", mode: "pickup", table: "", lines: [], notes: {} })).toEqual({ ok: false, reason: "empty" });
    expect(buildOrder({ storeId: null, mode: "pickup", table: "", lines, notes: {} })).toEqual({ ok: false, reason: "store" });
    const pickup = buildOrder({ storeId: "calle-93", mode: "pickup", table: "7", lines, notes: {} });
    expect(pickup.ok && pickup.request.table).toBeNull();
  });

  it("«Pide y recoge»: to go needs a pickup time the server takes, and sends no table", () => {
    const lines = [{ itemId: "co-croissant", quantity: 1 }];
    expect(buildOrder({ storeId: "calle-93", mode: "togo", table: "4", lines, notes: {} })).toEqual({ ok: false, reason: "pickup_time" });
    expect(buildOrder({ storeId: "calle-93", mode: "togo", table: "", lines, notes: {}, pickupInMinutes: 25 })).toEqual({ ok: false, reason: "pickup_time" });
    const togo = buildOrder({ storeId: "calle-93", mode: "togo", table: "4", lines, notes: {}, pickupInMinutes: 30 });
    expect(togo.ok && togo.request).toMatchObject({ mode: "togo", table: null, pickupInMinutes: 30 });
    // the other modes never carry a pickup time
    const table = buildOrder({ storeId: "calle-93", mode: "table", table: "4", lines, notes: {}, pickupInMinutes: 30 });
    expect(table.ok && "pickupInMinutes" in table.request).toBe(false);
  });
});

describe("the store", () => {
  it("chosen here, else the table's QR, else where the phone is, else home, else the first pilot store", () => {
    expect(orderStore(PILOT, { chosen: "zona-g", visit: "calle-93" })).toBe("zona-g");
    expect(orderStore(PILOT, { visit: "calle-93", home: "zona-g" })).toBe("calle-93");
    expect(orderStore(PILOT, { visit: "usaquen", nearby: "calle-93", home: "zona-g" })).toBe("calle-93");
    expect(orderStore(PILOT, { home: "calle-85" })).toBe("zona-g");
    expect(orderStore([], { home: "calle-93" })).toBeNull();
  });
});

describe("the status", () => {
  it("Recibido then Entregado, or Recibido then Anulado", () => {
    expect(statusSteps("received")).toEqual([{ key: "received", done: true }, { key: "delivered", done: false }]);
    expect(statusSteps("delivered").every((step) => step.done)).toBe(true);
    expect(statusSteps("cancelled").map((step) => step.key)).toEqual(["received", "cancelled"]);
  });

  it("schema 21: the stage follows the bar's «Empezar», and only an unstarted order can be called off", () => {
    expect(stageOf({ status: "received", acceptedAt: null })).toBe("received");
    expect(stageOf({ status: "received", acceptedAt: "2026-11-30T15:03:00.000Z" })).toBe("preparing");
    expect(stageOf({ status: "delivered", acceptedAt: null })).toBe("ready");
    expect(stageOf({ status: "cancelled", acceptedAt: "2026-11-30T15:03:00.000Z" })).toBe("cancelled");
    expect(canCancel({ status: "received", acceptedAt: null })).toBe(true);
    expect(canCancel({ status: "received", acceptedAt: "2026-11-30T15:03:00.000Z" })).toBe(false);
    expect(canCancel({ status: "delivered", acceptedAt: null })).toBe(false);
  });

  it("lists the open ones, oldest first", () => {
    const base = { storeId: "calle-93", storeName: "Calle 93", businessDate: "2026-11-30", mode: "pickup" as const, table: null, pickupAt: null, acceptedAt: null, lines: [], totalCop: 0, payment: "till" as const, paymentStatus: "none" as const, deliveredAt: null, cancelledAt: null, cancelReason: null };
    const orders = [
      { ...base, id: "b", code: "A-2", status: "received" as const, createdAt: "2026-11-30T15:02:00.000Z" },
      { ...base, id: "a", code: "A-1", status: "received" as const, createdAt: "2026-11-30T15:01:00.000Z" },
      { ...base, id: "c", code: "A-3", status: "delivered" as const, createdAt: "2026-11-30T15:00:00.000Z" },
    ];
    expect(openOrders(orders).map((order) => order.id)).toEqual(["a", "b"]);
  });
});
