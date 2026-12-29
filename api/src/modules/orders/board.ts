import type { OrderStatus } from "@/src/contract/api";
import { cleanPrinterIp, validPrinterIp } from "@/src/data/rules";

import { withTransaction, type Trx } from "../../db/tx";
import type { OrderEventKind, OrderRow } from "../../db/types";
import { requestOrigin, type AuthedStaff } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import type { PushNotice } from "../../push";
import { apiError, invalidField } from "../../lib/errors";
import { addDays, businessDate } from "../../lib/time";
import { expireStaleOrders } from "./stale";
import { boardOrder, linesOf, printerOf, toBoardOrderView } from "./views";

/**
 * The comandas board of a store (`/comandas`): cashier, lead or admin, at the store the session
 * works at. Every order is found by id AND the session's store: an order of another store is
 * `404 not_found`, never a hint that it exists.
 *
 * Each change takes the order's row lock (`FOR UPDATE`), so two devices pressing at once take
 * turns: the second one sees what the first left. Doing again what is already done answers the
 * order as it is and writes nothing (deliver twice, cancel twice, give back an order that is new).
 * A change the status does not allow is `409 conflict` with `details.orderStatus`, so the board
 * redraws. Every change leaves a row in `order_events` and a line in the audit log, in the same
 * transaction.
 */

const BOARD_LIMIT = 500;

/** The order of this store, locked for the change. */
async function lockOrder(trx: Trx, id: string, storeId: string): Promise<OrderRow> {
  const order = await trx.selectFrom("orders").selectAll().where("id", "=", id).where("store_id", "=", storeId).forUpdate().executeTakeFirst();
  if (!order) throw apiError("not_found", { message: "No such order at this store." });
  return order;
}

function refuse(status: OrderStatus, message: string): never {
  throw apiError("conflict", { message, details: { orderStatus: status } });
}

type Change = {
  trx: Trx;
  order: OrderRow;
  staff: AuthedStaff;
  storeId: string;
  now: Date;
  request: Parameters<typeof requestOrigin>[0];
};

/** The event and the audit line of one change, beside it. */
async function record({ trx, order, staff, storeId, now, request }: Change, kind: OrderEventKind, details: Record<string, unknown> = {}): Promise<void> {
  await trx.insertInto("order_events").values({ order_id: order.id, at: now, kind, actor_type: "staff", actor_id: staff.id, details: JSON.stringify(details) }).execute();
  const action = kind === "accepted" ? "order.accepted" : kind === "delivered" ? "order.delivered" : kind === "returned" ? "order.returned" : kind === "cancelled" ? "order.cancelled" : "order.printed";
  await audit(trx, {
    action,
    actor: { type: "staff", id: staff.id, role: staff.role },
    target: { type: "order", id: order.id },
    storeId,
    ...requestOrigin(request),
    at: now,
    details: { orderCode: order.code, ...(action === "order.printed" ? { kind } : {}), ...details },
  });
}

export const board: Handler<"orders.board"> = async ({ storeId, query, ctx, now }) => {
  // schema 21: an order left open from an earlier day closes by itself before the board is read
  await expireStaleOrders(ctx.db, { storeId }, now);
  const store = await ctx.db.selectFrom("stores").select(["timezone"]).where("id", "=", storeId).executeTakeFirstOrThrow();
  const today = businessDate(now, store.timezone);
  const from = query.range === "week" ? businessDate(addDays(now, -6), store.timezone) : today;
  const rows = await ctx.db
    .selectFrom("orders")
    .innerJoin("members", "members.id", "orders.member_id")
    .selectAll("orders")
    .select("members.name as member_name")
    .where("orders.store_id", "=", storeId)
    .where((eb) => eb.or([eb("orders.status", "=", "received"), eb("orders.business_date", ">=", from)]))
    .orderBy("orders.created_at", "desc")
    .limit(BOARD_LIMIT)
    .execute();
  const lines = await linesOf(ctx.db, rows.map((row) => row.id));
  return {
    storeId,
    businessDate: today,
    serverTime: now.toISOString(),
    items: rows.reverse().map(({ member_name, ...order }) => toBoardOrderView(order, lines.get(order.id) ?? [], member_name)),
    printer: await printerOf(ctx.db, storeId),
  };
};

