import type { Queryable } from "../../db/tx";
import { withTransaction, type Trx } from "../../db/tx";
import type { Db } from "../../db/client";
import { audit } from "../../lib/audit";
import { businessDate } from "../../lib/time";

/**
 * Schema 21 (29-Dec): an order still `received` from an EARLIER business day of its store is not
 * waiting any more; nobody will make it. It closes by itself as `cancelled` / `expired`, with an
 * event and an audit line by the system, the next time somebody looks: the member's list
 * (`GET /me/orders`), the board of the store (`GET /orders/board`), or a new order of the member
 * (so a forgotten order never counts against `ORDER_MAX_OPEN_PER_MEMBER`).
 *
 * The day is the store's own (`stores.timezone`), the same clock that gave the order its code. An
 * order of today is never touched, however long it has waited: that is the bar's call.
 */

type Scope = { memberId: string } | { storeId: string };

/** The open orders of the scope whose business day is over, as `{ id, store_id }`. */
async function staleIds(db: Queryable, scope: Scope, now: Date): Promise<string[]> {
  let query = db
    .selectFrom("orders")
    .innerJoin("stores", "stores.id", "orders.store_id")
    .select(["orders.id", "orders.business_date", "stores.timezone"])
    .where("orders.status", "=", "received");
  query = "memberId" in scope ? query.where("orders.member_id", "=", scope.memberId) : query.where("orders.store_id", "=", scope.storeId);
  const rows = await query.execute();
  return rows.filter((row) => row.business_date < businessDate(now, row.timezone)).map((row) => row.id);
}

/** Closes the stale orders of the scope inside `trx`. Returns how many it closed. */
export async function expireStaleOrdersIn(trx: Trx, scope: Scope, now: Date): Promise<number> {
  const ids = await staleIds(trx, scope, now);
  let closed = 0;
  for (const id of ids) {
    // the row lock: a device delivering it this very second wins, and the order is left as it is
    const order = await trx.selectFrom("orders").selectAll().where("id", "=", id).where("status", "=", "received").forUpdate().skipLocked().executeTakeFirst();
    if (!order) continue;
    await trx.updateTable("orders").set({ status: "cancelled", cancelled_at: now, cancel_reason: "expired" }).where("id", "=", order.id).execute();
    await trx.insertInto("order_events").values({ order_id: order.id, at: now, kind: "expired", actor_type: "system", actor_id: null, details: JSON.stringify({ businessDate: order.business_date }) }).execute();
    await audit(trx, {
      action: "order.expired",
      actor: { type: "system" },
      target: { type: "order", id: order.id },
      storeId: order.store_id,
      at: now,
      details: { orderCode: order.code, businessDate: order.business_date },
    });
    closed += 1;
  }
  return closed;
}

/** The same, in its own transaction; nothing is opened when there is nothing stale. */
export async function expireStaleOrders(db: Db, scope: Scope, now: Date): Promise<number> {
  if ((await staleIds(db, scope, now)).length === 0) return 0;
  return withTransaction(db, (trx) => expireStaleOrdersIn(trx, scope, now));
}
