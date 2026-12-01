import type { MemberTierView, TierLevelView, TierMonthView } from "@/src/contract/api";
import { TIERS, tierRank, type Tier } from "@/src/data/rules";
import type { copy } from "@/src/i18n/strings";

/**
 * The cards (schema 7) as the member's app words and draws them. Pure: no React, no DOM, no clock
 * (`today` is passed in). The server decides the card; this file only says how far the next one is
 * and shapes the six months of the chart.
 */

type TierText = (typeof copy)["tiers"];
type Months = readonly string[];

/** `×1,10` in Spanish, `×1.10` in English: two decimals, the way the owner wrote them. */
export function multiplierTimes(permille: number, locale: string = "es"): string {
  const value = (Math.max(1000, permille) / 1000).toFixed(2);
  return locale.startsWith("es") ? value.replace(".", ",") : value;
}

export type TierProgress = {
  next: Tier | null;
  visitsLeft: number;
  spendLeft: number;
  storesLeft: number;
  /** The window already holds every condition of the next card (it rises with the next purchase or the daily run). */
  ready: boolean;
  /** Each condition's share of the next card, 0 to 1 (1 at Negra). */
  shares: { visits: number; spend: number; stores: number };
};

function share(have: number, need: number): number {
  return need <= 0 ? 1 : Math.min(1, Math.max(0, have) / need);
}

export function tierProgress(view: Pick<MemberTierView, "next" | "activity">): TierProgress {
  const next = view.next;
  if (!next) return { next: null, visitsLeft: 0, spendLeft: 0, storesLeft: 0, ready: false, shares: { visits: 1, spend: 1, stores: 1 } };
  const visitsLeft = Math.max(0, next.minVisits - view.activity.visits);
  const spendLeft = Math.max(0, next.minSpendCop - view.activity.spendCop);
  const storesLeft = Math.max(0, next.minStores - view.activity.stores);
  return {
    next: next.tier,
    visitsLeft,
    spendLeft,
    storesLeft,
    ready: visitsLeft === 0 && spendLeft === 0 && storesLeft === 0,
    shares: { visits: share(view.activity.visits, next.minVisits), spend: share(view.activity.spendCop, next.minSpendCop), stores: share(view.activity.stores, next.minStores) },
  };
}

/** «a, b y c». */
export function joinParts(parts: readonly string[], and: string): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} ${and} ${parts.at(-1)}`;
}

/** `2026-12-30` as «30 dic 2026». */
export function tierDate(date: string, months: Months): string {
  const [y, m, d] = date.split("-").map(Number);
  return `${d ?? 1} ${months[(m ?? 1) - 1] ?? ""} ${y ?? ""}`.trim();
}

/**
 * The one line under the big card:
 *   in grace          «Tu tarjeta Oro se mantiene hasta el 30 dic 2026.»
 *   at Negra          «Tienes la tarjeta más alta de la casa…»
 *   ready             «Ya cumples para Plata: sube con tu próxima compra.»
 *   otherwise         «Te faltan 4 visitas y $220.000 para Plata.»
 */
export function progressLine(view: MemberTierView, text: TierText, pesos: (value: number) => string, months: Months): string {
  if (view.graceUntil) return text.grace(text.names[view.current], tierDate(view.graceUntil, months));
  const progress = tierProgress(view);
  if (!progress.next) return text.atTop;
  const nextName = text.names[progress.next];
  if (progress.ready) return text.ready(nextName);
  const parts: string[] = [];
  if (progress.visitsLeft > 0) parts.push(text.missingVisits(progress.visitsLeft));
  if (progress.spendLeft > 0) parts.push(pesos(progress.spendLeft));
  if (progress.storesLeft > 0) parts.push(text.missingStores(progress.storesLeft));
  const one = parts.length === 1 && (progress.visitsLeft === 1 || progress.storesLeft === 1);
  return text.missing(joinParts(parts, text.and), nextName, one);
}

export type CardState = "current" | "reached" | "locked";

/** The four miniatures in order, each with where the member stands. */
export function cardStates(current: Tier): { tier: Tier; state: CardState }[] {
  return TIERS.map((tier) => ({ tier, state: tier === current ? "current" : tierRank(tier) < tierRank(current) ? "reached" : "locked" }));
}

/** What a card asks, as one short line («24 visitas · $1.500.000»). Café asks nothing. */
export function needsLine(level: Pick<TierLevelView, "tier" | "minVisits" | "minSpendCop" | "minStores">, text: TierText, pesos: (value: number) => string): string {
  if (level.tier === "cafe") return text.everyoneStarts;
  return text.needs(level.minVisits, pesos(level.minSpendCop), level.minStores);
}

export type ChartMonth = TierMonthView & { label: string };

export type TierChart = {
  months: ChartMonth[];
  /** What the next card asks per month (its 90-day threshold over three months); null at Negra. */
  paceVisits: number | null;
  paceSpend: number | null;
  /** The top of each scale: at least the pace, rounded up to a readable step. */
  maxVisits: number;
  maxSpend: number;
};

/** A scale's top: the next 1-2-5 step at or above the value. */
export function niceCeil(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * power >= value) return step * power;
  return 10 * power;
}

/**
 * The chart of «Tu tarjeta»: monthly visits (bars) and spend (line) for the last six months against
 * the pace of the next card. The pace is the window's threshold spread over the window's months
 * (90 days: a third per month), so a member above the line every month gets there.
 */
export function tierChart(view: Pick<MemberTierView, "series" | "next" | "window">, months: Months): TierChart {
  const perMonth = view.window.days / 30;
  const paceVisits = view.next ? Math.round((view.next.minVisits / perMonth) * 10) / 10 : null;
  const paceSpend = view.next ? Math.round(view.next.minSpendCop / perMonth) : null;
  const shaped = view.series.map((month) => {
    const index = Number(month.month.slice(5, 7)) - 1;
    return { ...month, label: months[index] ?? month.month };
  });
  const topVisits = Math.max(paceVisits ?? 0, ...shaped.map((month) => month.visits), 1);
  const topSpend = Math.max(paceSpend ?? 0, ...shaped.map((month) => month.spendCop), 1);
  return { months: shaped, paceVisits, paceSpend, maxVisits: niceCeil(topVisits * 1.1), maxSpend: niceCeil(topSpend * 1.1) };
}

/** The year an account was made, for «Miembro desde 2026». */
export function memberYear(iso: string): string {
  return iso.slice(0, 4);
}
