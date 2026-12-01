/**
 * The panel's date range and store filter: presets, the URL (`?desde=&hasta=&sede=`) and the
 * line that says which days are on screen. Pure: "today" is handed in (`bogotaToday(now)`).
 * The URL carries dates and a store slug only, never anything about a person.
 */

import { addDays } from "./chart-math";

export const RANGE_PRESETS = ["today", "7d", "30d", "90d", "thisMonth", "lastMonth", "custom"] as const;
export type RangePreset = (typeof RANGE_PRESETS)[number];

/** Business dates, inclusive. */
export type DateRange = { from: string; to: string };

export type PanelFilter = DateRange & { preset: RangePreset; storeId: string | null };

/** The API's limit on one range (design D 1.2). */
export const MAX_RANGE_DAYS = 366;
export const DEFAULT_PRESET: RangePreset = "30d";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** A real calendar date written `YYYY-MM-DD`. */
export function isIsoDate(value: string | null | undefined): value is string {
  if (!value || !ISO_DATE.test(value)) return false;
  return addDays(value, 0) === value;
}

/** Today's business date in Bogotá for the instant `now`. */
export function bogotaToday(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Days from `from` to `to`, both counted. */
export function daysInRange(range: DateRange): number {
  const a = Date.parse(`${range.from}T00:00:00Z`);
  const b = Date.parse(`${range.to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

function monthStart(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

/** The dates of a preset as of `today`. `custom` falls back to the default. */
export function presetRange(preset: RangePreset, today: string): DateRange {
  switch (preset) {
    case "today":
      return { from: today, to: today };
    case "7d":
      return { from: addDays(today, -6), to: today };
    case "90d":
      return { from: addDays(today, -89), to: today };
    case "thisMonth":
      return { from: monthStart(today), to: today };
    case "lastMonth": {
      const end = addDays(monthStart(today), -1);
      return { from: monthStart(end), to: end };
    }
    case "30d":
    case "custom":
    default:
      return { from: addDays(today, -29), to: today };
  }
}

/** Which preset a range is, as of `today`; `custom` when none matches. */
export function presetOf(range: DateRange, today: string): RangePreset {
  for (const preset of RANGE_PRESETS) {
    if (preset === "custom") continue;
    const r = presetRange(preset, today);
    if (r.from === range.from && r.to === range.to) return preset;
  }
  return "custom";
}

/**
 * A range that the API accepts: a future `to` becomes today, `from` after `to` swaps them,
 * and more than 366 days keeps the last 366.
 */
export function clampRange(range: DateRange, today: string): DateRange {
  let { from, to } = range;
  if (from > to) [from, to] = [to, from];
  if (to > today) to = today;
  if (from > to) from = to;
  if (daysInRange({ from, to }) > MAX_RANGE_DAYS) from = addDays(to, -(MAX_RANGE_DAYS - 1));
  return { from, to };
}

type ParamsLike = { get(name: string): string | null };

/**
 * Reads the filter from the URL. Anything unreadable falls back to the default (last 30 days,
 * every store); a store that is not in `storeIds` is dropped.
 */
export function readFilter(params: ParamsLike, today: string, storeIds: readonly string[] | null = null): PanelFilter {
  const from = params.get("desde");
  const to = params.get("hasta");
  const sede = params.get("sede");
  const storeId = sede && SLUG.test(sede) && (storeIds === null || storeIds.length === 0 || storeIds.includes(sede)) ? sede : null;
  if (isIsoDate(from) && isIsoDate(to)) {
    const range = clampRange({ from, to }, today);
    return { ...range, preset: presetOf(range, today), storeId };
  }
  return { ...presetRange(DEFAULT_PRESET, today), preset: DEFAULT_PRESET, storeId };
}

/**
 * The URL parameters of a filter. The default range is left out, so a clean `/admin` stays
 * clean; any other range is written as two dates (a shared link shows the same days).
 */
export function filterParams(filter: Pick<PanelFilter, "from" | "to" | "storeId">, today: string): Record<string, string> {
  const out: Record<string, string> = {};
  const isDefault = presetOf(filter, today) === DEFAULT_PRESET;
  if (!isDefault) {
    out.desde = filter.from;
    out.hasta = filter.to;
  }
  if (filter.storeId) out.sede = filter.storeId;
  return out;
}

/**
 * "Del 1 al 30 nov 2026", "Del 15 oct al 14 nov 2026", "Del 20 dic 2025 al 3 ene 2026",
 * "El 30 nov 2026". `months` are the twelve short month names.
 */
export function rangeLabel(range: DateRange, months: readonly string[], words: { single: string; from: string; to: string }): string {
  const [fy, fm, fd] = range.from.split("-").map(Number) as [number, number, number];
  const [ty, tm, td] = range.to.split("-").map(Number) as [number, number, number];
  const month = (m: number) => months[m - 1] ?? "";
  if (range.from === range.to) return `${words.single} ${td} ${month(tm)} ${ty}`;
  if (fy === ty && fm === tm) return `${words.from} ${fd} ${words.to} ${td} ${month(tm)} ${ty}`;
  if (fy === ty) return `${words.from} ${fd} ${month(fm)} ${words.to} ${td} ${month(tm)} ${ty}`;
  return `${words.from} ${fd} ${month(fm)} ${fy} ${words.to} ${td} ${month(tm)} ${ty}`;
}

/** "3 nov", or "3 nov 2025" when the year is not `currentYear`. */
export function dayLabel(iso: string, months: readonly string[], currentYear?: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const base = `${d} ${months[m - 1] ?? ""}`;
  return currentYear !== undefined && y !== currentYear ? `${base} ${y}` : base;
}

/** "nov 2026" for `2026-11` or `2026-11-03`. */
export function monthLabel(iso: string, months: readonly string[]): string {
  const [y, m] = iso.split("-").map(Number) as [number, number];
  return `${months[m - 1] ?? ""} ${y}`;
}
