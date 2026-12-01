import { USUALS_MAX, type UsualItemView } from "@/src/contract/api";

import type { Queryable } from "../../db/tx";
import type { Handler } from "../../http/route";

/**
 * «¿Lo de siempre?»: what the member orders most from the app, and what they keep looking at.
 *
 * - Orders: units by item, the last `ORDERS_DAYS`, cancelled orders left out. The line's note is
 *   never read.
 * - Activity: item views, taps on a pick and adds to an order, the last `EVENTS_DAYS`. These rows
 *   exist only for members who granted `personalisation` (the events module drops the rest).
 * - Rank: a unit ordered weighs `ORDER_WEIGHT`, an add to an order `ADD_WEIGHT`, a view or a tap
 *   one; ties go to the most recently ordered, then to the id. Only the member's own rows.
 */
export const ORDERS_DAYS = 365;
export const EVENTS_DAYS = 90;
export const ORDER_WEIGHT = 4;
export const ADD_WEIGHT = 2;

type Tally = { ordered: number; added: number; looked: number; lastOrderedAt: Date | null };

export async function usualsOf(db: Queryable, memberId: string, now: Date): Promise<UsualItemView[]> {
  const ordersSince = new Date(now.getTime() - ORDERS_DAYS * 86_400_000);
  const eventsSince = new Date(now.getTime() - EVENTS_DAYS * 86_400_000);
  const [lines, events] = await Promise.all([
    db
      .selectFrom("orders as o")
      .innerJoin("order_lines as l", "l.order_id", "o.id")
      .select(["l.item_id as itemId", "l.quantity as quantity", "o.created_at as at"])
      .where("o.member_id", "=", memberId)
      .where("o.status", "<>", "cancelled")
      .where("o.created_at", ">=", ordersSince)
      .execute(),
    db
      .selectFrom("member_events")
      .select(["type", "item_id as itemId"])
      .where("member_id", "=", memberId)
      .where("type", "in", ["item_view", "pick_tap", "add_to_order"])
      .where("item_id", "is not", null)
      .where("occurred_at", ">=", eventsSince)
      .execute(),
  ]);

  const tally = new Map<string, Tally>();
  const of = (itemId: string): Tally => {
    let entry = tally.get(itemId);
    if (!entry) {
      entry = { ordered: 0, added: 0, looked: 0, lastOrderedAt: null };
      tally.set(itemId, entry);
    }
    return entry;
  };
  for (const line of lines) {
    const entry = of(line.itemId);
    entry.ordered += line.quantity;
    if (!entry.lastOrderedAt || line.at > entry.lastOrderedAt) entry.lastOrderedAt = line.at;
  }
  for (const event of events) {
    if (!event.itemId) continue;
    const entry = of(event.itemId);
    if (event.type === "add_to_order") entry.added += 1;
    entry.looked += 1;
  }

  const score = (entry: Tally) => entry.ordered * ORDER_WEIGHT + entry.added * (ADD_WEIGHT - 1) + entry.looked;
  return [...tally.entries()]
    .sort(([idA, a], [idB, b]) => score(b) - score(a) || (b.lastOrderedAt?.getTime() ?? 0) - (a.lastOrderedAt?.getTime() ?? 0) || idA.localeCompare(idB))
    .slice(0, USUALS_MAX)
    .map(([itemId, entry]) => ({ itemId, ordered: entry.ordered, looked: entry.looked, lastOrderedAt: entry.lastOrderedAt?.toISOString() ?? null }));
}

/** `GET /me/usuals`: the member's own usuals, best first. */
export const usuals: Handler<"me.usuals"> = async ({ member, ctx, now }) => ({ items: await usualsOf(ctx.db, member.id, now) });
