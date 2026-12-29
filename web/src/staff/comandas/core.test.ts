import { describe, expect, it } from "vitest";

import type { BoardOrderView } from "@/src/contract/api";

import { clockSkew, deliveredOrders, isFresh, isLate, makeByOf, minutesWaiting, newArrivals, ordersToPrint, pendingOrders, pickupText, readDevicePrinter, searchOrders, ticketLines, whereText, type TicketLabels } from "./core";

function order(over: Partial<BoardOrderView>): BoardOrderView {
  return {
    id: "o1",
    code: "A-1",
    storeId: "calle-93",
    businessDate: "2026-11-30",
    mode: "table",
    table: 4,
    pickupAt: null,
    status: "received",
    acceptedAt: null,
    lines: [
      { itemId: "co-latte-12-oz", name: "Latte", size: "12 oz", quantity: 1, unitPriceCop: 12_900, note: "leche de avena" },
      { itemId: "co-croissant", name: "Croissant", size: null, quantity: 2, unitPriceCop: 9_500, note: null },
    ],
    totalCop: 31_900,
    payment: "till",
    paymentStatus: "none",
    createdAt: "2026-11-30T15:00:00.000Z",
    deliveredAt: null,
    cancelledAt: null,
    memberFirstName: "Valentina",
    cancelReason: null,
    printedAt: null,
    printCount: 0,
    updatedAt: "2026-11-30T15:00:00.000Z",
    ...over,
  };
}

const LABELS: TicketLabels = {
  house: "LIBERTARIO COFFEE ROASTERS",
  store: "Calle 93",
  fromApp: "Pedido desde la app",
  table: (table) => `Mesa ${table}`,
  pickup: "Para recoger",
  togo: "PARA LLEVAR",
  pickupAt: (hour) => `Recoge ${hour}`,
  total: "Total carta",
  payAtTill: "Se paga en caja",
  paidByCard: "Pagado con tarjeta",
  reprint: "— Reimpresión —",
  money: (cop) => `$${cop}`,
};

