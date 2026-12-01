import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdminSummaryResponse, SummaryTotals } from "@/src/contract/api";

import { withMemberLock } from "../../src/db/tx";
import { consumeRedemption, releaseRedemption } from "../../src/domain/redemptions";
import { businessDate, endOfBusinessDate, startOfBusinessDate } from "../../src/lib/time";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeHeldRedemption, makeMember, makePilotStore, makePurchase, makeStaff, type TestMember, type TestStaff } from "../helpers/factories";
import { auditRows, signedInAdmin } from "./helpers";

/**
 * The summary against a small, fully known history: three business days, two houses, four real
 * members and a test account. Every expected number below is worked out by hand in the comments,
 * and then the whole answer is checked against the ledger itself, row by row.
 */

let t: TestApp;
let admin: TestClient;
let adminId: string;
let c93: TestStaff;
let cG: TestStaff;
let ana: TestMember;
let beto: TestMember;
let caro: TestMember;
let dora: TestMember;
let tina: TestMember;

const HOUR = 3_600_000;
let now: Date;
let D0: string; // today in Bogotá
let D1: string; // yesterday
let D2: string; // the day before
const noon = (day: string, plusMs = 0) => new Date(startOfBusinessDate(day).getTime() + 12 * HOUR + plusMs);
const dayBefore = (day: string) => businessDate(new Date(startOfBusinessDate(day).getTime() - 12 * HOUR));

const summary = (query: Record<string, string> = {}) => admin.get<AdminSummaryResponse>("/admin/summary", { query });

const KEYS = ["signups", "identifiedPurchases", "purchaseAmountCop", "cerezasIssued", "cerezasRedeemed", "redemptions", "reversals"] as const;
const totalsOf = (row: SummaryTotals) => Object.fromEntries(KEYS.map((key) => [key, row[key]]));
const zero = { signups: 0, identifiedPurchases: 0, purchaseAmountCop: 0, cerezasIssued: 0, cerezasRedeemed: 0, redemptions: 0, reversals: 0 };

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  const signedIn = await signedInAdmin(t, { name: "Admin Del Resumen" });
  admin = signedIn.client;
  adminId = signedIn.row.id;
  c93 = await makeStaff(t, { role: "cashier", name: "Cajero Noventa", storeIds: ["calle-93"] });
  cG = await makeStaff(t, { role: "cashier", name: "Cajera Zona", storeIds: ["zona-g"] });

  now = t.clock.now();
  D0 = businessDate(now);
  D1 = dayBefore(D0);
  D2 = dayBefore(D1);

  // Four accounts and a test one, all opened today. Welcome rows: 300 + 100 + 100 + 100 (no store).
  ana = await makeMember(t, { name: "Ana Suma", homeStoreId: "calle-93", verificationLevel: 1, cerezas: 300 });
  beto = await makeMember(t, { name: "Beto Resta", homeStoreId: "zona-g", cerezas: 100 });
  caro = await makeMember(t, { name: "Caro Sin Casa", cerezas: 100 });
  dora = await makeMember(t, { name: "Dora Antigua", cerezas: 100 });
  tina = await makeMember(t, { name: "Tina De Prueba", homeStoreId: "calle-93", isTest: true, cerezas: 100 });
  // Dora signed up two days ago (her welcome row cannot be moved: the ledger only takes new rows)
  await sql`UPDATE members SET created_at = ${noon(D2)} WHERE id = ${dora.row.id}`.execute(t.db);

  // D2  calle-93  Ana   50.000 qr      +50 ticket, +20 first stamp at the house
  await makePurchase(t, ana.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 50_000, identifiedBy: "qr", at: noon(D2) });
  // D1  zona-g    Ana   30.000 cedula  +30, +20 stamp
  await makePurchase(t, ana.row.id, { staffId: cG.row.id, storeId: "zona-g", amountCop: 30_000, identifiedBy: "cedula", at: noon(D1) });
  // D1  calle-93  Beto 100.000 qr, 20.000 of it beans   +100, +20 grain bonus, +20 stamp
  await makePurchase(t, beto.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 100_000, grainAmountCop: 20_000, identifiedBy: "qr", at: noon(D1, HOUR) });
  // D1  calle-93  Ana   10.000 qr      +10 (she already has the stamp)
  await makePurchase(t, ana.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 10_000, identifiedBy: "qr", at: noon(D1, 2 * HOUR) });
  // D1  Ana holds "invite" (150) and it is handed over at zona-g a minute later
  const handedOver = await makeHeldRedemption(t, ana.row.id, { rewardId: "invite", at: noon(D1, 3 * HOUR) });
  await withMemberLock(t.db, ana.row.id, (trx) => consumeRedemption(trx, ana.row.id, handedOver.id, { staffId: cG.row.id, storeId: "zona-g", now: noon(D1, 3 * HOUR + 60_000) }));

  // D0  calle-93  Beto  40.000 qr      +40, then reversed by the admin: -40
  const mistaken = await makePurchase(t, beto.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 40_000, identifiedBy: "qr", at: now });
  expect((await admin.post(`/admin/purchases/${mistaken.purchase.id}/reverse`, { reason: "refund" })).status).toBe(200);
  // D0  calle-93  Ana   10.000 qr      +10: the third time the same cashier credits her
  await makePurchase(t, ana.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 10_000, identifiedBy: "qr", at: now });
  // D0  zona-g    Caro  20.000 cedula  +20, +20 stamp
  await makePurchase(t, caro.row.id, { staffId: cG.row.id, storeId: "zona-g", amountCop: 20_000, identifiedBy: "cedula", at: now });
  // D0  adjustments: Caro +15, Beto -5 (no store)
  expect((await admin.post(`/admin/members/${caro.row.id}/adjustments`, { delta: 15, reason: "Compra sin registrar" }, { idempotencyKey: true })).status).toBe(201);
  expect((await admin.post(`/admin/members/${beto.row.id}/adjustments`, { delta: -5, reason: "Corrección de un error" }, { idempotencyKey: true })).status).toBe(201);
  // D0  Ana holds and lets go (-150, +150), then holds again and is still waiting (-150)
  const letGo = await makeHeldRedemption(t, ana.row.id, { rewardId: "invite", at: now });
  await withMemberLock(t.db, ana.row.id, (trx) => releaseRedemption(trx, ana.row.id, letGo.id, now));
  await makeHeldRedemption(t, ana.row.id, { rewardId: "invite", at: now });

  // the test account buys three times from the same cashier: none of it may show
  for (let n = 0; n < 3; n += 1) await makePurchase(t, tina.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 90_000, at: now });
});

