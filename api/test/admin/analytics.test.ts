import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdminLoyaltyResponse, AdminOperationsResponse, AdminOverviewResponse, AuditRow, Page } from "@/src/contract/api";

import { withMemberLock } from "../../src/db/tx";
import { reversePurchase } from "../../src/domain/purchases";
import { audit } from "../../src/lib/audit";
import { businessDate, startOfBusinessDate } from "../../src/lib/time";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeCounterRedemption, makeMember, makePilotStore, makePurchase, makeStaff, type TestMember, type TestStaff } from "../helpers/factories";
import { auditRows, signedInAdmin } from "./helpers";

/**
 * The definitions of design D, part 1.3, against a history laid out over the last 120 days:
 * fidelity (who is in the base, what counts as a return), visit days (two stores, one day; the
 * Bogotá midnight), the durations, the weekly line, recency, cohorts, the previous period, and the
 * operations view with its flags and its audit row.
 */

let t: TestApp;
let admin: TestClient;
let adminId: string;
let cashier: TestStaff;
let other: TestStaff;
let T: string;
const members: Record<string, TestMember> = {};

const HOUR = 3_600_000;
/** The business date `n` days before today. */
let day: (n: number) => string;
const noon = (date: string, plusMs = 0) => new Date(startOfBusinessDate(date).getTime() + 12 * HOUR + plusMs);

async function buy(name: string, date: string, options: { storeId?: string; staffId?: string; at?: Date } = {}) {
  const member = members[name];
  if (!member) throw new Error(name);
  return makePurchase(t, member.row.id, { staffId: options.staffId ?? cashier.row.id, storeId: options.storeId ?? "calle-93", amountCop: 20_000, at: options.at ?? noon(date) });
}

const loyalty = (query: Record<string, string> = {}) => admin.get<AdminLoyaltyResponse>("/admin/analytics/loyalty", { query });
const overview = (query: Record<string, string> = {}) => admin.get<AdminOverviewResponse>("/admin/analytics/overview", { query });

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  const signedIn = await signedInAdmin(t, { name: "Admin Analítica" });
  admin = signedIn.client;
  adminId = signedIn.row.id;
  // an account from before 0003, without her own cedula on file: the panel flags it
  cashier = await makeStaff(t, { role: "cashier", name: "Camila Caja", storeIds: ["calle-93", "zona-g"], cedula: null });
  other = await makeStaff(t, { role: "cashier", name: "Otro Cajero", storeIds: ["calle-93"], cedula: "1098765432" });

  const now = t.clock.now();
  T = businessDate(now);
  day = (n: number) => businessDate(new Date(startOfBusinessDate(T).getTime() + 12 * HOUR - n * 24 * HOUR));

  for (const name of ["A", "B", "C", "D", "F", "G", "L", "N"]) members[name] = await makeMember(t, { name: `${name}ana Prueba`, homeStoreId: "calle-93", cerezas: 0 });
  members.E = await makeMember(t, { name: "Eva Test", homeStoreId: "calle-93", isTest: true, cerezas: 0 });
  // everybody signed up 100 days ago: the programme is 101 days old
  await sql`UPDATE members SET created_at = ${noon(day(100))}`.execute(t.db);

  // A: first visit 60 days ago, back exactly 30 days later           -> in the base, came back
  await buy("A", day(60));
  await buy("A", day(30));
  // B: first visit 60 days ago, back 31 days later                    -> in the base, did not come back in time
  await buy("B", day(60));
  await buy("B", day(29));
  // C: first visit yesterday                                          -> in neither side
  await buy("C", day(1));
  // D: two purchases on one day, at two stores, and nothing else      -> one visit day
  await buy("D", day(50), { storeId: "calle-93" });
  await buy("D", day(50), { storeId: "zona-g", at: noon(day(50), HOUR) });
  // E: a test account that came back                                  -> nowhere
  await buy("E", day(60));
  await buy("E", day(40));
  // F: came back, but that purchase was reversed                      -> in the base, did not come back
  await buy("F", day(70));
  const reversed = await buy("F", day(65));
  const store = await t.db.selectFrom("stores").select("timezone").where("id", "=", "calle-93").executeTakeFirstOrThrow();
  await withMemberLock(t.db, members.F!.row.id, (trx, member) =>
    reversePurchase(trx, member, reversed.purchase, { by: { id: adminId, role: "admin", storeId: null }, reason: "refund", note: null, now, timeZone: store.timezone }),
  );
  // G: 23:59 and 00:01 in Bogotá, eleven and ten days ago            -> two visit days
  const midnight = startOfBusinessDate(day(10)).getTime();
  await buy("G", day(11), { at: new Date(midnight - 60_000) });
  await buy("G", day(10), { at: new Date(midnight + 60_000) });
  // L: one visit, 100 days ago                                        -> in the base; lost
  await buy("L", day(100));
  // N never bought
});

