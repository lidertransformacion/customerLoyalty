import { describe, expect, it } from "vitest";

import type { MemberTierView } from "@/src/contract/api";
import { pesos } from "@/src/format";
import { copy } from "@/src/i18n/strings";

import { cardStates, joinParts, multiplierTimes, needsLine, niceCeil, progressLine, tierChart, tierDate, tierProgress } from "./tier";

const text = copy.tiers;

function view(over: Partial<MemberTierView> = {}): MemberTierView {
  return {
    current: "cafe",
    since: "2026-11-01T15:00:00.000Z",
    graceUntil: null,
    qualified: "cafe",
    multiplierPermille: 1000,
    window: { days: 90, from: "2026-09-02", to: "2026-11-30" },
    activity: { visits: 8, spendCop: 380_000, stores: 1 },
    next: { tier: "plata", minVisits: 12, minSpendCop: 600_000, minStores: 1, multiplierPermille: 1100 },
    keep: { minVisits: 0, minSpendCop: 0, minStores: 0 },
    series: [
      { month: "2026-06", visits: 0, spendCop: 0 },
      { month: "2026-07", visits: 0, spendCop: 0 },
      { month: "2026-08", visits: 1, spendCop: 40_000 },
      { month: "2026-09", visits: 2, spendCop: 90_000 },
      { month: "2026-10", visits: 3, spendCop: 140_000 },
      { month: "2026-11", visits: 3, spendCop: 150_000 },
    ],
    graceDays: 30,
    ...over,
  };
}

describe("how far the next card is", () => {
  it("says what is missing, both conditions, in one line", () => {
    expect(progressLine(view(), text, pesos, copy.months)).toBe(`Te faltan 4 visitas y ${pesos(220_000)} para Plata.`);
  });

  it("leaves out a condition already met", () => {
    expect(progressLine(view({ activity: { visits: 12, spendCop: 500_000, stores: 1 } }), text, pesos, copy.months)).toBe(`Te faltan ${pesos(100_000)} para Plata.`);
    expect(progressLine(view({ activity: { visits: 11, spendCop: 900_000, stores: 1 } }), text, pesos, copy.months)).toBe("Te falta 1 visita para Plata.");
  });

  it("asks Negra for the second house", () => {
    const line = progressLine(
      view({ current: "oro", activity: { visits: 50, spendCop: 4_000_000, stores: 1 }, next: { tier: "negra", minVisits: 45, minSpendCop: 3_500_000, minStores: 2, multiplierPermille: 1500 } }),
      text,
      pesos,
      copy.months,
    );
    expect(line).toBe("Te falta 1 casa más para Negra.");
  });

  it("says when the window already qualifies, at the top, and during the grace", () => {
    expect(progressLine(view({ activity: { visits: 12, spendCop: 600_000, stores: 1 } }), text, pesos, copy.months)).toBe("Ya cumples para Plata: sube con tu próxima compra.");
    expect(progressLine(view({ current: "negra", next: null }), text, pesos, copy.months)).toBe(text.atTop);
    expect(progressLine(view({ current: "oro", graceUntil: "2026-12-30" }), text, pesos, copy.months)).toBe("Tu tarjeta Oro se mantiene hasta el 30 dic 2026.");
  });

  it("measures each condition's share", () => {
    expect(tierProgress(view()).shares).toEqual({ visits: 8 / 12, spend: 380_000 / 600_000, stores: 1 });
    expect(tierProgress(view({ next: null })).next).toBeNull();
  });

  it("joins parts the Spanish way", () => {
    expect(joinParts(["a"], "y")).toBe("a");
    expect(joinParts(["a", "b", "c"], "y")).toBe("a, b y c");
  });
});

describe("the words of the cards", () => {
  it("writes the multiplier with two decimals in the reader's language", () => {
    expect(multiplierTimes(1100)).toBe("1,10");
    expect(multiplierTimes(1500, "en")).toBe("1.50");
    expect(multiplierTimes(900)).toBe("1,00");
  });

  it("names what each card asks, and Café asks nothing", () => {
    expect(needsLine({ tier: "cafe", minVisits: 0, minSpendCop: 0, minStores: 0 }, text, pesos)).toBe(text.everyoneStarts);
    expect(needsLine({ tier: "negra", minVisits: 45, minSpendCop: 3_500_000, minStores: 2 }, text, pesos)).toBe(`45 visitas · ${pesos(3_500_000)} · 2 casas`);
  });

  it("places the four miniatures around the member's card", () => {
    expect(cardStates("oro")).toEqual([
      { tier: "cafe", state: "reached" },
      { tier: "plata", state: "reached" },
      { tier: "oro", state: "current" },
      { tier: "negra", state: "locked" },
    ]);
  });

  it("writes a business date plainly", () => {
    expect(tierDate("2027-01-05", copy.months)).toBe("5 ene 2027");
  });
});

describe("the chart", () => {
  it("spreads the next card's threshold over the window's months as the pace line", () => {
    const chart = tierChart(view(), copy.months);
    expect(chart.paceVisits).toBe(4);
    expect(chart.paceSpend).toBe(200_000);
    expect(chart.months.map((month) => month.label)).toEqual(["jun", "jul", "ago", "sep", "oct", "nov"]);
    expect(chart.maxVisits).toBeGreaterThanOrEqual(4);
    expect(chart.maxSpend).toBeGreaterThanOrEqual(200_000);
  });

  it("has no pace at Negra and never a zero scale", () => {
    const chart = tierChart(view({ next: null, series: [{ month: "2026-11", visits: 0, spendCop: 0 }] }), copy.months);
    expect(chart.paceVisits).toBeNull();
    expect(chart.maxVisits).toBeGreaterThan(0);
    expect(chart.maxSpend).toBeGreaterThan(0);
  });

  it("rounds a scale up to a readable step", () => {
    expect(niceCeil(4.4)).toBe(5);
    expect(niceCeil(220_000)).toBe(250_000);
    expect(niceCeil(0)).toBe(1);
  });
});
