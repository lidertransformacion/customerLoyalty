import type { BoardOrderView, MemberOrderView, OrderLineView, StorePrinterView } from "@/src/contract/api";

import type { Queryable } from "../../db/tx";
import type { OrderLineRow, OrderRow } from "../../db/types";
import { staffRef } from "../../domain/staff";

/** The lines of several orders, in their order, keyed by order id. */
export async function linesOf(db: Queryable, orderIds: readonly string[]): Promise<Map<string, OrderLineView[]>> {
  const out = new Map<string, OrderLineView[]>();
  if (orderIds.length === 0) return out;
  const rows: OrderLineRow[] = await db.selectFrom("order_lines").selectAll().where("order_id", "in", [...orderIds]).orderBy("order_id").orderBy("position").execute();
  for (const row of rows) {
    const list = out.get(row.order_id) ?? [];
    list.push({ itemId: row.item_id, name: row.name, size: row.size, quantity: row.quantity, unitPriceCop: row.unit_price_cop, note: row.note });
    out.set(row.order_id, list);
  }
  return out;
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

/** The order as its member sees it. */
export function toMemberOrderView(order: OrderRow, lines: OrderLineView[], storeName: string): MemberOrderView {
  return {
    id: order.id,
    code: order.code,
    storeId: order.store_id,
    storeName,
    businessDate: order.business_date,
    mode: order.mode,
    table: order.table_number,
    pickupAt: iso(order.pickup_at),
    status: order.status,
    acceptedAt: iso(order.accepted_at),
    lines,
    totalCop: order.total_cop,
    payment: order.payment,
    paymentStatus: order.payment_status,
    createdAt: order.created_at.toISOString(),
    deliveredAt: iso(order.delivered_at),
    cancelledAt: iso(order.cancelled_at),
    cancelReason: order.cancel_reason,
  };
}

/** The first word of the member's name, as the bar calls it out. Empty for an account that was deleted. */
export function firstNameOf(name: string | null): string {
  return (name ?? "").trim().split(/\s+/)[0] ?? "";
}

/** The order as the bar sees it: the member is a first name and nothing else. */
export function toBoardOrderView(order: OrderRow, lines: OrderLineView[], memberName: string | null): BoardOrderView {
  const { storeName: _storeName, ...base } = toMemberOrderView(order, lines, "");
  return {
    ...base,
    memberFirstName: firstNameOf(memberName),
    printedAt: iso(order.printed_at),
    printCount: order.print_count,
    updatedAt: order.updated_at.toISOString(),
  };
}

/** One order for the board, read again (inside the transaction that changed it). */
export async function boardOrder(db: Queryable, order: OrderRow): Promise<BoardOrderView> {
  const [lines, member] = await Promise.all([
    linesOf(db, [order.id]),
    db.selectFrom("members").select("name").where("id", "=", order.member_id).executeTakeFirst(),
  ]);
  return toBoardOrderView(order, lines.get(order.id) ?? [], member?.name ?? null);
}

/** The printer of a store, as every device of its bar reads it. */
export async function printerOf(db: Queryable, storeId: string): Promise<StorePrinterView> {
  const store = await db
    .selectFrom("stores")
    .select(["printer_ip", "printer_paper", "printer_updated_at", "printer_updated_by"])
    .where("id", "=", storeId)
    .executeTakeFirstOrThrow();
  return {
    ip: store.printer_ip,
    paper: store.printer_paper,
    updatedAt: iso(store.printer_updated_at),
    updatedBy: await staffRef(db, store.printer_updated_by),
  };
}
