/**
 * Geometry of the panel's charts: scales, ticks, bars, lines, segments and grouping by period.
 * Pure: numbers in, numbers and strings out. No DOM, no clock. The components in `../charts`
 * draw what this file computes.
 */

/* ------------------------------------------------------------------ */
/* Scales and ticks                                                    */
/* ------------------------------------------------------------------ */

/** The smallest "round" number (1, 2, 2.5, 5 × 10^k) at or above `value`. 0 and below give 1. */
export function niceCeil(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  const exponent = Math.floor(Math.log10(value));
  const base = 10 ** exponent;
  for (const step of [1, 2, 2.5, 5, 10]) {
    const candidate = step * base;
    if (candidate >= value - base * 1e-9) return roundClean(candidate);
  }
  return roundClean(10 * base);
}

function roundClean(value: number): number {
  return Number(value.toPrecision(12));
}

/** A tick step close to `span / count`, rounded to 1, 2, 2.5 or 5 × 10^k. */
export function niceStep(span: number, count: number): number {
  if (!Number.isFinite(span) || span <= 0 || count <= 0) return 1;
  const raw = span / count;
  const exponent = Math.floor(Math.log10(raw));
  const base = 10 ** exponent;
  const fraction = raw / base;
  const step = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return roundClean(step * base);
}

export type Domain = { min: number; max: number; ticks: number[] };

/**
 * A domain that holds every value, starts at zero (bars always do) and ends on a round tick.
 * Negative values give a domain below zero too (diverging columns). Integer data (counts) never
 * gets fractional ticks.
 */
export function niceDomain(values: readonly number[], options: { count?: number; integer?: boolean } = {}): Domain {
  const count = options.count ?? 4;
  const finite = values.filter((v) => Number.isFinite(v));
  const top = Math.max(0, ...finite);
  const bottom = Math.min(0, ...finite);
  if (top === 0 && bottom === 0) return { min: 0, max: 1, ticks: [0, 1] };
  let step = niceStep(top - bottom, count);
  if (options.integer) step = Math.max(1, Math.ceil(step));
  const max = top > 0 ? Math.ceil(top / step - 1e-9) * step : 0;
  const min = bottom < 0 ? Math.floor(bottom / step + 1e-9) * step : 0;
  const ticks: number[] = [];
  for (let t = min; t <= max + step * 1e-6; t += step) ticks.push(roundClean(t));
  return { min: roundClean(min), max: roundClean(max), ticks };
}

/** A linear map from `[d0, d1]` to `[r0, r1]`. A flat domain maps everything to `r0`. */
export function linear(d0: number, d1: number, r0: number, r1: number): (value: number) => number {
  const span = d1 - d0;
  if (span === 0) return () => r0;
  return (value) => r0 + ((value - d0) / span) * (r1 - r0);
}

/* ------------------------------------------------------------------ */
/* Bands (columns side by side)                                        */
/* ------------------------------------------------------------------ */

export type Band = { index: number; x: number; width: number; center: number };

/**
 * `count` equal bands across `width`, with a gap between them that is `gapRatio` of a step
 * (at least 2 px, the surface gap between fills). A band is never narrower than 1 px.
 */
export function bands(count: number, width: number, gapRatio = 0.3): Band[] {
  if (count <= 0 || width <= 0) return [];
  const step = width / count;
  const gap = Math.min(step - 1, Math.max(2, step * gapRatio));
  const bandWidth = Math.max(1, step - Math.max(0, gap));
  return Array.from({ length: count }, (_, index) => {
    const x = index * step + (step - bandWidth) / 2;
    return { index, x, width: bandWidth, center: x + bandWidth / 2 };
  });
}

/** Which band a pointer at `x` is over: the nearest one, clamped to the ends. -1 when there are none. */
export function bandAt(x: number, count: number, width: number): number {
  if (count <= 0 || width <= 0) return -1;
  const index = Math.floor((x / width) * count);
  return Math.max(0, Math.min(count - 1, index));
}