afterAll(() => t.close());

describe("fidelity (D2)", () => {
  it("counts the members whose first visit is 30 to 119 days old, and a return within 30 days", async () => {
    const res = await loyalty();
    expect(res.status).toBe(200);
    const { fidelity, scope } = res.body;
    expect(scope).toMatchObject({ from: T, to: T, storeId: null, programStart: day(100), daysSinceStart: 101 });
    // base: A, B, D, F, L (C is too recent, E is a test account); back in time: A only
    expect(fidelity.ratio).toEqual({ numerator: 1, denominator: 5, value: null, sufficient: false, reason: "small_base" });
    expect(fidelity).toMatchObject({ entryFrom: day(119), entryTo: day(30), returnDays: 30 });
    // two or more visit days, ever: A, B, G of A, B, C, D, F, G, L
    expect(fidelity.returnedEver).toEqual({ numerator: 3, denominator: 7 });
  });

  it("with a store, counts the members whose first visit was there", async () => {
    const zona = await loyalty({ storeId: "zona-g" });
    expect(zona.body.fidelity.ratio).toMatchObject({ numerator: 0, denominator: 0, reason: "no_data" });
    const calle = await overview({ storeId: "calle-93" });
    expect(calle.body.fidelity.ratio).toMatchObject({ numerator: 1, denominator: 5 });
    const all = await overview();
    expect(all.body.byStore.find((row) => row.storeId === "calle-93")?.fidelity).toMatchObject({ numerator: 1, denominator: 5 });
    expect(all.body.byStore.find((row) => row.storeId === "zona-g")?.fidelity).toMatchObject({ numerator: 0, denominator: 0 });
  });

  it("an unknown store is refused, and so is a range of more than 366 days", async () => {
    expect((await loyalty({ storeId: "no-existe" })).error?.fields).toEqual({ storeId: "invalid" });
    const long = await overview({ from: day(400), to: T });
    expect(long.status).toBe(400);
    expect(long.error?.code).toBe("validation_failed");
  });
});

describe("visit days and durations", () => {
  it("two stores on one day are one visit day: the second visit is never that same day", async () => {
    const { body } = await loyalty();
    // reached a first visit: A, B, C, D, F, G, L; a second: A (30 days), B (31), G (1)
    expect(body.firstPurchase).toMatchObject({ reached: 7, notYet: 1, sufficient: false, medianDays: null });
    expect(body.secondVisit).toMatchObject({ reached: 3, notYet: 4, sufficient: false, medianDays: null });
    expect(body.firstRedemption).toMatchObject({ reached: 0, notYet: 8 });
  });

  it("a purchase at 23:59 and one at 00:01 in Bogotá land on two business dates", async () => {
    const res = await overview({ from: day(11), to: day(10) });
    expect(res.body.byDay.map((row) => [row.date, row.purchases])).toEqual([
      [day(11), 1],
      [day(10), 1],
    ]);
    const dates = await t.db.selectFrom("purchases").select("business_date").where("member_id", "=", members.G!.row.id).orderBy("business_date").execute();
    expect(dates.map((row) => row.business_date)).toEqual([day(11), day(10)]);
  });

  it("recency bands every live member by the days since their last visit day", async () => {
    const { body } = await loyalty();
    // active: A (30 days), B (29), C (1), G (10); at risk: D (50); dormant: F (70: the reversed one does not count); lost: L; never: N
    expect(body.recency).toEqual({ active: 4, at_risk: 1, dormant: 1, lost: 1, never: 1 });
    // as of 20 days ago: C and G had not bought yet; A, B and D are 10, 9 and 30 days back, F 50, L 80
    const before = await loyalty({ to: day(20) });
    expect(before.body.recency).toEqual({ active: 3, at_risk: 1, dormant: 1, lost: 0, never: 3 });
  });

  it("frequency counts the purchases of the 30 days ending at `to`", async () => {
    const { body } = await loyalty();
    // the window is [T−29, T]: B (day 29), C, G twice; A's day 30 is just outside
    expect(body.frequency).toEqual({ purchasesPerMember: null, medianPurchases: null, purchasingMembers: 3 });
  });
});