describe("the lists", () => {
  it("new ones oldest first; delivered ones latest first", () => {
    const orders = [
      order({ id: "b", createdAt: "2026-11-30T15:05:00.000Z" }),
      order({ id: "a", createdAt: "2026-11-30T15:01:00.000Z" }),
      order({ id: "d1", status: "delivered", deliveredAt: "2026-11-30T15:10:00.000Z" }),
      order({ id: "d2", status: "delivered", deliveredAt: "2026-11-30T15:20:00.000Z" }),
      order({ id: "x", status: "cancelled", cancelledAt: "2026-11-30T15:20:00.000Z", cancelReason: "mistake" }),
    ];
    expect(pendingOrders(orders).map((o) => o.id)).toEqual(["a", "b"]);
    expect(deliveredOrders(orders).map((o) => o.id)).toEqual(["d2", "d1"]);
  });

  it("«Pide y recoge»: a togo order is made by its pickup time minus the lead; the other modes keep oldest first", () => {
    // pickup times in Bogotá: 10:20 (made from 10:10), 10:45 (from 10:35), 10:12 (from 10:02)
    const orders = [
      order({ id: "walk-1001", code: "A-1", mode: "pickup", table: null, createdAt: "2026-11-30T15:01:00.000Z" }),
      order({ id: "togo-late", code: "A-2", mode: "togo", table: null, createdAt: "2026-11-30T15:02:00.000Z", pickupAt: "2026-11-30T15:45:00.000Z" }),
      order({ id: "togo-soon", code: "A-3", mode: "togo", table: null, createdAt: "2026-11-30T15:03:00.000Z", pickupAt: "2026-11-30T15:20:00.000Z" }),
      order({ id: "togo-asap", code: "A-4", mode: "togo", table: null, createdAt: "2026-11-30T15:02:00.000Z", pickupAt: "2026-11-30T15:12:00.000Z" }),
      order({ id: "table-1005", code: "A-5", mode: "table", table: 2, createdAt: "2026-11-30T15:05:00.000Z" }),
      order({ id: "table-1030", code: "A-6", mode: "table", table: 3, createdAt: "2026-11-30T15:30:00.000Z" }),
    ];
    expect(pendingOrders(orders).map((o) => o.id)).toEqual(["walk-1001", "togo-asap", "table-1005", "togo-soon", "table-1030", "togo-late"]);
    // the togo ones among themselves: due soonest first, whatever order they arrived in
    expect(pendingOrders(orders.filter((o) => o.mode === "togo")).map((o) => o.id)).toEqual(["togo-asap", "togo-soon", "togo-late"]);
    // the shortest choice ranks like a walk-in sent at the same moment
    expect(makeByOf(orders[3]!)).toBe(Date.parse("2026-11-30T15:02:00.000Z"));
    expect(makeByOf(orders[0]!)).toBe(Date.parse(orders[0]!.createdAt));
    // and auto-printing follows the same line
    expect(ordersToPrint(orders, new Set()).map((o) => o.id)[1]).toBe("togo-asap");
  });

  it("a togo ticket is late once its pickup time comes, not after ten minutes", () => {
    const togo = order({ mode: "togo", table: null, createdAt: "2026-11-30T15:00:00.000Z", pickupAt: "2026-11-30T15:45:00.000Z" });
    expect(isLate(togo, new Date("2026-11-30T15:30:00.000Z"))).toBe(false);
    expect(isLate(togo, new Date("2026-11-30T15:45:00.000Z"))).toBe(true);
    expect(isLate(order({}), new Date("2026-11-30T15:10:00.000Z"))).toBe(true);
    expect(isLate(order({}), new Date("2026-11-30T15:09:59.000Z"))).toBe(false);
  });

  it("finds by code, by table, by first name and by product, without accents or case", () => {
    const orders = [order({ id: "1", code: "A-27", table: 4, memberFirstName: "Valentina" }), order({ id: "2", code: "B-3", mode: "pickup", table: null, memberFirstName: "Andrés", lines: [{ itemId: "x", name: "Cappuccino", size: null, quantity: 1, unitPriceCop: 1, note: null }] })];
    expect(searchOrders(orders, "a27").map((o) => o.id)).toEqual(["1"]);
    expect(searchOrders(orders, "A-27").map((o) => o.id)).toEqual(["1"]);
    expect(searchOrders(orders, "mesa 4").map((o) => o.id)).toEqual(["1"]);
    expect(searchOrders(orders, "andres").map((o) => o.id)).toEqual(["2"]);
    expect(searchOrders(orders, "capu").map((o) => o.id)).toEqual([]);
    expect(searchOrders(orders, "cappu").map((o) => o.id)).toEqual(["2"]);
    expect(searchOrders(orders, "  ")).toHaveLength(2);
  });
});

describe("time", () => {
  it("«Nuevo» for the first minute only, by the server's clock", () => {
    const o = order({});
    expect(isFresh(o, new Date("2026-11-30T15:00:59.000Z"))).toBe(true);
    expect(isFresh(o, new Date("2026-11-30T15:01:00.000Z"))).toBe(false);
    expect(isFresh({ ...o, status: "delivered" }, new Date("2026-11-30T15:00:10.000Z"))).toBe(false);
    expect(minutesWaiting(o, new Date("2026-11-30T15:12:30.000Z"))).toBe(12);
    expect(clockSkew("2026-11-30T15:00:05.000Z", Date.parse("2026-11-30T15:00:00.000Z"))).toBe(5000);
  });

  it("rings for orders it had not seen; never on the first look", () => {
    const orders = [order({ id: "a" }), order({ id: "b" }), order({ id: "c", status: "delivered" })];
    expect(newArrivals(null, orders)).toEqual([]);
    expect(newArrivals(new Set(["a"]), orders)).toEqual(["b"]);
  });
});

