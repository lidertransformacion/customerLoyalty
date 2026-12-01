import { describe, expect, it } from "vitest";

import {
  addDays,
  bandAt,
  bands,
  barPath,
  column,
  columnPath,
  granularityFor,
  groupDays,
  heatStep,
  linePath,
  linear,
  niceCeil,
  niceDomain,
  niceStep,
  pointAt,
  pointX,
  stackSegments,
  subBands,
  weekStart,
  weekday,
} from "./chart-math";

describe("nice numbers", () => {
  it("rounds up to 1, 2, 2.5, 5 × 10^k", () => {
    expect(niceCeil(7)).toBe(10);
    expect(niceCeil(1.4)).toBe(2);
    expect(niceCeil(230)).toBe(250);
    expect(niceCeil(4_100)).toBe(5_000);
    expect(niceCeil(100)).toBe(100);
    expect(niceCeil(0)).toBe(1);
    expect(niceCeil(-5)).toBe(1);
  });

  it("chooses a round step", () => {
    expect(niceStep(100, 4)).toBe(25);
    expect(niceStep(1_000_000, 4)).toBe(250_000);
    expect(niceStep(7, 4)).toBe(2);
    expect(niceStep(0, 4)).toBe(1);
  });

  it("builds a domain from zero to a round top, with ticks", () => {
    const d = niceDomain([3, 17, 9]);
    expect(d.min).toBe(0);
    expect(d.max).toBeGreaterThanOrEqual(17);
    expect(d.ticks[0]).toBe(0);
    expect(d.ticks[d.ticks.length - 1]).toBe(d.max);
  });

  it("goes below zero for a negative day", () => {
    const d = niceDomain([120, -40, 60]);
    expect(d.min).toBeLessThan(0);
    expect(d.min).toBeLessThanOrEqual(-40);
    expect(d.ticks).toContain(0);
  });

  it("never gives fractional ticks to counts", () => {
    const d = niceDomain([1, 2, 1], { integer: true });
    expect(d.ticks.every((t) => Number.isInteger(t))).toBe(true);
  });

  it("has a usable domain with no data", () => {
    expect(niceDomain([])).toEqual({ min: 0, max: 1, ticks: [0, 1] });
    expect(niceDomain([0, 0])).toEqual({ min: 0, max: 1, ticks: [0, 1] });
  });
});

describe("scales and bands", () => {
  it("maps linearly and survives a flat domain", () => {
    const y = linear(0, 100, 200, 0);
    expect(y(0)).toBe(200);
    expect(y(50)).toBe(100);
    expect(linear(5, 5, 10, 20)(7)).toBe(10);
  });

  it("splits the width into bands with a gap of at least 2 px", () => {
    const b = bands(10, 300);
    expect(b).toHaveLength(10);
    const first = b[0]!;
    const second = b[1]!;
    expect(second.x - (first.x + first.width)).toBeGreaterThanOrEqual(2 - 1e-9);
    expect(b[9]!.x + b[9]!.width).toBeLessThanOrEqual(300);
    expect(bands(0, 300)).toEqual([]);
  });

  it("finds the band under the pointer, clamped", () => {
    expect(bandAt(0, 10, 300)).toBe(0);
    expect(bandAt(299, 10, 300)).toBe(9);
    expect(bandAt(500, 10, 300)).toBe(9);
    expect(bandAt(-10, 10, 300)).toBe(0);
    expect(bandAt(10, 0, 300)).toBe(-1);
  });

  it("splits a band for grouped columns", () => {
    const sub = subBands({ index: 0, x: 0, width: 22, center: 11 }, 2);
    expect(sub).toHaveLength(2);
    expect(sub[1]!.x - (sub[0]!.x + sub[0]!.width)).toBeCloseTo(2);
  });
});

