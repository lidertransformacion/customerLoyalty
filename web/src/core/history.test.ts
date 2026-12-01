import type { LedgerEntryView } from "@/src/contract/api";
import { describe, expect, it } from "vitest";

import { dayBefore, dayKey, historyDays, historyItems, relativeDay } from "./history";

const TZ = "America/Bogota";

function row(over: Partial<LedgerEntryView> & Pick<LedgerEntryView, "id" | "kind" | "delta">): LedgerEntryView {
  return { at: "2026-11-30T20:00:00.000Z", balanceAfter: 0, storeId: null, purchaseId: null, redemptionId: null, labelArgs: {}, storeName: null, ...over };
}

// newest first, the way `/me/home` and `/me/ledger` send them
const LEDGER: LedgerEntryView[] = [
  row({ id: "9", kind: "reversal", delta: -30, purchaseId: "p-2", storeId: "zona-g", storeName: "Zona G", at: "2026-11-30T22:00:00.000Z", labelArgs: { reverses: "purchase" } }),
  row({ id: "8", kind: "redemption", delta: -300, redemptionId: "r-1", storeId: "calle-93", storeName: "Calle 93", at: "2026-11-30T21:00:00.000Z", labelArgs: { rewardId: "cappuccino" } }),
  row({ id: "7", kind: "stamp_bonus", delta: 20, purchaseId: "p-1", storeId: "calle-93", storeName: "Calle 93", labelArgs: { stampKey: "place:calle-93", stampFamily: "place" } }),
  row({ id: "6", kind: "grain_bonus", delta: 60, purchaseId: "p-1", storeId: "calle-93", storeName: "Calle 93", labelArgs: { amountCop: 60000 } }),
  row({ id: "5", kind: "purchase", delta: 120, purchaseId: "p-1", storeId: "calle-93", storeName: "Calle 93", labelArgs: { amountCop: 120000 } }),
  row({ id: "4", kind: "purchase", delta: 30, purchaseId: "p-2", storeId: "zona-g", storeName: "Zona G", at: "2026-11-29T15:00:00.000Z", labelArgs: { amountCop: 30500 } }),
  row({ id: "1", kind: "welcome", delta: 100, at: "2026-11-28T03:00:00.000Z" }),
];

describe("historyItems: the ledger as statement lines", () => {
  it("joins the rows of one purchase into one line, with what it earned and why", () => {
    const items = historyItems(LEDGER);
    const purchase = items.find((item) => item.key === "purchase:p-1")!;
    expect(purchase.kind).toBe("purchase");
    expect(purchase.total).toBe(200);
    expect(purchase.amountCop).toBe(120000);
    expect(purchase.grainBonus).toBe(60);
    expect(purchase.stampBonus).toBe(20);
    expect(purchase.stamps).toEqual([{ key: "place:calle-93", family: "place" }]);
    expect(purchase.storeName).toBe("Calle 93");
    expect(purchase.entries.map((entry) => entry.id)).toEqual(["7", "6", "5"]);
  });

  it("keeps a purchase undone apart from the purchase, and a reward as its own line", () => {
    const items = historyItems(LEDGER);
    expect(items.map((item) => `${item.kind}:${item.total}`)).toEqual(["reversal:-30", "redemption:-300", "purchase:200", "purchase:30", "welcome:100"]);
    expect(items[1]!.rewardId).toBe("cappuccino");
  });

  it("says what a purchase paid of a pending balance, and what an undone one left owing", () => {
    const items = historyItems([
      row({ id: "3", kind: "debt_repayment", delta: -10, purchaseId: "p-3" }),
      row({ id: "2", kind: "purchase", delta: 25, purchaseId: "p-3", labelArgs: { amountCop: 25000 } }),
      row({ id: "1", kind: "reversal", delta: 0, debtDelta: 10, purchaseId: "p-0" }),
    ]);
    expect(items[0]).toMatchObject({ kind: "purchase", total: 25, debtPaid: 10 });
    expect(items[1]).toMatchObject({ kind: "reversal", total: 0, debtLeft: 10 });
  });

  it("joins the card's bonus (schema 7) to its purchase", () => {
    const items = historyItems([
      row({ id: "3", kind: "tier_bonus", delta: 7, purchaseId: "p-4", labelArgs: { tier: "plata" } }),
      row({ id: "2", kind: "purchase", delta: 70, purchaseId: "p-4", labelArgs: { amountCop: 70000 } }),
    ]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "purchase", total: 77, tierBonus: 7, tier: "plata", amountCop: 70000 });
  });

  it("does not count a row twice when two pages overlap", () => {
    const items = historyItems([...LEDGER, LEDGER[2]!, LEDGER[4]!]);
    expect(items.find((item) => item.key === "purchase:p-1")!.total).toBe(200);
  });

  it("an empty ledger is an empty statement", () => {
    expect(historyItems([])).toEqual([]);
    expect(historyDays([], TZ)).toEqual([]);
  });
});

describe("historyDays: grouped by the member's own day", () => {
  it("cuts the days in the member's time zone, not in UTC", () => {
    // 03:00 UTC on the 28th is still the 27th in Bogotá
    expect(dayKey("2026-11-28T03:00:00.000Z", TZ)).toBe("2026-11-27");
    const days = historyDays(historyItems(LEDGER), TZ);
    expect(days.map((day) => [day.day, day.items.length])).toEqual([
      ["2026-11-30", 3],
      ["2026-11-29", 1],
      ["2026-11-27", 1],
    ]);
  });

  it("names today and yesterday, across a month", () => {
    expect(relativeDay("2026-11-30", "2026-11-30")).toBe("today");
    expect(relativeDay("2026-11-29", "2026-11-30")).toBe("yesterday");
    expect(relativeDay("2026-11-28", "2026-11-30")).toBeNull();
    expect(dayBefore("2026-12-01")).toBe("2026-11-30");
    expect(dayBefore("2027-01-01")).toBe("2026-12-31");
  });
});
