import { randomUUID } from "node:crypto";

import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MemberOrdersResponse } from "@/src/contract/api";
import { ORDER_PICKUP_MINUTES } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { act, bar, boardOf, guest, openForOrders, orderBody, placed, sendOrder } from "./helpers";

/** «Pide y recoge» (schema 13): an order sent ahead, to go, collected at a chosen time. */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await openForOrders(t);
});

afterAll(() => t.close());

beforeEach(() => t.clock.reset());

const togo = (pickupInMinutes: number | null | undefined, over: Parameters<typeof orderBody>[0] = {}) =>
  orderBody({ mode: "togo", table: undefined, pickupInMinutes, ...over });

describe("POST /me/orders with mode togo", () => {
  it("creates it with no table and pickupAt = the server's clock plus the minutes chosen", async () => {
    const laura = await guest(t);
    const before = t.clock.now().getTime();
    const res = await sendOrder(laura, togo(30));
    const after = t.clock.now().getTime();
    expect(res.status, JSON.stringify(res.error)).toBe(201);
    const order = res.body.order;
    expect(order).toMatchObject({ mode: "togo", table: null, status: "received", storeId: "calle-93" });
    const pickupAt = Date.parse(order.pickupAt ?? "");
    expect(pickupAt).toBeGreaterThanOrEqual(before + 30 * 60_000);
    expect(pickupAt).toBeLessThanOrEqual(after + 30 * 60_000);
    expect(pickupAt - Date.parse(order.createdAt)).toBe(30 * 60_000);

    const audit = await t.db.selectFrom("audit_log").select("details").where("action", "=", "order.created").where("target_id", "=", order.id).executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({ mode: "togo", pickupInMinutes: 30 });
  });

  it("takes every offered time and moves the clock the phone cannot set", async () => {
    for (const minutes of ORDER_PICKUP_MINUTES) {
      const order = await placed(await guest(t), togo(minutes));
      expect(Date.parse(order.pickupAt!) - Date.parse(order.createdAt)).toBe(minutes * 60_000);
    }
  });

  it("drops a table sent with a togo order", async () => {
    const order = await placed(await guest(t), togo(10, { table: 7 }));
    expect(order).toMatchObject({ mode: "togo", table: null });
  });

  it("400 pickupInMinutes required when it is missing or null", async () => {
    const ana = await guest(t);
    for (const body of [togo(undefined), togo(null)]) {
      const res = await sendOrder(ana, body);
      expect(res.status).toBe(400);
      expect(res.error).toMatchObject({ code: "validation_failed", fields: { pickupInMinutes: "required" } });
    }
    expect(await t.db.selectFrom("orders").select("id").where("member_id", "=", ana.id).execute()).toHaveLength(0);
  });

  it("400 pickupInMinutes invalid for a time that is not offered", async () => {
    const ana = await guest(t);
    for (const bad of [0, 5, 15, 25.5, -10, 90, 1_000_000]) {
      const res = await sendOrder(ana, togo(bad));
      expect(res.status, String(bad)).toBe(400);
      expect(res.error).toMatchObject({ code: "validation_failed", fields: { pickupInMinutes: "invalid" } });
    }
    const text = await sendOrder(ana, { ...togo(10), pickupInMinutes: "10" as unknown as number });
    expect(text.error).toMatchObject({ code: "validation_failed", fields: { pickupInMinutes: "invalid" } });
  });

  it("400 pickupInMinutes not_allowed on a table or pickup order; null or absent is fine", async () => {
    const ana = await guest(t);
    for (const mode of ["table", "pickup"] as const) {
      const res = await sendOrder(ana, orderBody({ mode, pickupInMinutes: 20 }));
      expect(res.status, mode).toBe(400);
      expect(res.error).toMatchObject({ code: "validation_failed", fields: { pickupInMinutes: "not_allowed" } });
    }
    const table = await placed(ana, orderBody({ pickupInMinutes: null }));
    expect(table).toMatchObject({ mode: "table", table: 4, pickupAt: null });
    const pickup = await placed(ana, orderBody({ mode: "pickup" }));
    expect(pickup).toMatchObject({ mode: "pickup", pickupAt: null });
  });

  it("the Idempotency-Key covers the time: a replay gives back the same pickupAt, another time is refused", async () => {
    const ana = await guest(t);
    const key = randomUUID();
    const first = await sendOrder(ana, togo(20), key);
    t.clock.advance(5 * 60_000);
    const again = await sendOrder(ana, togo(20), key);
    expect(again.status).toBe(201);
    expect(again.body.order).toMatchObject({ id: first.body.order.id, pickupAt: first.body.order.pickupAt });
    const other = await sendOrder(ana, togo(45), key);
    expect(other.status).toBe(409);
    expect(other.error?.code).toBe("idempotency_key_reused");
  });

  it("the store rules still apply: out of the pilot is 403 store_not_pilot", async () => {
    const res = await sendOrder(await guest(t), togo(10, { storeId: "calle-85" }));
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("store_not_pilot");
  });

  it("401 without a session", async () => {
    const res = await t.client().post("/me/orders", togo(10), { idempotencyKey: true });
    expect(res.status).toBe(401);
  });
});