/** Splits a band into `series` sub-bands with a 2 px gap (grouped columns). */
export function subBands(band: Band, series: number, gap = 2): { x: number; width: number }[] {
  if (series <= 1) return [{ x: band.x, width: band.width }];
  const usable = Math.max(series, band.width - gap * (series - 1));
  const width = Math.max(1, usable / series);
  return Array.from({ length: series }, (_, i) => ({ x: band.x + i * (width + gap), width }));
}

/* ------------------------------------------------------------------ */
/* Columns anchored to the zero line                                   */
/* ------------------------------------------------------------------ */

export type ColumnRect = { y: number; height: number; positive: boolean };

/**
 * The vertical extent of a column for `value`, anchored on the zero line. A non-zero value is
 * at least `minHeight` tall so a 1 on a scale of 500 is still seen; zero has no height (a gap).
 */
export function column(value: number, domain: Pick<Domain, "min" | "max">, height: number, minHeight = 2): ColumnRect {
  const y = linear(domain.min, domain.max, height, 0);
  const zero = y(0);
  if (!Number.isFinite(value) || value === 0) return { y: zero, height: 0, positive: true };
  const end = y(value);
  let h = Math.abs(zero - end);
  if (h < minHeight) h = minHeight;
  return value > 0 ? { y: zero - h, height: h, positive: true } : { y: zero, height: h, positive: false };
}

/**
 * An SVG path of a column with its data end rounded (radius `r`) and its base square, so it sits
 * flat on the zero line. Upward columns round the top, downward ones the bottom.
 */
export function columnPath(x: number, rect: ColumnRect, width: number, r = 4): string {
  if (rect.height <= 0 || width <= 0) return "";
  const radius = Math.max(0, Math.min(r, width / 2, rect.height));
  const x0 = round2(x);
  const x1 = round2(x + width);
  const top = round2(rect.y);
  const bottom = round2(rect.y + rect.height);
  if (rect.positive) {
    return `M${x0} ${bottom}V${round2(rect.y + radius)}Q${x0} ${top} ${round2(x + radius)} ${top}H${round2(x + width - radius)}Q${x1} ${top} ${x1} ${round2(rect.y + radius)}V${bottom}Z`;
  }
  return `M${x0} ${top}V${round2(bottom - radius)}Q${x0} ${bottom} ${round2(x + radius)} ${bottom}H${round2(x + width - radius)}Q${x1} ${bottom} ${x1} ${round2(bottom - radius)}V${top}Z`;
}

/** A horizontal bar of `fraction` (0..1) of `width`, rounded at its data end, square at the start. */
export function barPath(y: number, fraction: number, width: number, height: number, r = 4): string {
  const length = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0)) * width;
  if (length <= 0 || height <= 0) return "";
  const w = Math.max(length, 2);
  const radius = Math.max(0, Math.min(r, height / 2, w));
  const y0 = round2(y);
  const y1 = round2(y + height);
  return `M0 ${y0}H${round2(w - radius)}Q${round2(w)} ${y0} ${round2(w)} ${round2(y + radius)}V${round2(y + height - radius)}Q${round2(w)} ${y1} ${round2(w - radius)} ${y1}H0Z`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/* ------------------------------------------------------------------ */
/* Lines                                                               */
/* ------------------------------------------------------------------ */

export type Point = { x: number; y: number };

/**
 * An SVG path through the points. A null value breaks the line (a gap, not a fall to zero).
 */
export function linePath(points: readonly (Point | null)[]): string {
  let path = "";
  let pen = false;
  for (const point of points) {
    if (!point) {
      pen = false;
      continue;
    }
    path += `${pen ? "L" : "M"}${round2(point.x)} ${round2(point.y)}`;
    pen = true;
  }
  return path;
}

/** The x of point `index` of `count` spread across `width` (centered when there is one). */
export function pointX(index: number, count: number, width: number): number {
  if (count <= 1) return width / 2;
  return (index / (count - 1)) * width;
}

/** The index of the point nearest to `x`. */
export function pointAt(x: number, count: number, width: number): number {
  if (count <= 0) return -1;
  if (count === 1 || width <= 0) return 0;
  const index = Math.round((x / width) * (count - 1));
  return Math.max(0, Math.min(count - 1, index));
}

/* ------------------------------------------------------------------ */
/* Parts of a whole                                                    */
/* ------------------------------------------------------------------ */