describe("the weekly line and the cohorts", () => {
  it("cohort cells are null until their month has ended", async () => {
    const { body } = await loyalty();
    const thisMonth = T.slice(0, 7);
    const row = body.cohorts.find((cohort) => cohort.cohort === thisMonth);
    expect(row?.retained.every((cell) => cell === null)).toBe(true);
    // every cohort here is under 10 members: nothing is printed, the sizes are
    for (const cohort of body.cohorts) {
      expect(cohort.sufficient).toBe(false);
      expect(cohort.retained).toEqual([null, null, null, null, null]);
    }
    expect(body.cohorts.reduce((sum, cohort) => sum + cohort.size, 0)).toBeGreaterThan(0);
    expect(body.cohorts.length).toBeLessThanOrEqual(6);
  });

  it("the weekly fidelity is empty before day 120, and has a point per Sunday after", async () => {
    expect((await loyalty()).body.fidelityByWeek).toEqual([]);
    // one member signed up 200 days ago: the programme is older, and the Sundays whose window fits come
    await sql`UPDATE members SET created_at = ${noon(day(200))} WHERE id = ${members.N!.row.id}`.execute(t.db);
    const { body } = await loyalty();
    expect(body.scope.daysSinceStart).toBe(201);
    expect(body.fidelityByWeek.length).toBeGreaterThan(0);
    expect(body.fidelityByWeek.length).toBeLessThanOrEqual(12);
    for (const point of body.fidelityByWeek) {
      expect(new Date(`${point.asOf}T00:00:00Z`).getUTCDay()).toBe(0);
      expect(point.asOf <= T).toBe(true);
      expect(point.ratio.numerator).toBeLessThanOrEqual(point.ratio.denominator);
    }
    await sql`UPDATE members SET created_at = ${noon(day(100))} WHERE id = ${members.N!.row.id}`.execute(t.db);
  });

  it("the previous period is there when the programme already ran, and null when it did not", async () => {
    const recent = await overview();
    expect(recent.body.previous).toMatchObject({ from: day(59), to: day(30) });
    const early = await overview({ from: day(80), to: day(51) });
    expect(early.body.previous).toBeNull();
  });
});

