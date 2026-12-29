import { createHash } from "node:crypto";

import { sql } from "kysely";

import type { CreateOrderRequest, MemberOrderView } from "@/src/contract/api";
import {
  ORDER_MAX_OPEN_PER_MEMBER,
  ORDER_MAX_PER_MEMBER_PER_HOUR,
  ORDER_MAX_PER_STORE_PER_DAY,
  ORDER_RECENT_HOURS,
  orderCode,
  orderTotalCop,
} from "@/src/data/rules";

import { withMemberLock, withTransaction, type Queryable } from "../../db/tx";
import type { OrderRow } from "../../db/types";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError, invalidField } from "../../lib/errors";
import { addHours, addMinutes, businessDate } from "../../lib/time";
import { expireStaleOrders, expireStaleOrdersIn } from "./stale";
import { linesOf, toMemberOrderView } from "./views";

/**
 * The member's side: send an order from the menu, and follow it.
 *
 * What the server checks, in this order, all under the member's lock (so two taps, or two phones,
 * take turns and each sees the orders the other left):
 *   1. the store exists and is active (`400 validation_failed { storeId: "unknown" }`);
 *   2. the same `Idempotency-Key` gives back the order it made (another body: `409 idempotency_key_reused`);
 *   3. the store is in the pilot (`403 store_not_pilot`);
 *   4. a table order names its table (`400 validation_failed { table: "required" }`); a `togo` order
 *      («Pide y recoge») says when it is collected (`{ pickupInMinutes: "required" }`), and only it
 *      may say so (`{ pickupInMinutes: "not_allowed" }` for `table` and `pickup`). Its `pickup_at`
 *      is this server's clock plus those minutes, never a time the phone computed;
 *   4b. schema 18: an order sent with `payment: "card"` needs the `payments` flag and a provider
 *      (`403 feature_off { flag: "payments" }`, the same answer `POST /me/orders/:id/pay` gives) and
 *      something to charge (`{ payment: "not_allowed" }` for a total of zero). It is born with
 *      `payment_status = 'pending'`: the app calls `POST /me/orders/:id/pay` right after;
 *   5. at most `ORDER_MAX_OPEN_PER_MEMBER` open orders (`409 conflict`, `details.orderLimit: "open_orders"`);
 *   6. at most `ORDER_MAX_PER_MEMBER_PER_HOUR` in a rolling hour (`429 rate_limited`, `details.orderLimit: "hourly"`);
 *   7. the code of the day: the store's counter, bumped with one upsert (concurrent orders at one store
 *      queue on that row; past `ORDER_MAX_PER_STORE_PER_DAY`, `429 rate_limited` with `store_day`).
 *
 * The item ids are NOT looked up in a catalogue: the menu the phone serves (the Colombian 2026 menu,
 * `web/src/core/colombia-menu.ts`) lives in the web app and the shared `src/data/menu.ts` does not hold
 * its ids. So the server checks the shape and the lengths, and the names and prices are information:
 * the till charges what Odoo says. Nothing here moves cerezas.
 */