afterAll(() => t.close());

describe("the summary of three days", () => {
  it("counts sign-ups, purchases, cerezas and rewards, in total, by day and by store", async () => {
    const res = await summary({ from: D2, to: D0 });
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body).toMatchObject({ from: D2, to: D0, storeId: null });

    // issued: welcomes 600, tickets and stamps 70 + 50 + 150 + 50 + 40, adjustments +15 - 5, reversal -40  = 930
    // redeemed: 150 handed over + 150 still waiting = 300 (the hold that was let go nets to zero)
    expect(body.totals).toEqual({
      signups: 4,
      identifiedPurchases: 6,
      purchaseAmountCop: 220_000,
      cerezasIssued: 930,
      cerezasRedeemed: 300,
      redemptions: 1,
      reversals: 1,
      members: 4,
      membersCedulaSeen: 1,
      // Ana 140, Beto 235, Caro 155, Dora 100
      cerezasOutstanding: 630,
    });

    expect(body.byDay).toEqual([
      { date: D2, ...zero, signups: 1, identifiedPurchases: 1, purchaseAmountCop: 50_000, cerezasIssued: 70 },
      { date: D1, ...zero, identifiedPurchases: 3, purchaseAmountCop: 140_000, cerezasIssued: 200, cerezasRedeemed: 150, redemptions: 1 },
      { date: D0, ...zero, signups: 3, identifiedPurchases: 2, purchaseAmountCop: 30_000, cerezasIssued: 660, cerezasRedeemed: 150, reversals: 1 },
    ]);

    // every active house, in display order; movements with no store (welcome, adjustment, a hold not handed over) are in none
    expect(body.byStore).toEqual([
      { storeId: "zona-g", ...zero, signups: 1, identifiedPurchases: 2, purchaseAmountCop: 50_000, cerezasIssued: 90, cerezasRedeemed: 150, redemptions: 1, byQr: 0, byCedula: 2 },
      { storeId: "calle-93", ...zero, signups: 1, identifiedPurchases: 4, purchaseAmountCop: 170_000, cerezasIssued: 230, reversals: 1, byQr: 4, byCedula: 0 },
      { storeId: "calle-85", ...zero, byQr: 0, byCedula: 0 },
      { storeId: "usaquen", ...zero, byQr: 0, byCedula: 0 },
      // the other open houses (0008), with nothing yet
      ...["calle-109", "calle-122", "specialized", "adidas", "calle-79", "calle-140", "salitre", "ciudad-del-rio", "laureles", "manila", "provenza"].map((storeId) => ({ storeId, ...zero, byQr: 0, byCedula: 0 })),
    ]);

    // one cashier, one member, three purchases that stand: the list to look at each morning
    expect(body.repeatPairs).toEqual([{ staff: { id: c93.row.id, name: "Cajero Noventa" }, memberId: ana.row.id, memberFirstName: "Ana", purchases: 3, amountCop: 70_000 }]);
    expect(res.text).not.toContain("Suma");
    expect(res.text).not.toContain(ana.cedula);
  });

  it("reconciles with the ledger: issued minus redeemed is the sum of the rows, day by day and in all", async () => {
    const body = (await summary({ from: D2, to: D0 })).body;
    const rows = await t.db
      .selectFrom("cereza_ledger as l")
      .innerJoin("members as m", "m.id", "l.member_id")
      .select(["l.delta", "l.kind", "l.created_at", "l.store_id", "l.redemption_id"])
      .where("m.is_test", "=", false)
      .execute();
    const isRedemption = (kind: string) => kind === "redemption" || kind === "redemption_release";

    // in all: the two numbers are the ledger split in two, and the ledger is the balance of every account
    const ledgerSum = rows.reduce((sum, row) => sum + row.delta, 0);
    const balances = await t.db.selectFrom("members").select("cerezas").where("is_test", "=", false).execute();
    expect(body.totals.cerezasIssued - body.totals.cerezasRedeemed).toBe(ledgerSum);
    expect(body.totals.cerezasOutstanding).toBe(balances.reduce((sum, row) => sum + row.cerezas, 0));
    expect(body.totals.cerezasOutstanding).toBe(ledgerSum);
    expect(body.totals.cerezasIssued).toBe(rows.filter((row) => !isRedemption(row.kind)).reduce((sum, row) => sum + row.delta, 0));
    expect(body.totals.cerezasRedeemed).toBe(-rows.filter((row) => isRedemption(row.kind)).reduce((sum, row) => sum + row.delta, 0));

    // day by day, with the business date computed here by lib/time.ts and there by PostgreSQL
    for (const day of body.byDay) {
      const ofDay = rows.filter((row) => businessDate(row.created_at) === day.date);
      expect(day.cerezasIssued - day.cerezasRedeemed, day.date).toBe(ofDay.reduce((sum, row) => sum + row.delta, 0));
      expect(day.cerezasIssued, day.date).toBe(ofDay.filter((row) => !isRedemption(row.kind)).reduce((sum, row) => sum + row.delta, 0));
    }

    // the days add up to the totals for every number
    for (const key of KEYS) expect(body.byDay.reduce((sum, day) => sum + day[key], 0), key).toBe(body.totals[key]);

    // the stores add up to the totals less what belongs to no store
    const consumedAt = new Map((await t.db.selectFrom("redemptions").select(["id", "consumed_store_id"]).execute()).map((row) => [row.id, row.consumed_store_id]));
    const storeless = rows.filter((row) => row.store_id === null && !(row.redemption_id && consumedAt.get(row.redemption_id)));
    const storelessIssued = storeless.filter((row) => !isRedemption(row.kind)).reduce((sum, row) => sum + row.delta, 0);
    const storelessRedeemed = -storeless.filter((row) => isRedemption(row.kind)).reduce((sum, row) => sum + row.delta, 0);
    expect(body.byStore.reduce((sum, store) => sum + store.cerezasIssued, 0)).toBe(body.totals.cerezasIssued - storelessIssued);
    expect(body.byStore.reduce((sum, store) => sum + store.cerezasRedeemed, 0)).toBe(body.totals.cerezasRedeemed - storelessRedeemed);
    expect([storelessIssued, storelessRedeemed]).toEqual([610, 150]);
    for (const key of ["identifiedPurchases", "purchaseAmountCop", "redemptions", "reversals"] as const) {
      expect(body.byStore.reduce((sum, store) => sum + store[key], 0), key).toBe(body.totals[key]);
    }
    for (const store of body.byStore) expect(store.byQr + store.byCedula, store.storeId).toBe(store.identifiedPurchases);

    // purchases against the purchases table itself
    const posted = await t.db.selectFrom("purchases as p").innerJoin("members as m", "m.id", "p.member_id").select(["p.amount_cop", "p.status"]).where("m.is_test", "=", false).execute();
    expect(body.totals.identifiedPurchases).toBe(posted.filter((row) => row.status === "posted").length);
    expect(body.totals.purchaseAmountCop).toBe(posted.filter((row) => row.status === "posted").reduce((sum, row) => sum + row.amount_cop, 0));
    expect(body.totals.identifiedPurchases + body.totals.reversals).toBe(posted.length);
  });

  it("the default range is today and the six days before", async () => {
    const res = await summary();
    expect(res.status).toBe(200);
    expect(res.body.to).toBe(D0);
    expect(res.body.byDay).toHaveLength(7);
    expect(res.body.byDay.map((day) => day.date).slice(-3)).toEqual([D2, D1, D0]);
    expect(res.body.from).toBe(res.body.byDay[0]?.date);
    for (const day of res.body.byDay.slice(0, 4)) expect(totalsOf(day)).toEqual(zero);
    expect(res.body.totals).toEqual((await summary({ from: D2, to: D0 })).body.totals);
    // `to` alone ends the week there
    const until = await summary({ to: D1 });
    expect(until.body.byDay).toHaveLength(7);
    expect(until.body.byDay.at(-1)?.date).toBe(D1);
  });

  it("a narrower range counts only its days; the accounts are always as of now", async () => {
    const yesterday = (await summary({ from: D1, to: D1 })).body;
    expect(yesterday.byDay).toHaveLength(1);
    expect(totalsOf(yesterday.totals)).toEqual({ ...zero, identifiedPurchases: 3, purchaseAmountCop: 140_000, cerezasIssued: 200, cerezasRedeemed: 150, redemptions: 1 });
    expect(yesterday.totals).toMatchObject({ members: 4, membersCedulaSeen: 1, cerezasOutstanding: 630 });
    // two purchases yesterday are not three
    expect(yesterday.repeatPairs).toEqual([]);

    const tomorrow = businessDate(new Date(endOfBusinessDate(D0).getTime() + HOUR));
    const ahead = (await summary({ from: tomorrow, to: tomorrow })).body;
    expect(totalsOf(ahead.totals)).toEqual(zero);
    expect(ahead.totals.members).toBe(4);
  });

  it("with a store, every number is that store's", async () => {
    const zonaG = (await summary({ from: D2, to: D0, storeId: "zona-g" })).body;
    expect(zonaG.storeId).toBe("zona-g");
    expect(zonaG.totals).toEqual({ ...zero, signups: 1, identifiedPurchases: 2, purchaseAmountCop: 50_000, cerezasIssued: 90, cerezasRedeemed: 150, redemptions: 1, members: 1, membersCedulaSeen: 0, cerezasOutstanding: 235 });
    expect(zonaG.byStore).toEqual([{ storeId: "zona-g", ...totalsOf(zonaG.totals), byQr: 0, byCedula: 2 }]);
    expect(zonaG.byDay.map((day) => [day.date, day.identifiedPurchases, day.cerezasIssued, day.signups])).toEqual([[D2, 0, 0, 0], [D1, 1, 50, 0], [D0, 1, 40, 1]]);
    expect(zonaG.repeatPairs).toEqual([]);

    const calle93 = (await summary({ from: D2, to: D0, storeId: "calle-93" })).body;
    expect(calle93.totals).toMatchObject({ signups: 1, identifiedPurchases: 4, purchaseAmountCop: 170_000, cerezasIssued: 230, cerezasRedeemed: 0, reversals: 1, members: 1, membersCedulaSeen: 1, cerezasOutstanding: 140 });
    expect(calle93.repeatPairs).toHaveLength(1);

    // a house with nothing, and a house nobody opened
    expect(totalsOf((await summary({ from: D2, to: D0, storeId: "usaquen" })).body.totals)).toEqual(zero);
    const unknown = (await summary({ from: D2, to: D0, storeId: "no-existe" })).body;
    expect(totalsOf(unknown.totals)).toEqual(zero);
    expect(unknown.byStore).toEqual([]);
  });

  it("leaves test accounts out, and brings them in the moment the mark is taken off", async () => {
    const without = (await summary({ from: D2, to: D0 })).body;
    expect((await admin.patch(`/admin/members/${tina.row.id}`, { isTest: false })).status).toBe(200);
    const withTina = (await summary({ from: D2, to: D0 })).body;
    // her welcome 100, three tickets of 90 and one stamp of 20; three purchases of 90.000
    expect(withTina.totals).toMatchObject({
      signups: without.totals.signups + 1,
      members: without.totals.members + 1,
      identifiedPurchases: without.totals.identifiedPurchases + 3,
      purchaseAmountCop: without.totals.purchaseAmountCop + 270_000,
      cerezasIssued: without.totals.cerezasIssued + 390,
      cerezasOutstanding: without.totals.cerezasOutstanding + 390,
    });
    expect(withTina.repeatPairs.map((pair) => pair.memberId).sort()).toEqual([ana.row.id, tina.row.id].sort());
    expect((await admin.patch(`/admin/members/${tina.row.id}`, { isTest: true })).status).toBe(200);
    expect((await summary({ from: D2, to: D0 })).body).toEqual(without);
  });

  it("is audited, and refuses a range it cannot read", async () => {
    await summary({ from: D1, to: D0, storeId: "zona-g" });
    expect((await auditRows(t, "admin.summary_viewed")).at(-1)).toMatchObject({ actor_id: adminId, actor_role: "admin", store_id: "zona-g", details: { from: D1, to: D0, storeId: "zona-g" } });
    const bad: [Record<string, string>, string][] = [
      [{ from: D0, to: D1 }, "query.from"],
      [{ from: "2026-02-30" }, "query.from"],
      [{ to: "mañana" }, "query.to"],
      [{ from: "2024-01-01", to: "2026-01-01" }, "query.from"],
      [{ storeId: "Zona G" }, "query.storeId"],
      [{ memberId: ana.row.id }, "query.memberId"],
    ];
    for (const [query, field] of bad) {
      const res = await summary(query);
      expect(res.status, JSON.stringify(query)).toBe(400);
      expect(res.error?.fields, JSON.stringify(query)).toHaveProperty([field]);
    }
    // a whole year is allowed
    const year = await summary({ from: businessDate(new Date(now.getTime() - 365 * 24 * HOUR)), to: D0 });
    expect(year.status).toBe(200);
    expect(year.body.byDay).toHaveLength(366);
  });
});