export type Segment = { index: number; x: number; width: number; value: number; share: number };

/**
 * Segments of one stacked bar across `width`, in the order given, with a `gap` between filled
 * segments. Zero values get no segment. A non-zero segment is at least `minWidth` wide, taken
 * from the others in proportion, so a 1 of 500 can still be seen and tapped.
 */
export function stackSegments(values: readonly number[], width: number, gap = 2, minWidth = 4): Segment[] {
  const total = values.reduce((sum, v) => sum + Math.max(0, v), 0);
  if (total <= 0 || width <= 0) return [];
  const present = values.map((v, index) => ({ v: Math.max(0, v), index })).filter((s) => s.v > 0);
  const usable = Math.max(0, width - gap * (present.length - 1));
  let widths = present.map((s) => (s.v / total) * usable);
  const small = widths.map((w) => w < minWidth);
  const smallCount = small.filter(Boolean).length;
  if (smallCount > 0 && smallCount < widths.length && usable > minWidth * present.length) {
    const reserved = minWidth * smallCount;
    const largeTotal = widths.reduce((sum, w, i) => (small[i] ? sum : sum + w), 0);
    widths = widths.map((w, i) => (small[i] ? minWidth : (w / largeTotal) * (usable - reserved)));
  }
  let x = 0;
  return present.map((s, i) => {
    const segment: Segment = { index: s.index, x: round2(x), width: round2(widths[i] ?? 0), value: s.v, share: s.v / total };
    x += (widths[i] ?? 0) + gap;
    return segment;
  });
}

/** One of `steps` intensities for a share 0..1 (heat grid); null stays null. */
export function heatStep(share: number | null, steps = 5): number | null {
  if (share === null || !Number.isFinite(share)) return null;
  const clamped = Math.max(0, Math.min(1, share));
  if (clamped === 0) return 0;
  return Math.max(1, Math.ceil(clamped * steps));
}

/* ------------------------------------------------------------------ */
/* Grouping days into weeks and months                                 */
/* ------------------------------------------------------------------ */

export type Granularity = "day" | "week" | "month";

/** Days up to 31: by day. Up to 26 weeks: by week. Beyond: by month (design D 5.2). */
export function granularityFor(days: number): Granularity {
  if (days <= 31) return "day";
  if (days <= 26 * 7) return "week";
  return "month";
}

/** Day of the week of an ISO date, 0 = Monday … 6 = Sunday. Calendar arithmetic, no time zone. */
export function weekday(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return (day + 6) % 7;
}

/** `iso` plus `days` calendar days. */
export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

/** The Monday of the week of `iso`. */
export function weekStart(iso: string): string {
  return addDays(iso, -weekday(iso));
}

export type Bucket<T> = {
  /** First and last day of the range that fall in the bucket. */
  from: string;
  to: string;
  /** Week start (Monday), month (`YYYY-MM`) or the day itself. */
  key: string;
  values: T;
};

/**
 * Adds up the numeric fields `fields` of daily rows into weeks (Monday to Sunday) or months.
 * The first and last buckets can be partial: `from` and `to` say which days they hold.
 * A null in any day makes that field null in its bucket (an unknown cost stays unknown).
 */
export function groupDays<Row extends { date: string }, K extends keyof Row & string>(
  rows: readonly Row[],
  fields: readonly K[],
  granularity: Granularity,
): Bucket<Record<K, number | null>>[] {
  const out: Bucket<Record<K, number | null>>[] = [];
  for (const row of rows) {
    const key = granularity === "day" ? row.date : granularity === "week" ? weekStart(row.date) : row.date.slice(0, 7);
    let bucket = out[out.length - 1];
    if (!bucket || bucket.key !== key) {
      const values = {} as Record<K, number | null>;
      for (const f of fields) values[f] = 0;
      bucket = { key, from: row.date, to: row.date, values };
      out.push(bucket);
    }
    bucket.to = row.date;
    for (const f of fields) {
      const v = row[f] as unknown;
      const current = bucket.values[f];
      bucket.values[f] = typeof v === "number" && current !== null ? current + v : null;
    }
  }
  return out;
}