/** Schema 21: «Empezar». The member reads «En preparación» from here; accepting twice is harmless. A member can no longer call it off. */
export const accept: Handler<"orders.accept"> = async ({ staff, storeId, params, ctx, now, request }) =>
  withTransaction(ctx.db, async (trx) => {
    const order = await lockOrder(trx, params.id, storeId);
    if (order.status === "cancelled") refuse(order.status, "The order was cancelled.");
    if (order.status === "delivered") refuse(order.status, "The order was already delivered.");
    if (order.accepted_at !== null) return { order: await boardOrder(trx, order) };
    const updated = await trx
      .updateTable("orders")
      .set({ accepted_at: now, accepted_by: staff.id })
      .where("id", "=", order.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await record({ trx, order, staff, storeId, now, request }, "accepted", { waitedSeconds: Math.max(0, Math.round((now.getTime() - order.created_at.getTime()) / 1000)) });
    return { order: await boardOrder(trx, updated) };
  });

/** Schema 15: the member is told by push, after the commit, that their order is ready (any mode). Delivering twice tells them once. */
export const deliver: Handler<"orders.deliver"> = async ({ staff, storeId, params, ctx, now, request }) => {
  const outbox: PushNotice[] = [];
  const result = await withTransaction(ctx.db, async (trx) => {
    const order = await lockOrder(trx, params.id, storeId);
    if (order.status === "delivered") return { order: await boardOrder(trx, order) };
    if (order.status === "cancelled") refuse(order.status, "The order was cancelled.");
    const updated = await trx
      .updateTable("orders")
      .set({ status: "delivered", delivered_at: now, delivered_by: staff.id })
      .where("id", "=", order.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await record({ trx, order, staff, storeId, now, request }, "delivered", { waitedSeconds: Math.max(0, Math.round((now.getTime() - order.created_at.getTime()) / 1000)) });
    outbox.push({ kind: "order_ready", memberId: order.member_id, orderId: order.id, orderCode: order.code, storeId });
    return { order: await boardOrder(trx, updated) };
  });
  ctx.push.notify(outbox);
  return result;
};

export const giveBack: Handler<"orders.giveBack"> = async ({ staff, storeId, params, ctx, now, request }) =>
  withTransaction(ctx.db, async (trx) => {
    const order = await lockOrder(trx, params.id, storeId);
    if (order.status === "received") return { order: await boardOrder(trx, order) };
    if (order.status === "cancelled") refuse(order.status, "The order was cancelled.");
    const updated = await trx
      .updateTable("orders")
      .set({ status: "received", delivered_at: null, delivered_by: null })
      .where("id", "=", order.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await record({ trx, order, staff, storeId, now, request }, "returned");
    return { order: await boardOrder(trx, updated) };
  });

export const cancel: Handler<"orders.cancel"> = async ({ staff, storeId, params, body, ctx, now, request }) => {
  const note = body.note ? body.note : null;
  if (body.reason === "other" && !note) throw apiError("reason_required", { fields: { note: "required" } });
  return withTransaction(ctx.db, async (trx) => {
    const order = await lockOrder(trx, params.id, storeId);
    if (order.status === "cancelled") return { order: await boardOrder(trx, order) };
    if (order.status === "delivered") refuse(order.status, "A delivered order is given back before it is cancelled.");
    const updated = await trx
      .updateTable("orders")
      .set({ status: "cancelled", cancelled_at: now, cancelled_by: staff.id, cancel_reason: body.reason, cancel_note: note })
      .where("id", "=", order.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    // the reason code only: a typed note stays on the order, never in the audit log
    await record({ trx, order, staff, storeId, now, request }, "cancelled", { reason: body.reason, withNote: note !== null });
    return { order: await boardOrder(trx, updated) };
  });
};

export const print: Handler<"orders.print"> = async ({ staff, storeId, params, body, ctx, now, request }) =>
  withTransaction(ctx.db, async (trx) => {
    const order = await lockOrder(trx, params.id, storeId);
    const change: Change = { trx, order, staff, storeId, now, request };

    if (body.kind === "auto") {
      // only the first device to ask prints a new ticket by itself
      if (order.status !== "received" || order.printed_at !== null) return { claimed: false, order: await boardOrder(trx, order) };
      const updated = await trx
        .updateTable("orders")
        .set({ printed_at: now, printed_by: staff.id, print_count: order.print_count + 1 })
        .where("id", "=", order.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await record(change, "printed", { auto: true });
      return { claimed: true, order: await boardOrder(trx, updated) };
    }

    if (body.kind === "manual") {
      if (order.status === "cancelled") refuse(order.status, "The order was cancelled.");
      const first = order.printed_at === null;
      const updated = await trx
        .updateTable("orders")
        .set({ printed_at: first ? now : order.printed_at, printed_by: first ? staff.id : order.printed_by, print_count: order.print_count + 1 })
        .where("id", "=", order.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await record(change, first ? "printed" : "reprinted", { auto: false });
      return { claimed: true, order: await boardOrder(trx, updated) };
    }

    // failed: the ticket this device claimed did not come out; another device (or this one) may try again
    if (order.printed_at === null) return { claimed: false, order: await boardOrder(trx, order) };
    const updated = await trx
      .updateTable("orders")
      .set({ printed_at: null, printed_by: null })
      .where("id", "=", order.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await record(change, "print_failed");
    return { claimed: false, order: await boardOrder(trx, updated) };
  });

export const setPrinter: Handler<"orders.setPrinter"> = async ({ staff, storeId, body, ctx, now, request }) => {
  const ip = body.ip === null ? null : cleanPrinterIp(body.ip);
  if (ip !== null && ip !== "" && !validPrinterIp(ip)) throw invalidField("ip", "invalid");
  const stored = ip === "" ? null : ip;
  await withTransaction(ctx.db, async (trx) => {
    await trx
      .updateTable("stores")
      .set({ printer_ip: stored, printer_paper: body.paper, printer_updated_at: now, printer_updated_by: staff.id })
      .where("id", "=", storeId)
      .execute();
    await audit(trx, {
      action: "store.printer_set",
      actor: { type: "staff", id: staff.id, role: staff.role },
      target: { type: "store", id: storeId },
      storeId,
      ...requestOrigin(request),
      at: now,
      // whether an address is set, not the address: four numbers read like a cedula to the audit's guard
      details: { addressSet: stored !== null, paper: body.paper },
    });
  });
  return { printer: await printerOf(ctx.db, storeId) };
};
