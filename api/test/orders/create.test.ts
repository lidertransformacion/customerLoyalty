import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MemberOrdersResponse } from "@/src/contract/api";
import { ORDER_MAX_LINES, ORDER_MAX_OPEN_PER_MEMBER, ORDER_MAX_PER_MEMBER_PER_HOUR, orderCode } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { setFlag } from "../helpers/factories";
import { act, bar, eventsOf, guest, openForOrders, orderBody, placed, sendOrder } from "./helpers";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await openForOrders(t);
});

afterAll(() => t.close());

beforeEach(() => t.clock.reset());

describe("POST /me/orders: a member sends an order from the menu", () => {
  it("creates it at the store with its code, its lines and its total, and moves no cerezas", async () => {
    const laura = await guest(t);
    const before = await t.db.selectFrom("members").select(["cerezas"]).where("id", "=", laura.id).executeTakeFirstOrThrow();
    const ledgerBefore = await t.db.selectFrom("cereza_ledger").select("id").where("member_id", "=", laura.id).execute();

    const res = await sendOrder(laura);
    expect(res.status, JSON.stringify(res.error)).toBe(201);
    const order = res.body.order;
    expect(order).toMatchObject({ storeId: "calle-93", storeName: "Calle 93", mode: "table", table: 4, status: "received", totalCop: 12_900 + 2 * 9_500, deliveredAt: null, cancelledAt: null });
    expect(order.code).toMatch(/^[A-Z]-\d{1,2}$/);
    expect(order.lines).toEqual([
      { itemId: "co-latte-12-oz", name: "Latte", size: "12 oz", quantity: 1, unitPriceCop: 12_900, note: "con leche de avena" },
      { itemId: "co-croissant", name: "Croissant", size: null, quantity: 2, unitPriceCop: 9_500, note: null },
    ]);

    const after = await t.db.selectFrom("members").select(["cerezas"]).where("id", "=", laura.id).executeTakeFirstOrThrow();
    expect(after.cerezas).toBe(before.cerezas);
    expect(await t.db.selectFrom("cereza_ledger").select("id").where("member_id", "=", laura.id).execute()).toHaveLength(ledgerBefore.length);

    expect(await eventsOf(t, order.id)).toEqual(["created"]);
    const line = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "order.created").where("target_id", "=", order.id).executeTakeFirstOrThrow();
    expect(line).toMatchObject({ actor_type: "member", actor_id: laura.id, target_type: "order", store_id: "calle-93" });
    expect(line.details).toMatchObject({ orderCode: order.code, mode: "table", lineCount: 2, itemCount: 3, totalCop: 31_900 });
    // what was asked for is not in the audit log
    expect(JSON.stringify(line.details)).not.toMatch(/Latte|avena|Laura/);
  });

  it("a pickup order has no table, even if the phone sent one", async () => {
    const order = await placed(await guest(t), orderBody({ mode: "pickup", table: 7 }));
    expect(order).toMatchObject({ mode: "pickup", table: null });
  });

  it("tidies names and notes: spaces collapsed, a blank note is no note", async () => {
    const order = await placed(await guest(t), orderBody({ lines: [{ itemId: "co-latte", name: "  Latte   doble ", size: "  ", quantity: 1, unitPriceCop: 1, note: "   " }] }));
    expect(order.lines[0]).toMatchObject({ name: "Latte doble", size: null, note: null });
  });

  it("the same Idempotency-Key gives back the same order; another body with it is refused", async () => {
    const ana = await guest(t);
    const key = randomUUID();
    const first = await sendOrder(ana, orderBody(), key);
    const again = await sendOrder(ana, orderBody(), key);
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.body.order.id).toBe(first.body.order.id);
    expect(again.body.order.code).toBe(first.body.order.code);
    const other = await sendOrder(ana, orderBody({ table: 9 }), key);
    expect(other.status).toBe(409);
    expect(other.error?.code).toBe("idempotency_key_reused");
    expect(await t.db.selectFrom("orders").select("id").where("member_id", "=", ana.id).execute()).toHaveLength(1);
  });

  it("a key replayed after the order was delivered still gives it back (not a new order, not a limit)", async () => {
    const ana = await guest(t);
    const key = randomUUID();
    const first = await sendOrder(ana, orderBody(), key);
    const cashier = await bar(t);
    expect((await act(cashier, first.body.order.id, "deliver")).status).toBe(200);
    const again = await sendOrder(ana, orderBody(), key);
    expect(again.status).toBe(201);
    expect(again.body.order).toMatchObject({ id: first.body.order.id, status: "delivered" });
  });
});

