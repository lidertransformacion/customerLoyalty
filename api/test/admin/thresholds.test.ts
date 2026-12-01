import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdminLoyaltyResponse, AdminOverviewResponse, AdminPointsResponse } from "@/src/contract/api";
import { COHORT_MIN_SIZE, DURATION_MIN_SAMPLE, FREQUENCY_MIN_MEMBERS, RATIO_MIN_BASE, TICKET_MIN_SAMPLE } from "@/src/data/rules";

import { businessDate, startOfBusinessDate } from "../../src/lib/time";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeMember, makePurchase, makeStaff } from "../helpers/factories";
import { signedInAdmin } from "./helpers";

/**
 * Every "Aún no hay datos suficientes" of design D, 1.3, just below its threshold and at it. One
 * member at a time joins the house of Usaquén, with a first visit 40 days ago and another 5 days
 * ago; the views, filtered by that house, are read at 4, 5, 9, 10, 19 and 20 members.
 */

let t: TestApp;
let admin: TestClient;
let cashierId: string;
let T: string;
let day: (n: number) => string;
const HOUR = 3_600_000;
const noon = (date: string) => new Date(startOfBusinessDate(date).getTime() + 12 * HOUR);

function addMonths(month: string, months: number): string {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + (mon - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}
function lastDayOf(month: string): string {
  return businessDate(new Date(startOfBusinessDate(`${addMonths(month, 1)}-01`).getTime() - 12 * HOUR));
}
function monthsBetween(from: string, to: string): number {
  const [a, b] = [from, to].map((date) => date.split("-").map(Number)) as [number[], number[]];
  return ((b[0] ?? 0) - (a[0] ?? 0)) * 12 + ((b[1] ?? 0) - (a[1] ?? 0));
}

beforeAll(async () => {
  t = await createTestApp();
  admin = (await signedInAdmin(t)).client;
  cashierId = (await makeStaff(t, { role: "cashier", storeIds: ["usaquen", "calle-85"] })).row.id;
  T = businessDate(t.clock.now());
  day = (n: number) => businessDate(new Date(startOfBusinessDate(T).getTime() + 12 * HOUR - n * 24 * HOUR));
  // somebody elsewhere, with the oldest movement of the ledger: 90 days ago
  const z = await makeMember(t, { name: "Zoe Lejana", homeStoreId: "calle-85", cerezas: 0 });
  await sql`UPDATE members SET created_at = ${noon(day(100))} WHERE id = ${z.row.id}`.execute(t.db);
  await makePurchase(t, z.row.id, { staffId: cashierId, storeId: "calle-85", amountCop: 20_000, at: noon(day(90)) });
});

afterAll(() => t.close());

describe("a number is printed from its threshold, never before", () => {
  it("ticket, frequency, durations, cohorts, fidelity and the active rates", async () => {
    let count = 0;
    for (const checkpoint of [4, 5, 9, 10, 19, 20]) {
      while (count < checkpoint) {
        count += 1;
        const member = await makeMember(t, { name: `Usa ${count} Quen`, homeStoreId: "usaquen", cerezas: 0 });
        await sql`UPDATE members SET created_at = ${noon(day(100))} WHERE id = ${member.row.id}`.execute(t.db);
        await makePurchase(t, member.row.id, { staffId: cashierId, storeId: "usaquen", amountCop: 20_000, at: noon(day(40)) });
        await makePurchase(t, member.row.id, { staffId: cashierId, storeId: "usaquen", amountCop: 20_000, at: noon(day(5)) });
      }
      const n = checkpoint;
      const at = `${n} members`;

      const overview = (await admin.get<AdminOverviewResponse>("/admin/analytics/overview", { query: { storeId: "usaquen", from: day(5), to: day(5) } })).body;
      expect(overview.ticket, at).toEqual(n >= TICKET_MIN_SAMPLE ? { averageCop: 20_000, medianCop: 20_000, purchases: n } : { averageCop: null, medianCop: null, purchases: n });

      const loyalty = (await admin.get<AdminLoyaltyResponse>("/admin/analytics/loyalty", { query: { storeId: "usaquen" } })).body;
      expect(loyalty.frequency, at).toEqual(
        n >= FREQUENCY_MIN_MEMBERS ? { purchasesPerMember: 1, medianPurchases: 1, purchasingMembers: n } : { purchasesPerMember: null, medianPurchases: null, purchasingMembers: n },
      );
      const durationsShown = n >= DURATION_MIN_SAMPLE;
      expect(loyalty.firstPurchase, at).toEqual({ medianDays: durationsShown ? 60 : null, reached: n, notYet: 0, sufficient: durationsShown });
      expect(loyalty.secondVisit, at).toEqual({ medianDays: durationsShown ? 35 : null, reached: n, notYet: 0, sufficient: durationsShown });

      const ratioShown = n >= RATIO_MIN_BASE;
      expect(loyalty.fidelity.ratio, at).toEqual({ numerator: 0, denominator: n, value: ratioShown ? 0 : null, sufficient: ratioShown, reason: ratioShown ? null : "small_base" });
      expect(loyalty.active30, at).toEqual({ numerator: n, denominator: n, value: ratioShown ? 1 : null, sufficient: ratioShown, reason: ratioShown ? null : "small_base" });
      expect(loyalty.active90, at).toEqual({ numerator: n, denominator: n, value: ratioShown ? 1 : null, sufficient: ratioShown, reason: ratioShown ? null : "small_base" });

      const cohortMonth = day(40).slice(0, 7);
      const cohort = loyalty.cohorts.find((row) => row.cohort === cohortMonth);
      const cohortShown = n >= COHORT_MIN_SIZE;
      const back = monthsBetween(cohortMonth, day(5).slice(0, 7));
      expect(cohort, at).toEqual({
        cohort: cohortMonth,
        size: n,
        sufficient: cohortShown,
        retained: [1, 2, 3, 4, 5].map((k) => (cohortShown && lastDayOf(addMonths(cohortMonth, k)) <= T ? (k === back ? n : 0) : null)),
      });
    }
  });

  it("the 90-day active rate waits for 90 days of programme", async () => {
    // the programme started 100 days ago: as of 11 days ago it was 90 days old, as of 12 days ago 89
    const at90 = (await admin.get<AdminLoyaltyResponse>("/admin/analytics/loyalty", { query: { storeId: "usaquen", to: day(11) } })).body;
    expect(at90.scope.daysSinceStart).toBe(90);
    expect(at90.active90).toMatchObject({ sufficient: true, reason: null });
    const at89 = (await admin.get<AdminLoyaltyResponse>("/admin/analytics/loyalty", { query: { storeId: "usaquen", to: day(12) } })).body;
    expect(at89.active90).toMatchObject({ sufficient: false, reason: "short_history", value: null });
  });

  it("the redemption rate waits for 30 days of programme and some cerezas issued", async () => {
    const at30 = (await admin.get<AdminPointsResponse>("/admin/analytics/points", { query: { from: day(71), to: day(71) } })).body;
    expect(at30.scope.daysSinceStart).toBe(30);
    expect(at30.redemptionRate).toMatchObject({ numerator: 0, sufficient: true, value: 0 });
    expect(at30.redemptionRate.denominator).toBeGreaterThan(0);
    const at29 = (await admin.get<AdminPointsResponse>("/admin/analytics/points", { query: { from: day(72), to: day(72) } })).body;
    expect(at29.redemptionRate).toMatchObject({ sufficient: false, reason: "short_history", value: null });
    // before anything was issued there is nothing to divide
    const before = (await admin.get<AdminPointsResponse>("/admin/analytics/points", { query: { from: day(95), to: day(95) } })).body;
    expect(before.redemptionRate).toMatchObject({ numerator: 0, denominator: 0, reason: "no_data" });
  });
});