describe("columns", () => {
  const domain = { min: 0, max: 100 };

  it("anchors on the zero line", () => {
    const c = column(50, domain, 200);
    expect(c).toEqual({ y: 100, height: 100, positive: true });
  });

  it("keeps a tiny value visible and a zero as a gap", () => {
    expect(column(0.1, domain, 200).height).toBe(2);
    expect(column(0, domain, 200).height).toBe(0);
  });

  it("hangs a negative value below zero", () => {
    const c = column(-20, { min: -50, max: 50 }, 100);
    expect(c.positive).toBe(false);
    expect(c.y).toBe(50);
    expect(c.height).toBe(20);
  });

  it("draws a path only when there is something to draw", () => {
    expect(columnPath(0, { y: 0, height: 0, positive: true }, 10)).toBe("");
    expect(columnPath(0, column(50, domain, 200), 10)).toMatch(/^M0 200V/);
    expect(columnPath(0, column(-20, { min: -50, max: 50 }, 100), 10)).toMatch(/^M0 50V/);
    expect(barPath(0, 0, 100, 10)).toBe("");
    expect(barPath(0, 0.5, 100, 10)).toMatch(/^M0 0H/);
  });
});

describe("lines", () => {
  it("breaks at a null instead of falling to zero", () => {
    expect(linePath([{ x: 0, y: 1 }, null, { x: 2, y: 3 }, { x: 3, y: 4 }])).toBe("M0 1M2 3L3 4");
    expect(linePath([])).toBe("");
  });

  it("spreads points and finds the nearest", () => {
    expect(pointX(0, 5, 400)).toBe(0);
    expect(pointX(4, 5, 400)).toBe(400);
    expect(pointX(0, 1, 400)).toBe(200);
    expect(pointAt(210, 5, 400)).toBe(2);
    expect(pointAt(9999, 5, 400)).toBe(4);
  });
});

describe("parts of a whole", () => {
  it("lays segments in order, leaves zeros out, and fills the width", () => {
    const s = stackSegments([50, 0, 30, 20], 202, 2);
    expect(s.map((x) => x.index)).toEqual([0, 2, 3]);
    const last = s[s.length - 1]!;
    expect(last.x + last.width).toBeCloseTo(202, 0);
    expect(s[0]!.share).toBeCloseTo(0.5);
  });

  it("keeps a tiny part visible", () => {
    const s = stackSegments([500, 1], 300, 2, 4);
    expect(s[1]!.width).toBeGreaterThanOrEqual(4);
  });

  it("draws nothing for an empty whole", () => {
    expect(stackSegments([0, 0], 300)).toEqual([]);
  });

  it("steps a heat share", () => {
    expect(heatStep(null)).toBeNull();
    expect(heatStep(0)).toBe(0);
    expect(heatStep(0.01)).toBe(1);
    expect(heatStep(1)).toBe(5);
    expect(heatStep(2)).toBe(5);
  });
});

describe("periods", () => {
  it("groups by day up to 31 days, by week up to 26 weeks, then by month", () => {
    expect(granularityFor(1)).toBe("day");
    expect(granularityFor(31)).toBe("day");
    expect(granularityFor(32)).toBe("week");
    expect(granularityFor(182)).toBe("week");
    expect(granularityFor(183)).toBe("month");
  });

  it("knows Mondays and adds days across months", () => {
    expect(weekday("2026-11-30")).toBe(0); // Monday
    expect(weekday("2026-11-29")).toBe(6); // Sunday
    expect(weekStart("2026-11-29")).toBe("2026-11-23");
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
  });

  it("adds days up into weeks and months, partial ends included", () => {
    const rows = ["2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30", "2026-12-01"].map((date, i) => ({ date, n: i + 1, cost: i === 4 ? null : 1 }));
    const weeks = groupDays(rows, ["n"], "week");
    expect(weeks.map((w) => [w.key, w.from, w.to, w.values.n])).toEqual([
      ["2026-11-23", "2026-11-27", "2026-11-29", 6],
      ["2026-11-30", "2026-11-30", "2026-12-01", 9],
    ]);
    const months = groupDays(rows, ["n", "cost"], "month");
    expect(months.map((m) => [m.key, m.values.n, m.values.cost])).toEqual([
      ["2026-11", 10, 4],
      ["2026-12", 5, null],
    ]);
    const total = groupDays(rows, ["n"], "day").reduce((sum, b) => sum + (b.values.n ?? 0), 0);
    expect(total).toBe(15);
  });
});
