/**
 * The comandas board, as plain functions: which tickets are new, which were handed over, what the
 * search finds, how long one has waited, which tickets this device should print by itself, and the
 * ticket as the Epson prints it. Pure: no window, no DOM, no clock of its own.
 */

import type { BoardOrderView } from "@/src/contract/api";
import { ORDER_FRESH_SECONDS } from "@/src/data/rules";

import type { TicketLine } from "../../print/epos";

export const ZONE = "America/Bogota";

/**
 * Minutes the bar needs for a «Pide y recoge» (`togo`) order before its pickup time. The same as the
 * shortest time the member can choose (`ORDER_PICKUP_MINUTES[0]`, «as soon as possible»), so such an
 * order takes its place in the line exactly like an order made in the store at that moment.
 */
export const TOGO_LEAD_MINUTES = 10;

/**
 * When an open order should be started, in ms: its arrival for `pickup` and `table` (they are wanted
 * now), and `pickupAt` minus `TOGO_LEAD_MINUTES` for `togo`. An unreadable time falls back to the arrival.
 */
export function makeByOf(order: Pick<BoardOrderView, "mode" | "createdAt" | "pickupAt">): number {
  const created = Date.parse(order.createdAt);
  if (order.mode !== "togo" || !order.pickupAt) return created;
  const pickup = Date.parse(order.pickupAt);
  return Number.isNaN(pickup) ? created : pickup - TOGO_LEAD_MINUTES * 60_000;
}

/**
 * The new ones, in the order to make them: by `makeByOf`, earliest first, then by arrival.
 * For `pickup` and `table` that is the old rule (oldest first: the one that has waited longest is
 * the first to make), since their make-by time is their arrival. A `togo` order sits among them at
 * its pickup time minus the lead: one due soonest comes first among the togo ones, and one collected
 * in an hour lets the orders of the people already in the store go ahead until its time comes.
 */
export function pendingOrders(orders: readonly BoardOrderView[]): BoardOrderView[] {
  return orders
    .filter((order) => order.status === "received")
    .sort((a, b) => makeByOf(a) - makeByOf(b) || a.createdAt.localeCompare(b.createdAt) || a.code.localeCompare(b.code));
}

/** The handed-over ones, the latest first. */
export function deliveredOrders(orders: readonly BoardOrderView[]): BoardOrderView[] {
  return orders.filter((order) => order.status === "delivered").sort((a, b) => (b.deliveredAt ?? "").localeCompare(a.deliveredAt ?? ""));
}

/** The cancelled ones, the latest first. */
export function cancelledOrders(orders: readonly BoardOrderView[]): BoardOrderView[] {
  return orders.filter((order) => order.status === "cancelled").sort((a, b) => (b.cancelledAt ?? "").localeCompare(a.cancelledAt ?? ""));
}

function fold(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/**
 * Search by code («a27», «A-27»), by table («4», «mesa 4»), or by a piece of the first name or of a
 * product. Accents and case do not matter.
 */
export function searchOrders(orders: readonly BoardOrderView[], query: string): BoardOrderView[] {
  const clean = fold(query.trim());
  if (!clean) return [...orders];
  const code = clean.replace(/[\s-]/g, "");
  const table = /^(mesa\s*)?(\d{1,3})$/.exec(clean)?.[2];
  return orders.filter((order) => {
    if (fold(order.code).replace("-", "") === code) return true;
    if (table !== undefined && order.table === Number(table)) return true;
    if (fold(order.memberFirstName).includes(clean)) return true;
    return order.lines.some((line) => fold(`${line.name} ${line.size ?? ""}`).includes(clean));
  });
}

/** How far this device's clock is from the server's, in ms (server minus device), from a board answer. */
export function clockSkew(serverTime: string, deviceNow: number): number {
  const server = Date.parse(serverTime);
  return Number.isNaN(server) ? 0 : server - deviceNow;
}

/** Whole minutes an order has waited, by the server's clock (`now` already corrected). */
export function minutesWaiting(order: Pick<BoardOrderView, "createdAt">, now: Date): number {
  const from = Date.parse(order.createdAt);
  if (Number.isNaN(from)) return 0;
  return Math.max(0, Math.floor((now.getTime() - from) / 60000));
}

/** An order wears «Nuevo» during its first minute (`ORDER_FRESH_SECONDS`). */
export function isFresh(order: Pick<BoardOrderView, "createdAt" | "status">, now: Date): boolean {
  const from = Date.parse(order.createdAt);
  return order.status === "received" && !Number.isNaN(from) && now.getTime() - from < ORDER_FRESH_SECONDS * 1000;
}

/** The ids among `orders` that are new since the last look: they make the board ring. */
export function newArrivals(known: ReadonlySet<string> | null, orders: readonly BoardOrderView[]): string[] {
  if (known === null) return [];
  return orders.filter((order) => order.status === "received" && !known.has(order.id)).map((order) => order.id);
}

/**
 * The orders whose ticket should come out by itself on this device now: new, never printed
 * anywhere, and not already tried from here (a printer without paper is not hammered). The server
 * still decides who prints (`POST /orders/:id/print { kind: "auto" }`): two devices never print one twice.
 */
export function ordersToPrint(orders: readonly BoardOrderView[], tried: ReadonlySet<string>): BoardOrderView[] {
  return pendingOrders(orders).filter((order) => order.printedAt === null && !tried.has(order.id));
}

/** The day of an ISO moment in the bar's own clock, as yyyy-mm-dd. */
export function dayOf(iso: string | null, zone = ZONE): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/** The hour of an ISO moment in the bar's own clock: «7:42 a. m.». */
export function hourOf(iso: string | null, zone = ZONE): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("es-CO", { timeZone: zone, hour: "numeric", minute: "2-digit", hour12: true }).format(date);
}