describe("pickupAt in the views", () => {
  it("GET /me/orders and the board carry pickupAt for togo and null for the others", async () => {
    const laura = await guest(t);
    const ahead = await placed(laura, togo(45));
    const here = await placed(laura, orderBody({ mode: "pickup" }));

    const mine = await laura.client.get<MemberOrdersResponse>("/me/orders");
    expect(mine.status).toBe(200);
    const byId = new Map(mine.body.items.map((item) => [item.id, item]));
    expect(byId.get(ahead.id)).toMatchObject({ mode: "togo", pickupAt: ahead.pickupAt });
    expect(byId.get(here.id)).toMatchObject({ mode: "pickup", pickupAt: null });
    expect(ahead.pickupAt).not.toBeNull();

    const cashier = await bar(t);
    const board = await boardOf(cashier);
    const onBoard = new Map(board.items.map((item) => [item.id, item]));
    expect(onBoard.get(ahead.id)).toMatchObject({ mode: "togo", table: null, pickupAt: ahead.pickupAt, memberFirstName: "Laura" });
    expect(onBoard.get(here.id)).toMatchObject({ pickupAt: null });

    // the board's actions answer it too
    const delivered = await act(cashier, ahead.id, "deliver");
    expect(delivered.status).toBe(200);
    expect(delivered.body.order).toMatchObject({ status: "delivered", pickupAt: ahead.pickupAt });
  });
});

describe("schema 13 in the database", () => {
  it("pickup_at never changes after the order is sent", async () => {
    const order = await placed(await guest(t), togo(10));
    await expect(sql`UPDATE orders SET pickup_at = pickup_at + interval '5 minutes' WHERE id = ${order.id}`.execute(t.db)).rejects.toMatchObject({ code: "23001" });
    await expect(sql`UPDATE orders SET pickup_at = NULL WHERE id = ${order.id}`.execute(t.db)).rejects.toMatchObject({ code: "23001" });
  });

  it("refuses a pickup_at on another mode, and a togo order without one", async () => {
    const table = await placed(await guest(t), orderBody());
    // the identity guard fires first on an UPDATE; the CHECK is what an INSERT meets
    const check = await sql<{ name: string; definition: string }>`
      SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
       WHERE conrelid = 'orders'::regclass AND conname IN ('orders_pickup_at_togo', 'orders_pickup_at_window')
       ORDER BY conname`.execute(t.db);
    expect(check.rows.map((row) => row.name)).toEqual(["orders_pickup_at_togo", "orders_pickup_at_window"]);
    const row = await t.db.selectFrom("orders").selectAll().where("id", "=", table.id).executeTakeFirstOrThrow();
    const copy = (mode: string, pickupAt: Date | null) => sql`
      INSERT INTO orders (member_id, store_id, business_date, seq, code, mode, table_number, pickup_at, total_cop, idempotency_key, request_hash, created_at)
      VALUES (${row.member_id}, ${row.store_id}, ${row.business_date}, 2370, 'Z-90', ${mode}, ${mode === "table" ? 4 : null}, ${pickupAt}, 0, ${randomUUID()}, ${row.request_hash}, ${row.created_at})`.execute(t.db);
    const later = new Date(row.created_at.getTime() + 10 * 60_000);
    await expect(copy("table", later)).rejects.toMatchObject({ code: "23514" });
    await expect(copy("pickup", later)).rejects.toMatchObject({ code: "23514" });
    await expect(copy("togo", null)).rejects.toMatchObject({ code: "23514" });
    await expect(copy("togo", new Date(row.created_at.getTime() + 3 * 3_600_000))).rejects.toMatchObject({ code: "23514" });
    await expect(copy("togo", row.created_at)).rejects.toMatchObject({ code: "23514" });
  });
});
