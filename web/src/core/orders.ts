/**
 * The member's order from the menu, as plain functions: which store it goes to, what the phone sends
 * (`POST /me/orders`), and how its status reads. Pure: no window, no DOM, no clock of its own.
 *
 * What is sent comes from the shared menu registry (`itemById` of `src/data/menu.ts`, where the web
 * registers the Colombian 2026 menu): the Spanish name the bar reads, the size or blend after « · »,
 * and the menu price. The server takes names and prices as information; the till charges.
 */

import type { CreateOrderRequest, MemberOrderView, OrderLineInput, OrderMode, OrderStatus, StoreView } from "@/src/contract/api";
import { itemById } from "@/src/data/menu";
import { ORDER_MAX_LINES, ORDER_MAX_QUANTITY, ORDER_MAX_TABLE, ORDER_NOTE_MAX_LENGTH, ORDER_PICKUP_MINUTES, type OrderPickupMinutes } from "@/src/data/rules";

export type DraftLine = { itemId: string; quantity: number };

/** «Latte · 12 oz» → { name: "Latte", size: "12 oz" }; «Croissant» → { name: "Croissant", size: null }. */
export function splitName(name: string): { name: string; size: string | null } {
  const at = name.indexOf(" · ");
  if (at < 0) return { name: name.trim(), size: null };
  return { name: name.slice(0, at).trim(), size: name.slice(at + 3).trim() || null };
}

/** A note as it is sent: one line, trimmed, at most `ORDER_NOTE_MAX_LENGTH`; empty is none. */
export function cleanNote(note: string | undefined | null): string | null {
  const clean = (note ?? "").replace(/\s+/g, " ").trim().slice(0, ORDER_NOTE_MAX_LENGTH);
  return clean ? clean : null;
}

/** A table number as typed: digits only, 1 to `ORDER_MAX_TABLE`; anything else is none. */
export function tableNumber(text: string | null | undefined): number | null {
  const digits = (text ?? "").replace(/\D/g, "");
  if (!digits) return null;
  const value = Number(digits);
  return Number.isInteger(value) && value >= 1 && value <= ORDER_MAX_TABLE ? value : null;
}

/**
 * The store the order goes to, among the stores taking orders (pilot): the one chosen on this
 * screen, else the table's QR, else where the phone stands, else the member's own house, else the
 * first. Null when no store takes orders.
 */
export function orderStore(pilot: readonly StoreView[], picks: { chosen?: string | null; visit?: string | null; nearby?: string | null; home?: string | null }): string | null {
  const ids = new Set(pilot.map((store) => store.id));
  for (const id of [picks.chosen, picks.visit, picks.nearby, picks.home]) {
    if (id && ids.has(id)) return id;
  }
  return pilot[0]?.id ?? null;
}

export type BuiltOrder = { ok: true; request: CreateOrderRequest } | { ok: false; reason: "empty" | "table" | "store" | "too_many" | "pickup_time" };

/** «Pide y recoge»: a pickup time the server takes (`ORDER_PICKUP_MINUTES`), else none. */
export function pickupMinutes(value: number | null | undefined): OrderPickupMinutes | null {
  return (ORDER_PICKUP_MINUTES as readonly number[]).includes(value ?? -1) ? (value as OrderPickupMinutes) : null;
}

/** What the phone sends for the lines on it. Lines whose item the menu no longer has are left out. */
export function buildOrder(input: { storeId: string | null; mode: OrderMode; table: string; lines: readonly DraftLine[]; notes: Readonly<Record<string, string>>; pickupInMinutes?: number | null }): BuiltOrder {
  if (!input.storeId) return { ok: false, reason: "store" };
  const lines: OrderLineInput[] = [];
  for (const line of input.lines) {
    const item = itemById(line.itemId);
    if (!item || line.quantity < 1) continue;
    const { name, size } = splitName(item.name);
    lines.push({
      itemId: item.id,
      name,
      size,
      quantity: Math.min(ORDER_MAX_QUANTITY, Math.floor(line.quantity)),
      unitPriceCop: Math.max(0, Math.round(item.price)),
      note: cleanNote(input.notes[item.id]),
    });
  }
  if (lines.length === 0) return { ok: false, reason: "empty" };
  if (lines.length > ORDER_MAX_LINES) return { ok: false, reason: "too_many" };
  const table = input.mode === "table" ? tableNumber(input.table) : null;
  if (input.mode === "table" && table === null) return { ok: false, reason: "table" };
  if (input.mode !== "togo") return { ok: true, request: { storeId: input.storeId, mode: input.mode, table, lines } };
  const minutes = pickupMinutes(input.pickupInMinutes);
  if (minutes === null) return { ok: false, reason: "pickup_time" };
  return { ok: true, request: { storeId: input.storeId, mode: "togo", table: null, pickupInMinutes: minutes, lines } };
}

/** The steps the receipt draws: Recibido, then Entregado or Anulado. */
export function statusSteps(status: OrderStatus): { key: OrderStatus; done: boolean }[] {
  if (status === "cancelled") return [{ key: "received", done: true }, { key: "cancelled", done: true }];
  return [
    { key: "received", done: true },
    { key: "delivered", done: status === "delivered" },
  ];
}

/**
 * Schema 21: where an open order stands. `received`: on the board, not started (the member may
 * still call it off); `preparing`: the bar pressed «Empezar»; `ready`: handed over; `cancelled`.
 */
export type OrderStage = "received" | "preparing" | "ready" | "cancelled";
export function stageOf(order: Pick<MemberOrderView, "status" | "acceptedAt">): OrderStage {
  if (order.status === "cancelled") return "cancelled";
  if (order.status === "delivered") return "ready";
  return order.acceptedAt ? "preparing" : "received";
}

/** The member may call the order off while it waits unstarted on the board. */
export function canCancel(order: Pick<MemberOrderView, "status" | "acceptedAt">): boolean {
  return stageOf(order) === "received";
}

/** The orders still waiting at the bar, oldest first. */
export function openOrders(orders: readonly MemberOrderView[]): MemberOrderView[] {
  return orders.filter((order) => order.status === "received").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