/** SHA-256 of what was asked, as parsed: the same key with another order is refused. */
function requestHash(body: CreateOrderRequest, table: number | null): Buffer {
  const canonical = {
    storeId: body.storeId,
    mode: body.mode,
    table,
    // schema 13; left out when absent so the hash of a 0004-era body did not change
    ...(body.pickupInMinutes != null ? { pickupInMinutes: body.pickupInMinutes } : {}),
    // schema 18; only a card order changes the hash, so a till body (with or without `payment`) hashes as before
    ...(body.payment === "card" ? { payment: "card" } : {}),
    lines: body.lines.map((line) => [line.itemId, line.name, line.size ?? null, line.quantity, line.unitPriceCop, line.note ?? null]),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest();
}

async function storeNames(db: Queryable, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db.selectFrom("stores").select(["id", "name"]).where("id", "in", [...new Set(ids)]).execute();
  return new Map(rows.map((row) => [row.id, row.name]));
}

async function memberViews(db: Queryable, orders: OrderRow[]): Promise<MemberOrderView[]> {
  const [lines, names] = await Promise.all([linesOf(db, orders.map((order) => order.id)), storeNames(db, orders.map((order) => order.store_id))]);
  return orders.map((order) => toMemberOrderView(order, lines.get(order.id) ?? [], names.get(order.store_id) ?? order.store_id));
}

export const createOrder: Handler<"orders.create"> = async ({ member, body, ctx, now, request, idempotencyKey }) => {
  const store = await ctx.db.selectFrom("stores").select(["id", "name", "pilot", "active", "timezone"]).where("id", "=", body.storeId).executeTakeFirst();
  if (!store || !store.active) throw invalidField("storeId", "unknown");
  const table = body.mode === "table" ? (body.table ?? null) : null;
  const hash = requestHash(body, table);

  return withMemberLock(ctx.db, member.id, async (trx) => {
    const replay = await trx.selectFrom("orders").selectAll().where("member_id", "=", member.id).where("idempotency_key", "=", idempotencyKey).executeTakeFirst();
    if (replay) {
      if (!replay.request_hash.equals(hash)) throw apiError("idempotency_key_reused");
      const [view] = await memberViews(trx, [replay]);
      return { order: view! };
    }

    if (!store.pilot) throw apiError("store_not_pilot", { message: "Orders are taken only at a store in the pilot." });
    if (body.mode === "table" && table === null) throw invalidField("table", "required");
    if (body.mode === "togo" && body.pickupInMinutes == null) throw invalidField("pickupInMinutes", "required");
    if (body.mode !== "togo" && body.pickupInMinutes != null) throw invalidField("pickupInMinutes", "not_allowed");
    const pickupAt = body.mode === "togo" ? addMinutes(now, body.pickupInMinutes!) : null;
    const payment = body.payment ?? "till";
    const totalCop = orderTotalCop(body.lines);
    if (payment === "card") {
      await ctx.flags.assertOn("payments");
      if (!ctx.payments) throw apiError("feature_off", { message: "No payment provider is configured on this server.", details: { flag: "payments" } });
      if (totalCop <= 0) throw invalidField("payment", "not_allowed");
    }

    // schema 21: an order forgotten open on an earlier day does not count against the cap
    await expireStaleOrdersIn(trx, { memberId: member.id }, now);
    const open = await trx
      .selectFrom("orders")
      .select(sql<number>`count(*)::int`.as("count"))
      .where("member_id", "=", member.id)
      .where("status", "=", "received")
      .executeTakeFirstOrThrow();
    if (open.count >= ORDER_MAX_OPEN_PER_MEMBER) {
      throw apiError("conflict", { message: `At most ${ORDER_MAX_OPEN_PER_MEMBER} orders can wait at once.`, details: { orderLimit: "open_orders" } });
    }

    const hourAgo = addHours(now, -1);
    const recent = await trx
      .selectFrom("orders")
      .select("created_at")
      .where("member_id", "=", member.id)
      .where("created_at", ">", hourAgo)
      .orderBy("created_at", "asc")
      .execute();
    if (recent.length >= ORDER_MAX_PER_MEMBER_PER_HOUR) {
      const oldest = recent[recent.length - ORDER_MAX_PER_MEMBER_PER_HOUR]!.created_at;
      const retryAfter = Math.max(1, Math.ceil((addHours(oldest, 1).getTime() - now.getTime()) / 1000));
      throw apiError("rate_limited", { message: "Too many orders in the last hour.", retryAfter, details: { orderLimit: "hourly" } });
    }

    const date = businessDate(now, store.timezone);
    const counter = await sql<{ last_seq: number }>`
      INSERT INTO order_counters (store_id, business_date, last_seq) VALUES (${store.id}, ${date}, 1)
      ON CONFLICT (store_id, business_date) DO UPDATE SET last_seq = order_counters.last_seq + 1
       WHERE order_counters.last_seq < ${ORDER_MAX_PER_STORE_PER_DAY}
      RETURNING last_seq`.execute(trx);
    const seq = counter.rows[0]?.last_seq;
    if (seq === undefined) {
      throw apiError("rate_limited", { message: "The store took every order it can take today.", retryAfter: 3600, details: { orderLimit: "store_day" } });
    }

    const order = await trx
      .insertInto("orders")
      .values({
        member_id: member.id,
        store_id: store.id,
        business_date: date,
        seq,
        code: orderCode(seq),
        mode: body.mode,
        table_number: table,
        pickup_at: pickupAt,
        total_cop: totalCop,
        payment,
        payment_status: payment === "card" ? "pending" : "none",
        idempotency_key: idempotencyKey,
        request_hash: hash,
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await trx
      .insertInto("order_lines")
      .values(
        body.lines.map((line, index) => ({
          order_id: order.id,
          position: index + 1,
          item_id: line.itemId,
          name: line.name,
          size: line.size ?? null,
          quantity: line.quantity,
          unit_price_cop: line.unitPriceCop,
          note: line.note ?? null,
        })),
      )
      .execute();

    const items = body.lines.reduce((sum, line) => sum + line.quantity, 0);
    await trx.insertInto("order_events").values({ order_id: order.id, at: now, kind: "created", actor_type: "member", actor_id: member.id, details: JSON.stringify({ lines: body.lines.length, items }) }).execute();
    await audit(trx, {
      action: "order.created",
      actor: { type: "member", id: member.id },
      target: { type: "order", id: order.id },
      storeId: store.id,
      ...requestOrigin(request),
      at: now,
      details: {
        orderCode: order.code,
        mode: order.mode,
        ...(body.pickupInMinutes != null ? { pickupInMinutes: body.pickupInMinutes } : {}),
        ...(payment === "card" ? { payment } : {}),
        lineCount: body.lines.length,
        itemCount: items,
        totalCop: order.total_cop,
      },
    });

    return { order: toMemberOrderView(order, (await linesOf(trx, [order.id])).get(order.id) ?? [], store.name) };
  });
};

/** The member's open orders, and those that closed in the last `ORDER_RECENT_HOURS`, newest first. */
export const myOrders: Handler<"orders.mine"> = async ({ member, ctx, now }) => {
  // schema 21: an order left open from an earlier day closes by itself before the list is read
  await expireStaleOrders(ctx.db, { memberId: member.id }, now);
  const since = addHours(now, -ORDER_RECENT_HOURS);
  const orders = await ctx.db
    .selectFrom("orders")
    .selectAll()
    .where("member_id", "=", member.id)
    .where((eb) => eb.or([eb("status", "=", "received"), eb("delivered_at", ">", since), eb("cancelled_at", ">", since)]))
    .orderBy("created_at", "desc")
    .limit(10)
    .execute();
  return { items: await memberViews(ctx.db, orders), serverTime: now.toISOString() };
};

/**
 * Schema 21 (29-Dec): the member calls off their own order while the bar has not accepted it.
 * Already cancelled: answered as it is. Delivered: `409 conflict` with `details.orderStatus`.
 * Accepted («En preparación»): `409 conflict` with `details.orderAccepted: true`; the bar is making
 * it, so the member asks at the counter. An order of another member is `404 not_found`, never a
 * hint that it exists. `cancelled_by` stays null: it was not staff. A card payment already approved
 * is not touched here: the bar sorts it out at the till, as with a cancel of its own.
 */
export const cancelMine: Handler<"orders.cancelMine"> = async ({ member, params, ctx, now, request }) =>
  withTransaction(ctx.db, async (trx) => {
    const order = await trx.selectFrom("orders").selectAll().where("id", "=", params.id).where("member_id", "=", member.id).forUpdate().executeTakeFirst();
    if (!order) throw apiError("not_found", { message: "No such order." });
    const view = async (row: OrderRow) => ({ order: (await memberViews(trx, [row]))[0]! });
    if (order.status === "cancelled") return view(order);
    if (order.status === "delivered") throw apiError("conflict", { message: "The order was already delivered.", details: { orderStatus: order.status } });
    if (order.accepted_at !== null) throw apiError("conflict", { message: "The bar is already making this order.", details: { orderStatus: order.status, orderAccepted: true } });
    const updated = await trx
      .updateTable("orders")
      .set({ status: "cancelled", cancelled_at: now, cancel_reason: "member" })
      .where("id", "=", order.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await trx.insertInto("order_events").values({ order_id: order.id, at: now, kind: "cancelled", actor_type: "member", actor_id: member.id, details: JSON.stringify({ reason: "member" }) }).execute();
    await audit(trx, {
      action: "order.cancelled",
      actor: { type: "member", id: member.id },
      target: { type: "order", id: order.id },
      storeId: order.store_id,
      ...requestOrigin(request),
      at: now,
      details: { orderCode: order.code, reason: "member" },
    });
    return view(updated);
  });
