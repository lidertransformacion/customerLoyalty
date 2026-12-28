import { sql } from "kysely";

import { BOOKING_HOLD_MINUTES, BOOKING_MAX_OPEN_PER_MEMBER, BOOKING_RECENT_HOURS } from "@/src/data/rules";

import { withMemberLock } from "../../db/tx";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError, invalidField } from "../../lib/errors";
import { addHours, addMinutes } from "../../lib/time";
import { memberViews, toBookingView } from "./views";

/**
 * The member's side of «Reservas»: hold a table at a house, now, and give it back.
 *
 * Under the member's lock (two taps take turns and the second sees what the first left):
 *   1. the store exists and is active (`400 validation_failed { storeId: "unknown" }`);
 *   2. at most `BOOKING_MAX_OPEN_PER_MEMBER` open booking: `booked` with `hold_until` still ahead
 *      (`409 conflict`, `details.booking: "already_open"`);
 *   3. the row, with `hold_until` = this server's clock plus `BOOKING_HOLD_MINUTES`, never a time
 *      the phone computed; and the audit line (store, people, kind: never a name).
 *
 * Cancelling gives the table back once; cancelling again, or cancelling one whose hold already
 * passed, answers the booking as it is and writes nothing. A booking of another member is
 * `404 not_found`, never a hint that it exists.
 */

const MINE_LIMIT = 20;

export const createBooking: Handler<"bookings.create"> = async ({ member, body, ctx, now, request }) => {
  const store = await ctx.db.selectFrom("stores").select(["id", "name", "active"]).where("id", "=", body.storeId).executeTakeFirst();
  if (!store || !store.active) throw invalidField("storeId", "unknown");

  return withMemberLock(ctx.db, member.id, async (trx) => {
    const open = await trx
      .selectFrom("bookings")
      .select(sql<number>`count(*)::int`.as("count"))
      .where("member_id", "=", member.id)
      .where("status", "=", "booked")
      .where("hold_until", ">", now)
      .executeTakeFirstOrThrow();
    if (open.count >= BOOKING_MAX_OPEN_PER_MEMBER) {
      throw apiError("conflict", { message: "A table is already held for this member.", details: { booking: "already_open" } });
    }

    const row = await trx
      .insertInto("bookings")
      .values({
        member_id: member.id,
        store_id: store.id,
        kind: body.kind,
        people: body.people,
        status: "booked",
        created_at: now,
        hold_until: addMinutes(now, BOOKING_HOLD_MINUTES),
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    await audit(trx, {
      action: "member.booking_created",
      actor: { type: "member", id: member.id },
      target: { type: "booking", id: row.id },
      storeId: store.id,
      ...requestOrigin(request),
      at: now,
      details: { storeId: store.id, kind: row.kind, people: row.people, holdMinutes: BOOKING_HOLD_MINUTES },
    });

    return { booking: toBookingView(row, store.name) };
  });
};

/** The member's open booking, and those made in the last `BOOKING_RECENT_HOURS`, newest first. */
export const myBookings: Handler<"bookings.mine"> = async ({ member, ctx, now }) => {
  const since = addHours(now, -BOOKING_RECENT_HOURS);
  const rows = await ctx.db
    .selectFrom("bookings")
    .selectAll()
    .where("member_id", "=", member.id)
    .where((eb) => eb.or([eb.and([eb("status", "=", "booked"), eb("hold_until", ">", now)]), eb("created_at", ">", since)]))
    .orderBy("created_at", "desc")
    .limit(MINE_LIMIT)
    .execute();
  return { items: await memberViews(ctx.db, rows), serverTime: now.toISOString() };
};

export const cancelBooking: Handler<"bookings.cancel"> = async ({ member, params, ctx, now, request }) =>
  withMemberLock(ctx.db, member.id, async (trx) => {
    const row = await trx.selectFrom("bookings").selectAll().where("id", "=", params.id).where("member_id", "=", member.id).forUpdate().executeTakeFirst();
    if (!row) throw apiError("not_found", { message: "No such booking." });
    const store = await trx.selectFrom("stores").select("name").where("id", "=", row.store_id).executeTakeFirst();
    const storeName = store?.name ?? row.store_id;

    // already given back, or the hold is over: nothing to change
    if (row.status !== "booked" || row.hold_until <= now) return { booking: toBookingView(row, storeName) };

    const cancelled = await trx
      .updateTable("bookings")
      .set({ status: "cancelled", cancelled_at: now })
      .where("id", "=", row.id)
      .returningAll()
      .executeTakeFirstOrThrow();

    await audit(trx, {
      action: "member.booking_cancelled",
      actor: { type: "member", id: member.id },
      target: { type: "booking", id: row.id },
      storeId: row.store_id,
      ...requestOrigin(request),
      at: now,
      details: { storeId: row.store_id, kind: row.kind, people: row.people },
    });

    return { booking: toBookingView(cancelled, storeName) };
  });
