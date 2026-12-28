import type { BoardBookingView, BookingView } from "@/src/contract/api";

import type { Queryable } from "../../db/tx";
import type { BookingRow } from "../../db/types";
import { firstNameOf } from "../orders/views";

/** The booking as its member sees it. */
export function toBookingView(row: BookingRow, storeName: string): BookingView {
  return {
    id: row.id,
    storeId: row.store_id,
    storeName,
    kind: row.kind,
    people: row.people,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    holdUntil: row.hold_until.toISOString(),
    cancelledAt: row.cancelled_at ? row.cancelled_at.toISOString() : null,
  };
}

/** The booking as the house sees it: the member is a first name and nothing else. */
export function toBoardBookingView(row: BookingRow, memberName: string | null): BoardBookingView {
  const { storeName: _storeName, ...base } = toBookingView(row, "");
  return { ...base, memberFirstName: firstNameOf(memberName) };
}

/** The names of several stores, keyed by id. */
export async function storeNames(db: Queryable, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db.selectFrom("stores").select(["id", "name"]).where("id", "in", [...new Set(ids)]).execute();
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Several bookings as their member sees them, in the order given. */
export async function memberViews(db: Queryable, rows: BookingRow[]): Promise<BookingView[]> {
  const names = await storeNames(db, rows.map((row) => row.store_id));
  return rows.map((row) => toBookingView(row, names.get(row.store_id) ?? row.store_id));
}