describe("refusals", () => {
  it("403 feature_off while the table_order switch is off", async () => {
    await setFlag(t, "table_order", false);
    try {
      const res = await sendOrder(await guest(t));
      expect(res.status).toBe(403);
      expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "table_order" } });
    } finally {
      await setFlag(t, "table_order", true);
    }
  });

  it("400 for a store that does not exist or is closed; 403 store_not_pilot for one out of the pilot", async () => {
    const ana = await guest(t);
    const unknown = await sendOrder(ana, orderBody({ storeId: "marte" }));
    expect(unknown.status).toBe(400);
    expect(unknown.error).toMatchObject({ code: "validation_failed", fields: { storeId: "unknown" } });

    await t.db.updateTable("stores").set({ active: false }).where("id", "=", "usaquen").execute();
    const closed = await sendOrder(ana, orderBody({ storeId: "usaquen" }));
    expect(closed.error).toMatchObject({ code: "validation_failed", fields: { storeId: "unknown" } });

    const notPilot = await sendOrder(ana, orderBody({ storeId: "calle-85" }));
    expect(notPilot.status).toBe(403);
    expect(notPilot.error?.code).toBe("store_not_pilot");
    expect(await t.db.selectFrom("orders").select("id").where("member_id", "=", ana.id).execute()).toHaveLength(0);
  });

  it("400 table required for a table order without its table", async () => {
    const res = await sendOrder(await guest(t), orderBody({ table: null }));
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed", fields: { table: "required" } });
  });

  it.each([
    ["no lines", { lines: [] }, "lines"],
    ["too many lines", { lines: Array.from({ length: ORDER_MAX_LINES + 1 }, (_, i) => ({ itemId: `co-item-${i}`, name: "Café", quantity: 1, unitPriceCop: 1000 })) }, "lines"],
    ["quantity 0", { lines: [{ itemId: "co-latte", name: "Latte", quantity: 0, unitPriceCop: 1000 }] }, "lines.0.quantity"],
    ["quantity 21", { lines: [{ itemId: "co-latte", name: "Latte", quantity: 21, unitPriceCop: 1000 }] }, "lines.0.quantity"],
    ["a fraction", { lines: [{ itemId: "co-latte", name: "Latte", quantity: 1.5, unitPriceCop: 1000 }] }, "lines.0.quantity"],
    ["a negative price", { lines: [{ itemId: "co-latte", name: "Latte", quantity: 1, unitPriceCop: -1 }] }, "lines.0.unitPriceCop"],
    ["an item id that is not one", { lines: [{ itemId: "<script>", name: "Latte", quantity: 1, unitPriceCop: 1 }] }, "lines.0.itemId"],
    ["an empty name", { lines: [{ itemId: "co-latte", name: "   ", quantity: 1, unitPriceCop: 1 }] }, "lines.0.name"],
    ["a long note", { lines: [{ itemId: "co-latte", name: "Latte", quantity: 1, unitPriceCop: 1, note: "x".repeat(81) }] }, "lines.0.note"],
    ["a control character", { lines: [{ itemId: "co-latte", name: "Latte\u0007", quantity: 1, unitPriceCop: 1 }] }, "lines.0.name"],
    ["a table out of range", { table: 1000 }, "table"],
    ["an unknown mode", { mode: "delivery" }, "mode"],
  ])("400 validation_failed: %s", async (_name, over, field) => {
    const res = await sendOrder(await guest(t), { ...orderBody(), ...(over as object) } as never);
    expect(res.status, JSON.stringify(res.error)).toBe(400);
    expect(res.error?.code).toBe("validation_failed");
    expect(Object.keys(res.error?.fields ?? {}).some((key) => key.startsWith(field)), JSON.stringify(res.error?.fields)).toBe(true);
  });

  it("400 for a field the contract does not have (the member never sends a balance or a price list)", async () => {
    const res = await sendOrder(await guest(t), { ...orderBody(), cerezas: 1000 } as never);
    expect(res.status).toBe(400);
  });

  it("400 without an Idempotency-Key", async () => {
    const ana = await guest(t);
    const res = await ana.client.post("/me/orders", orderBody());
    expect(res.status).toBe(400);
    expect(res.error?.fields).toMatchObject({ "idempotency-key": "required" });
  });

  it(`409 conflict (open_orders) beyond ${ORDER_MAX_OPEN_PER_MEMBER} open orders; a delivered or cancelled one makes room`, async () => {
    const ana = await guest(t);
    const orders = [];
    for (let i = 0; i < ORDER_MAX_OPEN_PER_MEMBER; i += 1) orders.push(await placed(ana));
    const refused = await sendOrder(ana);
    expect(refused.status).toBe(409);
    expect(refused.error).toMatchObject({ code: "conflict", details: { orderLimit: "open_orders" } });

    const cashier = await bar(t);
    await act(cashier, orders[0]!.id, "deliver");
    expect((await sendOrder(ana)).status).toBe(201);
    expect((await sendOrder(ana)).error?.details?.orderLimit).toBe("open_orders");
    await act(cashier, orders[1]!.id, "cancel", { reason: "member_left" });
    expect((await sendOrder(ana)).status).toBe(201);
  });

  it(`429 rate_limited (hourly) beyond ${ORDER_MAX_PER_MEMBER_PER_HOUR} orders in an hour, with the seconds to wait`, async () => {
    const ana = await guest(t);
    const cashier = await bar(t);
    for (let i = 0; i < ORDER_MAX_PER_MEMBER_PER_HOUR; i += 1) {
      const order = await placed(ana);
      await act(cashier, order.id, "deliver");
      t.clock.advance(60_000);
    }
    const refused = await sendOrder(ana);
    expect(refused.status).toBe(429);
    expect(refused.error).toMatchObject({ code: "rate_limited", details: { orderLimit: "hourly" } });
    expect(refused.error?.retryAfter).toBeGreaterThan(0);
    expect(refused.error?.retryAfter).toBeLessThanOrEqual(3600);
    t.clock.advance((refused.error?.retryAfter ?? 0) * 1000 + 1000);
    expect((await sendOrder(ana)).status).toBe(201);
  });

  it("403 account_suspended for a suspended member", async () => {
    const ana = await guest(t);
    await t.db.updateTable("members").set({ status: "suspended" }).where("id", "=", ana.id).execute();
    const res = await sendOrder(ana);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("account_suspended");
  });
});

