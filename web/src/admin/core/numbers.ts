/**
 * How the panel writes its numbers, for a Colombian reader: thousands with a dot, decimals with
 * a comma, pesos with `$`. Integers and pesos come from `src/format.ts`; this file adds
 * percentages, ratios, comparisons and the short forms an axis needs.
 */

import type { Ratio } from "@/src/contract/api";
import { formatInteger, pesos, withSign } from "@/src/format";

/** "42%", "41,9%" below 10 points of precision, "0,4%" for tiny shares. Null gives "—". */
export function percent(value: number | null | undefined, digits?: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const pct = value * 100;
  const tenth = Math.round(pct * 10) / 10;
  const places = digits ?? (Math.abs(tenth) < 10 && tenth !== Math.round(tenth) ? 1 : 0);
  return `${pct.toLocaleString("es-CO", { minimumFractionDigits: places, maximumFractionDigits: places })}%`;
}

/** A count: "1.248". Null gives "—". */
export function count(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value < 0 ? `−${formatInteger(-value)}` : formatInteger(value);
}

/** Pesos: "$12.500". Null gives "—". Rounded to the peso. */
export function money(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return pesos(Math.round(value));
}

/** A decimal with at most `digits` places: "83,3". */
export function decimal(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toLocaleString("es-CO", { maximumFractionDigits: digits });
}

/** For an axis: "$850 mil", "$1,2 M", "$12 M". Plain counts: "1,2 mil" from 10.000. */
export function shortMoney(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? "−" : "";
  if (abs >= 1_000_000) return `${sign}$${decimal(abs / 1_000_000, abs >= 10_000_000 ? 0 : 1)} M`;
  if (abs >= 1_000) return `${sign}$${decimal(abs / 1_000, 0)} mil`;
  return `${sign}$${decimal(abs, 0)}`;
}

export function shortCount(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? "−" : "";
  if (abs >= 1_000_000) return `${sign}${decimal(abs / 1_000_000, 1)} M`;
  if (abs >= 10_000) return `${sign}${decimal(abs / 1_000, 1)} mil`;
  return `${sign}${formatInteger(abs)}`;
}

/**
 * A tick of a count axis that can go below zero (the cerezas chart: redeemed hang down, and a day
 * whose reversals outweigh its purchases is negative). Below the zero line keeps its "−": the
 * axis shows the flow, and a bare "200" under zero would read as cerezas coming in.
 */
export function axisCount(value: number): string {
  return Object.is(value, -0) ? "0" : shortCount(value);
}

/** "14 de 31". */
export function xOfY(numerator: number, denominator: number, of: string): string {
  return `${count(numerator)} ${of} ${count(denominator)}`;
}

export type RatioReading =
  /** Enough data: the big number and "x de y" under it. */
  | { kind: "value"; value: number; big: string; detail: string }
  /** Not enough yet: only "x de y", and why. */
  | { kind: "insufficient"; detail: string; reason: Ratio["reason"] };

/** What a tile prints for a ratio. A ratio is never printed as a percentage while it is insufficient. */
export function readRatio(ratio: Ratio, of: string): RatioReading {
  const detail = xOfY(ratio.numerator, ratio.denominator, of);
  if (ratio.sufficient && ratio.value !== null && Number.isFinite(ratio.value)) {
    return { kind: "value", value: ratio.value, big: percent(ratio.value), detail };
  }
  return { kind: "insufficient", detail, reason: ratio.reason };
}

export type Change = { direction: "up" | "down" | "flat"; text: string } | null;

/**
 * The change against the previous period, as a signed percentage ("+12%", "−8%", "igual").
 * Null when there is nothing to compare with (no previous period, or it was zero).
 */
export function change(current: number | null, previous: number | null | undefined, flatText: string): Change {
  if (current === null || previous === null || previous === undefined) return null;
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  const delta = (current - previous) / Math.abs(previous);
  if (Math.abs(delta) < 0.005) return { direction: "flat", text: flatText };
  const text = percent(Math.abs(delta), Math.abs(delta) < 0.1 ? 1 : 0);
  return delta > 0 ? { direction: "up", text: `+${text}` } : { direction: "down", text: `−${text}` };
}

/** A share 0..1 of `part` in `whole`, 0 when the whole is 0. */
export function share(part: number, whole: number): number {
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return 0;
  return Math.max(0, Math.min(1, part / whole));
}

/** A signed count: "+250", "−40", "0". */
export function withSignCount(value: number): string {
  return withSign(Math.round(value));
}