describe("operations", () => {
  it("lists every cashier with their numbers and flags, and the view leaves an audit row", async () => {
    // Camila registers five of five purchases of one member: a concentration, and a repeat pair
    const loyal = await makeMember(t, { name: "Lucía Fiel", homeStoreId: "calle-93", verificationLevel: 1, cerezas: 0 });
    for (let n = 0; n < 5; n += 1) await makePurchase(t, loyal.row.id, { staffId: cashier.row.id, storeId: "calle-93", amountCop: 30_000, at: noon(day(5), n * 60_000) });
    // three redemptions at the till whose code was typed by a keyboard
    for (let n = 0; n < 3; n += 1) {
      const member = await makeMember(t, { name: `Tecla ${n} Prueba`, verificationLevel: 1, cerezas: 200 });
      await makeCounterRedemption(t, member.row.id, { staffId: cashier.row.id, rewardId: "invite", input: "keyboard" });
    }
    // five searches that named somebody and were never followed by a read of their code, and one that was
    const now = t.clock.now();
    const target = members.A!.row.id;
    for (let n = 0; n < 5; n += 1) {
      await audit(t.db, {
        action: "counter.member_searched",
        actor: { type: "staff", id: cashier.row.id, role: "cashier" },
        storeId: "calle-93",
        details: { by: "name", results: 1, tooMany: false, memberIds: [target] },
        at: new Date(now.getTime() - (n + 10) * 60_000),
      });
    }
    await audit(t.db, {
      action: "counter.member_searched",
      actor: { type: "staff", id: other.row.id, role: "cashier" },
      storeId: "calle-93",
      details: { by: "name", results: 1, tooMany: false, memberIds: [target] },
      at: new Date(now.getTime() - 4 * 60_000),
    });
    await audit(t.db, {
      action: "counter.member_resolved",
      actor: { type: "staff", id: other.row.id, role: "cashier" },
      target: { type: "member", id: target },
      storeId: "calle-93",
      details: { identifiedBy: "qr", found: true },
      at: new Date(now.getTime() - 2 * 60_000),
    });

    const res = await admin.get<AdminOperationsResponse>("/admin/analytics/operations", { query: { from: day(29), to: T } });
    expect(res.status).toBe(200);
    const camila = res.body.byStaff.find((row) => row.staff.id === cashier.row.id);
    expect(camila).toMatchObject({
      role: "cashier",
      hasCedula: false,
      redemptionsDelivered: 3,
      redemptionsAtCounter: 3,
      redemptionsByKeyboard: 3,
      typedSearches: 5,
      searchesWithoutFollowUp: 5,
    });
    expect(camila?.flags.sort()).toEqual(["keyboard_redemptions", "no_cedula_on_file", "repeat_member", "searches_without_follow_up", "single_cashier_member"]);
    const otro = res.body.byStaff.find((row) => row.staff.id === other.row.id);
    expect(otro).toMatchObject({ hasCedula: true, typedSearches: 1, searchesWithoutFollowUp: 0, flags: [] });
    expect(res.body.concentration).toEqual([
      { staff: { id: cashier.row.id, name: "Camila Caja" }, memberId: loyal.row.id, memberFirstName: "Lucía", purchasesByStaff: 5, purchasesTotal: 5, redemptionsByStaff: 0 },
    ]);
    expect(res.body.repeatPairs.map((pair) => pair.memberId)).toContain(loyal.row.id);

    const rows = await auditRows(t, "admin.operations_viewed");
    expect(rows.at(-1)).toMatchObject({ actor_id: adminId, details: { from: day(29), to: T, storeId: null } });
  });

  it("the views that name nobody write no audit row", async () => {
    const before = await t.db.selectFrom("audit_log").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    for (const view of ["overview", "loyalty", "points", "members"]) expect((await admin.get(`/admin/analytics/${view}`)).status).toBe(200);
    const after = await t.db.selectFrom("audit_log").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
    expect(after.n).toBe(before.n);
  });

  it("the audit list of a member shows who searched them at the counter", async () => {
    const res = await admin.get<Page<AuditRow>>("/admin/audit", { query: { targetType: "member", targetId: members.A!.row.id, limit: "200" } });
    expect(res.status).toBe(200);
    const searches = res.body.items.filter((row) => row.action === "counter.member_searched");
    expect(searches).toHaveLength(6);
    expect(new Set(searches.map((row) => row.actorId))).toEqual(new Set([cashier.row.id, other.row.id]));
    // the member's own lines are still there
    expect(res.body.items.some((row) => row.action === "counter.member_resolved")).toBe(true);
    // another member is not named by those searches
    const nobody = await admin.get<Page<AuditRow>>("/admin/audit", { query: { targetType: "member", targetId: members.B!.row.id } });
    expect(nobody.body.items.filter((row) => row.action === "counter.member_searched")).toEqual([]);
  });
});
