import type { LedgerEntryView } from "@/src/contract/api";
import { rewardById, type RewardId, type StampFamily, type Tier } from "@/src/data/rules";

/**
 * «Historial»: the member's ledger read as a bank statement. One line per purchase (with what it
 * earned and why: the ticket, the beans, a new stamp), one per reward, one per purchase undone, and
 * the rest as they came, grouped by the day they happened on.
 *
 * Nothing is computed that the server did not write: every number is the sum of the rows the server
 * sent. Pure: no clock (today is given), no window.
 */

export type HistoryKind = "purchase" | "reversal" | "redemption" | "returned" | "welcome" | "other";

export type HistoryItem = {
  /** Stable across pages: the purchase or redemption it is about, else the row id. */
  key: string;
  kind: HistoryKind;
  /** When it happened: the newest row of the group. */
  at: string;
  storeId: string | null;
  /** The display name the server sent ("Calle 93"), if any. */
  storeName: string | null;
  /** What it did to the cerezas, all its rows together. For a purchase, before any debt it paid. */
  total: number;
  /** The ticket, in pesos, when the server wrote it on the purchase row. */
  amountCop: number | null;
  grainBonus: number;
  prepaidBonus: number;
  /** Schema 7: the card's bonus on the ticket, and the card that paid it. */
  tierBonus: number;
  tier: Tier | null;
  stampBonus: number;
  /** The stamps a purchase left (each brought `STAMP_BONUS`). */
  stamps: { key: string; family: StampFamily }[];
  /** Cerezas of this purchase that went to pay a pending balance (schema 3). */
  debtPaid: number;
  /** What a purchase undone could not take back and was left owing. */
  debtLeft: number;
  rewardId: RewardId | null;
  /** The rows, newest first. */
  entries: LedgerEntryView[];
};

export type HistoryDay = { day: string; items: HistoryItem[] };

const PURCHASE_KINDS = new Set<LedgerEntryView["kind"]>(["purchase", "grain_bonus", "prepaid_bonus", "tier_bonus", "stamp_bonus", "debt_repayment"]);

function groupOf(entry: LedgerEntryView): { key: string; kind: HistoryKind } {
  if (entry.purchaseId) {
    if (entry.kind === "reversal") return { key: `reversal:${entry.purchaseId}`, kind: "reversal" };
    if (PURCHASE_KINDS.has(entry.kind)) return { key: `purchase:${entry.purchaseId}`, kind: "purchase" };
  }
  if (entry.kind === "reversal") return { key: `row:${entry.id}`, kind: "reversal" };
  if (entry.kind === "redemption") return { key: `row:${entry.id}`, kind: "redemption" };
  if (entry.kind === "redemption_release") return { key: `row:${entry.id}`, kind: "returned" };
  if (entry.kind === "welcome") return { key: `row:${entry.id}`, kind: "welcome" };
  return { key: `row:${entry.id}`, kind: "other" };
}

function rewardOf(entry: LedgerEntryView): RewardId | null {
  const id = entry.labelArgs?.rewardId;
  return id && rewardById(id) ? id : null;
}

/** The ledger rows (newest first, as the server sends them) as statement lines, newest first. */
export function historyItems(entries: readonly LedgerEntryView[]): HistoryItem[] {
  const items: HistoryItem[] = [];
  const byKey = new Map<string, HistoryItem>();
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const { key, kind } = groupOf(entry);
    let item = byKey.get(key);
    if (!item) {
      item = {
        key,
        kind,
        at: entry.at,
        storeId: entry.storeId,
        storeName: entry.storeName ?? null,
        total: 0,
        amountCop: null,
        grainBonus: 0,
        prepaidBonus: 0,
        tierBonus: 0,
        tier: null,
        stampBonus: 0,
        stamps: [],
        debtPaid: 0,
        debtLeft: 0,
        rewardId: rewardOf(entry),
        entries: [],
      };
      byKey.set(key, item);
      items.push(item);
    }
    item.entries.push(entry);
    if (!item.storeId && entry.storeId) item.storeId = entry.storeId;
    if (!item.storeName && entry.storeName) item.storeName = entry.storeName;
    if (Date.parse(entry.at) > Date.parse(item.at)) item.at = entry.at;
    if (entry.kind === "debt_repayment") {
      item.debtPaid += -entry.delta;
      continue;
    }
    item.total += entry.delta;
    if (entry.kind === "reversal") item.debtLeft += Math.max(0, entry.debtDelta ?? 0);
    if (entry.kind === "purchase" && typeof entry.labelArgs?.amountCop === "number") item.amountCop = entry.labelArgs.amountCop;
    if (entry.kind === "grain_bonus") item.grainBonus += entry.delta;
    if (entry.kind === "prepaid_bonus") item.prepaidBonus += entry.delta;
    if (entry.kind === "tier_bonus") {
      item.tierBonus += entry.delta;
      item.tier = entry.labelArgs?.tier ?? item.tier;
    }
    if (entry.kind === "stamp_bonus") {
      item.stampBonus += entry.delta;
      if (entry.labelArgs?.stampKey) item.stamps.push({ key: entry.labelArgs.stampKey, family: entry.labelArgs.stampFamily ?? "place" });
    }
  }
  return items;
}

/** `YYYY-MM-DD` of an instant in a time zone (the member's own, given by the screen). */
export function dayKey(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** The day before a `YYYY-MM-DD`. */
export function dayBefore(day: string): string {
  const at = new Date(`${day}T12:00:00.000Z`);
  at.setUTCDate(at.getUTCDate() - 1);
  return at.toISOString().slice(0, 10);
}

/** The lines grouped by the day they happened on, in the order given (newest first). */
export function historyDays(items: readonly HistoryItem[], timeZone: string): HistoryDay[] {
  const days: HistoryDay[] = [];
  for (const item of items) {
    const day = dayKey(item.at, timeZone);
    const last = days[days.length - 1];
    if (last && last.day === day) last.items.push(item);
    else days.push({ day, items: [item] });
  }
  return days;
}

/** "today", "yesterday" or null, for a day heading. */
export function relativeDay(day: string, today: string): "today" | "yesterday" | null {
  if (day === today) return "today";
  if (day === dayBefore(today)) return "yesterday";
  return null;
}