describe("the code of the day", () => {
  it("counts per store and per business day, and starts again the next day", async () => {
    const fresh = await createTestApp();
    try {
      await openForOrders(fresh);
      const a = await guest(fresh);
      const b = await guest(fresh);
      expect((await placed(a)).code).toBe("A-1");
      expect((await placed(b)).code).toBe("A-2");
      expect((await placed(a, orderBody({ storeId: "zona-g" }))).code).toBe("A-1");
      fresh.clock.advance(26 * 3_600_000);
      expect((await placed(b)).code).toBe("A-1");
    } finally {
      await fresh.close();
    }
  });

  it("orderCode goes A-1 … A-99, then B-1, and skips I and O", () => {
    expect(orderCode(1)).toBe("A-1");
    expect(orderCode(99)).toBe("A-99");
    expect(orderCode(100)).toBe("B-1");
    expect(orderCode(8 * 99 + 1)).toBe("J-1");
    expect(() => orderCode(0)).toThrow();
  });

  it("twelve members ordering at the same instant at one store get twelve different codes", async () => {
    const fresh = await createTestApp();
    try {
      await openForOrders(fresh);
      const people = await Promise.all(Array.from({ length: 12 }, () => guest(fresh)));
      const results = await Promise.all(people.map((who) => sendOrder(who)));
      expect(results.map((res) => res.status)).toEqual(Array(12).fill(201));
      const codes = results.map((res) => res.body.order.code).sort();
      expect(new Set(codes).size).toBe(12);
      expect(codes).toEqual(Array.from({ length: 12 }, (_, i) => `A-${i + 1}`).sort());
    } finally {
      await fresh.close();
    }
  });

  it("the same member tapping send twice at once (two keys) still respects the open cap", async () => {
    const ana = await guest(t);
    const results = await Promise.all(Array.from({ length: ORDER_MAX_OPEN_PER_MEMBER + 2 }, () => sendOrder(ana)));
    expect(results.filter((res) => res.status === 201)).toHaveLength(ORDER_MAX_OPEN_PER_MEMBER);
    expect(results.filter((res) => res.error?.details?.orderLimit === "open_orders")).toHaveLength(2);
  });
});

describe("GET /me/orders: the member follows their orders", () => {
  it("lists their open orders and those closed in the last hours, never somebody else's", async () => {
    const ana = await guest(t);
    const other = await guest(t);
    const open = await placed(ana);
    const delivered = await placed(ana, orderBody({ mode: "pickup", table: null }));
    await placed(other);
    await act(await bar(t), delivered.id, "deliver");

    const res = await ana.client.get<MemberOrdersResponse>("/me/orders");
    expect(res.status).toBe(200);
    expect(res.body.items.map((order) => order.id).sort()).toEqual([open.id, delivered.id].sort());
    expect(res.body.items.find((order) => order.id === delivered.id)?.status).toBe("delivered");

    t.clock.advance(13 * 3_600_000);
    const later = await ana.client.get<MemberOrdersResponse>("/me/orders");
    expect(later.body.items.map((order) => order.id)).toEqual([open.id]);
  });

  it("answers with the switch off: an order sent before stays visible", async () => {
    const ana = await guest(t);
    await placed(ana);
    await setFlag(t, "table_order", false);
    try {
      const res = await ana.client.get<MemberOrdersResponse>("/me/orders");
      expect(res.status).toBe(200);
      expect(res.body.items).toHaveLength(1);
    } finally {
      await setFlag(t, "table_order", true);
    }
  });
});
