import { describe, expect, it } from "vitest";

import {
  bogotaToday,
  clampRange,
  dayLabel,
  daysInRange,
  filterParams,
  isIsoDate,
  monthLabel,
  presetOf,
  presetRange,
  rangeLabel,
  readFilter,
} from "./range";

const TODAY = "2026-11-30";
const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const WORDS = { single: "El", from: "Del", to: "al" };

function params(values: Record<string, string>) {
  return new URLSearchParams(values);
}

describe("today in Bogotá", () => {
  it("is still the previous day late at night UTC", () => {
    expect(bogotaToday(new Date("2026-12-01T03:30:00Z"))).toBe("2026-11-30");
    expect(bogotaToday(new Date("2026-12-01T05:30:00Z"))).toBe("2026-12-01");
  });
});

describe("presets", () => {
  it("counts today in every range", () => {
    expect(presetRange("today", TODAY)).toEqual({ from: TODAY, to: TODAY });
    expect(presetRange("7d", TODAY)).toEqual({ from: "2026-11-24", to: TODAY });
    expect(daysInRange(presetRange("30d", TODAY))).toBe(30);
    expect(daysInRange(presetRange("90d", TODAY))).toBe(90);
    expect(presetRange("thisMonth", TODAY)).toEqual({ from: "2026-11-01", to: TODAY });
    expect(presetRange("lastMonth", TODAY)).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(presetRange("lastMonth", "2026-01-15")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  });

  it("recognises a preset from its dates", () => {
    expect(presetOf({ from: "2026-11-01", to: TODAY }, TODAY)).toBe("30d"); // 30 days of November are also "this month"; the first match wins
    expect(presetOf({ from: "2026-10-01", to: "2026-10-31" }, TODAY)).toBe("lastMonth");
    expect(presetOf({ from: "2026-10-05", to: "2026-10-09" }, TODAY)).toBe("custom");
  });
});

describe("the URL", () => {
  it("falls back to the last 30 days and every store", () => {
    expect(readFilter(params({}), TODAY)).toEqual({ from: "2026-11-01", to: TODAY, preset: "30d", storeId: null });
    expect(readFilter(params({ desde: "nope", hasta: "2026-11-01" }), TODAY).preset).toBe("30d");
  });

  it("reads dates and a known store", () => {
    const f = readFilter(params({ desde: "2026-10-01", hasta: "2026-10-31", sede: "zona-g" }), TODAY, ["zona-g", "calle-93"]);
    expect(f).toEqual({ from: "2026-10-01", to: "2026-10-31", preset: "lastMonth", storeId: "zona-g" });
  });

  it("drops a store that does not exist and a malformed slug", () => {
    expect(readFilter(params({ sede: "otra" }), TODAY, ["zona-g"]).storeId).toBeNull();
    expect(readFilter(params({ sede: "<script>" }), TODAY).storeId).toBeNull();
  });

  it("clamps a future end, swaps reversed dates and keeps at most 366 days", () => {
    expect(clampRange({ from: "2026-11-20", to: "2026-12-31" }, TODAY)).toEqual({ from: "2026-11-20", to: TODAY });
    expect(clampRange({ from: "2026-11-20", to: "2026-11-10" }, TODAY)).toEqual({ from: "2026-11-10", to: "2026-11-20" });
    const long = clampRange({ from: "2020-01-01", to: TODAY }, TODAY);
    expect(daysInRange(long)).toBe(366);
    expect(clampRange({ from: "2027-01-01", to: "2027-02-01" }, TODAY)).toEqual({ from: TODAY, to: TODAY });
  });

  it("rejects impossible dates", () => {
    expect(isIsoDate("2026-02-30")).toBe(false);
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(isIsoDate("30/11/2026")).toBe(false);
  });

  it("writes only what differs from the default, and never anything personal", () => {
    expect(filterParams({ ...presetRange("30d", TODAY), storeId: null }, TODAY)).toEqual({});
    expect(filterParams({ from: "2026-10-01", to: "2026-10-31", storeId: "calle-93" }, TODAY)).toEqual({ desde: "2026-10-01", hasta: "2026-10-31", sede: "calle-93" });
  });
});

describe("labels", () => {
  it("writes the range the way a person says it", () => {
    expect(rangeLabel({ from: "2026-11-01", to: "2026-11-30" }, MONTHS, WORDS)).toBe("Del 1 al 30 nov 2026");
    expect(rangeLabel({ from: "2026-10-15", to: "2026-11-14" }, MONTHS, WORDS)).toBe("Del 15 oct al 14 nov 2026");
    expect(rangeLabel({ from: "2025-12-20", to: "2026-01-03" }, MONTHS, WORDS)).toBe("Del 20 dic 2025 al 3 ene 2026");
    expect(rangeLabel({ from: TODAY, to: TODAY }, MONTHS, WORDS)).toBe("El 30 nov 2026");
  });

  it("writes days and months", () => {
    expect(dayLabel("2026-11-03", MONTHS, 2026)).toBe("3 nov");
    expect(dayLabel("2025-11-03", MONTHS, 2026)).toBe("3 nov 2025");
    expect(monthLabel("2026-11", MONTHS)).toBe("nov 2026");
  });
});
