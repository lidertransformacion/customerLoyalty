import type { Handler } from "../../http/route";
import { businessDate, startOfBusinessDate } from "../../lib/time";
import { toBoardBookingView } from "./views";

/**
 * The bookings a house sees (`/comandas`, the counter's people at the session's store): those made
 * in the store's business day, and any still held from before it, newest first. The member is a
 * first name and nothing else.
 */

const BOARD_LIMIT = 500;

export const bookingsBoard: Handler<"bookings.board"> = async ({ storeId, ctx, now }) => {
  const store = await ctx.db.selectFrom("stores").select(["timezone"]).where("id", "=", storeId).executeTakeFirstOrThrow();
  const dayStart = startOfBusinessDate(businessDate(now, store.timezone), store.timezone);
  const rows = await ctx.db
    .selectFrom("bookings")
    .innerJoin("members", "members.id", "bookings.member_id")
    .selectAll("bookings")
    .select("members.name as member_name")
    .where("bookings.store_id", "=", storeId)
    .where((eb) => eb.or([eb("bookings.created_at", ">=", dayStart), eb.and([eb("bookings.status", "=", "booked"), eb("bookings.hold_until", ">", now)])]))
    .orderBy("bookings.created_at", "desc")
    .limit(BOARD_LIMIT)
    .execute();
  return {
    items: rows.map(({ member_name, ...row }) => toBoardBookingView(row, member_name)),
    serverTime: now.toISOString(),
  };
};