describe("printing", () => {
  it("prints by itself only new, unprinted tickets not yet tried here", () => {
    const orders = [order({ id: "a" }), order({ id: "b", printedAt: "2026-11-30T15:00:02.000Z" }), order({ id: "c", status: "delivered" }), order({ id: "d" })];
    expect(ordersToPrint(orders, new Set(["d"])).map((o) => o.id)).toEqual(["a"]);
  });

  it("the ticket: code, table, name, lines with sizes and notes, total; «Reimpresión» on a copy", () => {
    const lines = ticketLines(order({ code: "A-27" }), LABELS);
    const texts = lines.filter((line) => !line.rule).map((line) => line.text);
    expect(texts[0]).toBe("LIBERTARIO COFFEE ROASTERS");
    expect(texts).toContain("A-27");
    expect(texts).toContain("Mesa 4");
    expect(texts).toContain("Valentina");
    expect(texts).toContain("1 × Latte · 12 oz");
    expect(texts).toContain("   • leche de avena");
    expect(texts).toContain("2 × Croissant");
    expect(texts).toContain("Total carta $31900");
    expect(texts).not.toContain("— Reimpresión —");
    expect(ticketLines(order({}), LABELS, true).at(-1)?.text).toBe("— Reimpresión —");
    expect(lines.find((line) => line.text === "A-27")).toMatchObject({ size: "huge", bold: true, align: "center" });
    expect(ticketLines(order({ mode: "pickup", table: null }), LABELS).some((line) => line.text === "Para recoger")).toBe(true);
  });

  it("a togo ticket: «PARA LLEVAR» and «Recoge 4:35 p. m.» in Bogotá's clock, under the code", () => {
    const togo = order({ code: "B-7", mode: "togo", table: null, createdAt: "2026-11-30T21:05:00.000Z", pickupAt: "2026-11-30T21:35:00.000Z" });
    const texts = ticketLines(togo, LABELS).filter((line) => !line.rule).map((line) => line.text.replace(/\s/g, " "));
    const code = texts.indexOf("B-7");
    expect(texts.slice(code, code + 4)).toEqual(["B-7", "PARA LLEVAR", "Recoge 4:35 p. m.", "4:05 p. m. · Pedido desde la app"]);
    expect(texts).not.toContain("Para recoger");
    expect(ticketLines(togo, LABELS).find((line) => line.text.startsWith("Recoge"))).toMatchObject({ size: "big", bold: true, align: "center" });
    // the other modes print no pickup line
    expect(ticketLines(order({}), LABELS).some((line) => line.text.startsWith("Recoge"))).toBe(false);
  });

  it("schema 18: a card order the provider approved says so instead of «Se paga en caja»; any other is paid at the till", () => {
    const texts = (over: Partial<BoardOrderView>) => ticketLines(order(over), LABELS).map((line) => line.text);
    expect(texts({ payment: "card", paymentStatus: "paid" })).toContain("Pagado con tarjeta");
    expect(texts({ payment: "card", paymentStatus: "paid" })).not.toContain("Se paga en caja");
    expect(texts({ payment: "card", paymentStatus: "pending" })).toContain("Se paga en caja");
    expect(texts({ payment: "card", paymentStatus: "failed" })).toContain("Se paga en caja");
    expect(texts({})).toContain("Se paga en caja");
  });

  it("where an order is, in the board's words", () => {
    const togo = order({ code: "B-7", mode: "togo", table: null, createdAt: "2026-11-30T21:05:00.000Z", pickupAt: "2026-11-30T21:35:00.000Z" });
    expect(whereText(togo, LABELS)).toBe("PARA LLEVAR");
    expect(whereText(order({}), LABELS)).toBe("Mesa 4");
    expect(whereText(order({ mode: "pickup", table: null }), LABELS)).toBe("Para recoger");
    expect(pickupText(order({}), LABELS.pickupAt)).toBe("");
  });

  it("this device prints by itself only once it said so", () => {
    expect(readDevicePrinter(null)).toEqual({ auto: false });
    expect(readDevicePrinter({ auto: "yes" })).toEqual({ auto: false });
    expect(readDevicePrinter({ auto: true })).toEqual({ auto: true });
  });
});