/** Day and hour for the history: «25 nov, 7:42 a. m.». */
export function momentOf(iso: string | null, zone = ZONE): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("es-CO", { timeZone: zone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(date);
}

/** A ticket is late after 10 minutes of waiting; a `togo` one, once its pickup time has come. */
export function isLate(order: Pick<BoardOrderView, "mode" | "createdAt" | "pickupAt">, now: Date): boolean {
  if (order.mode === "togo" && order.pickupAt) {
    const pickup = Date.parse(order.pickupAt);
    if (!Number.isNaN(pickup)) return now.getTime() >= pickup;
  }
  return minutesWaiting(order, now) >= 10;
}

export type WhereLabels = { table: (table: number) => string; pickup: string; togo: string };

/** Where the order goes: «Mesa 4», «Para recoger» or «PARA LLEVAR». */
export function whereText(order: Pick<BoardOrderView, "mode" | "table">, labels: WhereLabels): string {
  if (order.mode === "table" && order.table !== null) return labels.table(order.table);
  if (order.mode === "togo") return labels.togo;
  return labels.pickup;
}

/** «Recoge 4:35 p. m.» for a `togo` order, in the bar's clock; empty for the other modes. */
export function pickupText(order: Pick<BoardOrderView, "mode" | "pickupAt">, label: (hour: string) => string, zone = ZONE): string {
  if (order.mode !== "togo") return "";
  const hour = hourOf(order.pickupAt, zone);
  return hour ? label(hour) : "";
}

/** «2 × Latte · 12 oz». */
export function lineText(line: BoardOrderView["lines"][number]): string {
  return `${line.quantity} × ${line.name}${line.size ? ` · ${line.size}` : ""}`;
}

export type TicketLabels = WhereLabels & {
  house: string;
  store: string;
  fromApp: string;
  /** «Recoge 4:35 p. m.» */
  pickupAt: (hour: string) => string;
  total: string;
  payAtTill: string;
  /** Schema 18: the provider approved the card from the phone; the till charges nothing. */
  paidByCard: string;
  reprint: string;
  money: (cop: number) => string;
};

/** Schema 18: the bar hands a `paid` card order over without charging; anything else is paid at the till. */
export function paidByCard(order: Pick<BoardOrderView, "payment" | "paymentStatus">): boolean {
  return order.payment === "card" && order.paymentStatus === "paid";
}

/** The ticket of an order, top to bottom. `copy` says it is a reprint. */
export function ticketLines(order: BoardOrderView, labels: TicketLabels, copy = false): TicketLine[] {
  const lines: TicketLine[] = [
    { text: labels.house, size: "normal", bold: true, align: "center" },
    { text: labels.store, size: "small", align: "center" },
    { text: "", size: "small", rule: true, gap: 10 },
    { text: order.code, size: "huge", bold: true, align: "center", gap: 6 },
    { text: whereText(order, labels), size: "big", bold: true, align: "center", gap: 4 },
  ];
  const pickup = pickupText(order, labels.pickupAt);
  if (pickup) lines.push({ text: pickup, size: "big", bold: true, align: "center", gap: 4 });
  lines.push(
    { text: [hourOf(order.createdAt), labels.fromApp].filter(Boolean).join(" · "), size: "small", align: "center", gap: 4 },
    { text: "", size: "small", rule: true, gap: 10 },
  );
  if (order.memberFirstName) {
    lines.push({ text: order.memberFirstName, size: "big", bold: true });
    lines.push({ text: "", size: "small", rule: true, gap: 10 });
  }
  for (const line of order.lines) {
    lines.push({ text: lineText(line), size: "big", bold: true, gap: 4 });
    if (line.note) lines.push({ text: `   • ${line.note}`, size: "normal" });
  }
  lines.push({ text: "", size: "small", rule: true, gap: 10 });
  lines.push({ text: `${labels.total} ${labels.money(order.totalCop)}`, size: "normal", bold: true });
  lines.push({ text: paidByCard(order) ? labels.paidByCard : labels.payAtTill, size: "small", ...(paidByCard(order) ? { bold: true } : {}) });
  if (copy) {
    lines.push({ text: "", size: "small", rule: true, gap: 10 });
    lines.push({ text: labels.reprint, size: "small", align: "center" });
  }
  return lines;
}

/** A made-up order for the test ticket. */
export function sampleOrder(now: Date, name: string): BoardOrderView {
  return {
    id: "test",
    code: "A-0",
    storeId: "",
    businessDate: dayOf(now.toISOString()),
    mode: "pickup",
    table: null,
    pickupAt: null,
    status: "received",
    acceptedAt: null,
    lines: [{ itemId: "test", name, size: null, quantity: 1, unitPriceCop: 0, note: null }],
    totalCop: 0,
    payment: "till",
    paymentStatus: "none",
    createdAt: now.toISOString(),
    deliveredAt: null,
    cancelledAt: null,
    memberFirstName: "",
    cancelReason: null,
    printedAt: null,
    printCount: 0,
    updatedAt: now.toISOString(),
  };
}

/* ───────────────────────────── this device ───────────────────────────── */

/** What this device keeps: whether it prints new tickets by itself. The address is the store's, on the server. */
export type DevicePrinter = { auto: boolean };

/** Off until this device has printed once (a phone that only watches must not try to print every order and fail). */
export function readDevicePrinter(raw: unknown): DevicePrinter {
  return { auto: !!raw && typeof raw === "object" && (raw as { auto?: unknown }).auto === true };
}