describe("the edges of the summary", () => {
  it("a deleted account is no longer a member and its cerezas are no longer owed; what it did stays in the history", async () => {
    const before = (await summary({ from: D2, to: D0 })).body;
    expect((await admin.post(`/admin/members/${caro.row.id}/status`, { status: "deleted", reason: "Solicitud de supresión" })).status).toBe(200);
    const after = (await summary({ from: D2, to: D0 })).body;
    expect(after.totals).toEqual({ ...before.totals, members: 3, cerezasOutstanding: 630 - 155 });
    expect(after.byDay).toEqual(before.byDay);
    // the books still add up: what is owed, plus what the deleted account held
    const stranded = (await t.db.selectFrom("members").select("cerezas").where("id", "=", caro.row.id).executeTakeFirstOrThrow()).cerezas;
    expect(after.totals.cerezasIssued - after.totals.cerezasRedeemed).toBe(after.totals.cerezasOutstanding + stranded);
  });

  it("the last second of a business day and the first of the next fall on their own dates, in Bogotá", async () => {
    const far = businessDate(new Date(now.getTime() - 40 * 24 * HOUR));
    const next = businessDate(new Date(endOfBusinessDate(far).getTime() + HOUR));
    const eva = await makeMember(t, { name: "Eva Medianoche", cerezas: 0 });
    // 23:59:59 in Bogotá is already the next day in UTC
    const lastSecond = new Date(endOfBusinessDate(far).getTime() - 1000);
    expect(lastSecond.toISOString().slice(0, 10)).toBe(next);
    await makePurchase(t, eva.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 12_000, at: lastSecond });
    await makePurchase(t, eva.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 7_000, at: endOfBusinessDate(far) });

    const first = (await summary({ from: far, to: far })).body;
    expect(totalsOf(first.totals)).toEqual({ ...zero, identifiedPurchases: 1, purchaseAmountCop: 12_000, cerezasIssued: 32 });
    const second = (await summary({ from: next, to: next })).body;
    expect(totalsOf(second.totals)).toEqual({ ...zero, identifiedPurchases: 1, purchaseAmountCop: 7_000, cerezasIssued: 7 });
    const both = (await summary({ from: far, to: next })).body;
    expect(both.byDay.map((day) => [day.date, day.identifiedPurchases, day.cerezasIssued])).toEqual([[far, 1, 32], [next, 1, 7]]);
  });
});
