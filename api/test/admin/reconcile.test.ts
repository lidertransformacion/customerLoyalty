import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  AdminCompositionResponse,
  AdminLoyaltyResponse,
  AdminMemberExportResponse,
  AdminMemberListResponse,
  AdminOperationsResponse,
  AdminOverviewResponse,
  AdminPointsResponse,
  AdminSummaryResponse,
  OverviewTotals,
  Ratio,
} from "@/src/contract/api";

import { withMemberLock } from "../../src/db/tx";
import { consumeRedemption, releaseRedemption, settleRedemptions } from "../../src/domain/redemptions";
import { businessDate, startOfBusinessDate } from "../../src/lib/time";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeCounterRedemption, makeHeldRedemption, makeMember, makePilotStore, makePurchase, makeStaff, type TestMember } from "../helpers/factories";
import { signedInAdmin } from "./helpers";

/**
 * The dashboard against the books. A small history is built through the real domain functions
 * (sign-ups with their welcome, purchases at two stores with one member at both on one day, a
 * reversal, holds released, expired, waiting and handed over, a redemption at the till, a void, an
 * adjustment, a test account, a deleted member with purchases), and then every additive number of
 * `admin.overview` and `admin.points` is reconciled with the ledger read row by row, with the
 * summary, with itself (days and stores against totals) and with the member list and its CSV.
 */

let t: TestApp;
let admin: TestClient;
let ana: TestMember;
let beto: TestMember;
let caro: TestMember;
let dora: TestMember;
let ivan: TestMember;
let gone: TestMember;
let tina: TestMember;

const HOUR = 3_600_000;
let D0: string;
let D1: string;
let D2: string;
let D3: string;
const noon = (day: string, plusMs = 0) => new Date(startOfBusinessDate(day).getTime() + 12 * HOUR + plusMs);
const dayBefore = (day: string) => businessDate(new Date(startOfBusinessDate(day).getTime() - 12 * HOUR));

const OVERVIEW_KEYS = ["signups", "purchases", "purchaseAmountCop", "cerezasIssued", "cerezasRedeemed", "redemptions", "redemptionValueCop", "redemptionCostCop", "reversals", "voids"] as const;

function sumOf(rows: OverviewTotals[], key: (typeof OVERVIEW_KEYS)[number]): number {
  return rows.reduce((sum, row) => sum + (row[key] ?? 0), 0);
}

/** Every `{ numerator, denominator }` anywhere in an answer. */
function ratiosIn(value: unknown, path = "$"): { path: string; numerator: number; denominator: number }[] {
  if (value === null || typeof value !== "object") return [];
  const found: { path: string; numerator: number; denominator: number }[] = [];
  const record = value as Record<string, unknown>;
  if (typeof record.numerator === "number" && typeof record.denominator === "number") {
    found.push({ path, numerator: record.numerator, denominator: record.denominator });
  }
  for (const [key, inner] of Object.entries(record)) found.push(...ratiosIn(inner, `${path}.${key}`));
  return found;
}

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  admin = (await signedInAdmin(t, { name: "Admin Del Libro" })).client;
  const c93 = await makeStaff(t, { role: "cashier", name: "Cajero Noventa", storeIds: ["calle-93"] });
  const cG = await makeStaff(t, { role: "cashier", name: "Cajera Zona", storeIds: ["zona-g"] });

  const now = t.clock.now();
  D0 = businessDate(now);
  D1 = dayBefore(D0);
  D2 = dayBefore(D1);
  D3 = dayBefore(D2);

  ana = await makeMember(t, { name: "Ana Libro", homeStoreId: "calle-93", verificationLevel: 1, cerezas: 400 });
  beto = await makeMember(t, { name: "Beto Libro", homeStoreId: "zona-g", verificationLevel: 1, cerezas: 400 });
  caro = await makeMember(t, { name: "Caro Libro", verificationLevel: 1, cerezas: 400 });
  dora = await makeMember(t, { name: "Dora Libro", homeStoreId: "calle-93", verificationLevel: 1, cerezas: 400 });
  ivan = await makeMember(t, { name: "Ivan Libro", homeStoreId: "zona-g", verificationLevel: 1, cerezas: 400 });
  gone = await makeMember(t, { name: "Gone Libro", homeStoreId: "calle-93", cerezas: 100 });
  tina = await makeMember(t, { name: "Tina Prueba", homeStoreId: "calle-93", isTest: true, verificationLevel: 1, cerezas: 400 });
  // everybody signed up two days ago: the welcome rows stay where the ledger put them (today)
  await sql`UPDATE members SET created_at = ${noon(D2)}`.execute(t.db);

  // purchases at two stores; Ana at both on D1 (one visit day, two stores)
  await makePurchase(t, ana.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 40_000, at: noon(D2) });
  await makePurchase(t, ana.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 20_000, identifiedBy: "cedula", at: noon(D1) });
  await makePurchase(t, ana.row.id, { staffId: cG.row.id, storeId: "zona-g", amountCop: 30_000, at: noon(D1, HOUR) });
  await makePurchase(t, beto.row.id, { staffId: cG.row.id, storeId: "zona-g", amountCop: 60_000, grainAmountCop: 20_000, at: noon(D1) });
  await makePurchase(t, caro.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 15_000, at: now });
  const mistaken = await makePurchase(t, dora.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 25_000, at: noon(D1) });
  await makePurchase(t, gone.row.id, { staffId: cG.row.id, storeId: "zona-g", amountCop: 18_000, at: noon(D2) });
  await makePurchase(t, gone.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 12_000, at: noon(D1) });
  for (let n = 0; n < 2; n += 1) await makePurchase(t, tina.row.id, { staffId: c93.row.id, storeId: "calle-93", amountCop: 90_000, at: noon(D1) });

  // a reversal by the admin
  expect((await admin.post(`/admin/purchases/${mistaken.purchase.id}/reverse`, { reason: "refund" })).status).toBe(200);

  // Ana: an app hold handed over at zona-g on D1
  const handed = await makeHeldRedemption(t, ana.row.id, { rewardId: "invite", at: noon(D1, 2 * HOUR) });
  await withMemberLock(t.db, ana.row.id, (trx) => consumeRedemption(trx, ana.row.id, handed.id, { staffId: cG.row.id, storeId: "zona-g", now: noon(D1, 2 * HOUR + 60_000) }));
  // Beto: a hold let go, then one that expired and was settled
  const letGo = await makeHeldRedemption(t, beto.row.id, { rewardId: "invite", at: now });
  await withMemberLock(t.db, beto.row.id, (trx) => releaseRedemption(trx, beto.row.id, letGo.id, now));
  await makeHeldRedemption(t, beto.row.id, { rewardId: "invite", at: new Date(now.getTime() - 20 * 60_000) });
  await settleRedemptions(t.db, beto.row.id, now);
  // Caro: a redemption at the till, at calle-93
  await makeCounterRedemption(t, caro.row.id, { staffId: c93.row.id, storeId: "calle-93", rewardId: "invite", input: "keyboard" });
  // Dora: a redemption at the till, voided by the admin from the panel
  const voided = await makeCounterRedemption(t, dora.row.id, { staffId: cG.row.id, storeId: "zona-g", rewardId: "invite" });
  expect((await admin.post(`/admin/redemptions/${voided.id}/void`, { reason: "wrong_member" })).status).toBe(200);
  // Ivan: a hold still waiting at the counter
  await makeHeldRedemption(t, ivan.row.id, { rewardId: "invite" });
  // the test account redeems too: none of it may show
  await makeCounterRedemption(t, tina.row.id, { staffId: c93.row.id, storeId: "calle-93", rewardId: "invite" });

  // an adjustment, and the deletion of a member with purchases
  expect((await admin.post(`/admin/members/${caro.row.id}/adjustments`, { delta: 25, reason: "Compra sin registrar" }, { idempotencyKey: true })).status).toBe(201);
  expect((await admin.post(`/admin/members/${gone.row.id}/status`, { status: "deleted", reason: "Lo pidió por correo" })).status).toBe(200);
});

afterAll(() => t.close());

describe("the dashboard reconciles with the books", () => {
  it("issued minus redeemed is the ledger, read row by row, and the balances; the books are balanced", async () => {
    const overview = (await admin.get<AdminOverviewResponse>("/admin/analytics/overview", { query: { from: D3, to: D0 } })).body;
    const points = (await admin.get<AdminPointsResponse>("/admin/analytics/points", { query: { from: D3, to: D0 } })).body;
    const rows = await t.db
      .selectFrom("cereza_ledger as l")
      .innerJoin("members as m", "m.id", "l.member_id")
      .select(["l.delta"])
      .where("m.is_test", "=", false)
      .execute();
    const ledger = rows.reduce((sum, row) => sum + row.delta, 0);
    expect(overview.totals.cerezasIssued - overview.totals.cerezasRedeemed).toBe(ledger);
    expect(points.issued - points.redeemed).toBe(ledger);
    expect(points.reconciliation.ledgerNet).toBe(ledger);
    expect(points.reconciliation.balances).toBe(ledger);
    expect(points.reconciliation.balancesDeleted).toBe((await t.db.selectFrom("members").select("cerezas").where("id", "=", gone.row.id).executeTakeFirstOrThrow()).cerezas);
    expect(points.reconciliation.balanced).toBe(true);
    // the test account moved cerezas, and none of it is here
    expect(points.issuedByKind.welcome).toBe(5 * 400 + 100);
  });

  it("the cerezas outstanding now are the live balances, as the summary says", async () => {
    const overview = (await admin.get<AdminOverviewResponse>("/admin/analytics/overview")).body;
    const summary = (await admin.get<AdminSummaryResponse>("/admin/summary")).body;
    const live = await t.db.selectFrom("members").select("cerezas").where("is_test", "=", false).where("status", "<>", "deleted").execute();
    const outstanding = live.reduce((sum, row) => sum + row.cerezas, 0);
    expect(overview.now.exposure.cerezasOutstanding).toBe(outstanding);
    expect(summary.totals.cerezasOutstanding).toBe(outstanding);
    expect(overview.now.members).toBe(5);
  });

  it("the days add up to the totals, and the stores plus what has no store add up to them too", async () => {
    const res = await admin.get<AdminOverviewResponse>("/admin/analytics/overview", { query: { from: D3, to: D0 } });
    expect(res.status).toBe(200);
    const body = res.body;
    expect(body.byDay.map((day) => day.date)).toEqual([D3, D2, D1, D0]);
    for (const key of OVERVIEW_KEYS) {
      if (key === "redemptionCostCop") continue;
      expect(sumOf(body.byDay, key), `byDay ${key}`).toBe(body.totals[key]);
    }
    // the seed has no cost: the cost is null wherever a delivered redemption is counted
    expect(body.totals.redemptionCostCop).toBeNull();

    // fields that always have a store
    for (const key of ["purchases", "purchaseAmountCop", "reversals", "redemptions", "redemptionValueCop", "voids"] as const) {
      expect(sumOf(body.byStore, key), `byStore ${key}`).toBe(body.totals[key]);
    }
    // sign-ups: minus the members without a home store
    const homeless = await t.db.selectFrom("members").select((eb) => eb.fn.countAll<string>().as("n")).where("is_test", "=", false).where("home_store_id", "is", null).executeTakeFirstOrThrow();
    expect(sumOf(body.byStore, "signups")).toBe(body.totals.signups - Number(homeless.n));
    // the ledger: minus the rows that belong to no store
    const noStore = await sql<{ issued: string; redeemed: string }>`
      SELECT coalesce(sum(l.delta) FILTER (WHERE l.kind NOT IN ('redemption', 'redemption_release')), 0) AS issued,
             coalesce(-sum(l.delta) FILTER (WHERE l.kind IN ('redemption', 'redemption_release')), 0) AS redeemed
        FROM cereza_ledger l JOIN members m ON m.id = l.member_id LEFT JOIN redemptions r ON r.id = l.redemption_id
       WHERE m.is_test = false AND coalesce(l.store_id, r.consumed_store_id) IS NULL
    `.execute(t.db);
    expect(sumOf(body.byStore, "cerezasIssued")).toBe(body.totals.cerezasIssued - Number(noStore.rows[0]?.issued));
    expect(sumOf(body.byStore, "cerezasRedeemed")).toBe(body.totals.cerezasRedeemed - Number(noStore.rows[0]?.redeemed));

    // what we know by hand: 8 posted purchases (Dora's was reversed), 1 reversal, 2 hand-overs that stand, 1 void
    expect(body.totals).toMatchObject({ signups: 6, purchases: 7, purchaseAmountCop: 195_000, reversals: 1, redemptions: 2, voids: 1, redemptionValueCop: 25_000 });

    // NOT additive: Ana bought at both stores and is one purchasing member in the total, one in each store
    const c93 = body.byStore.find((row) => row.storeId === "calle-93");
    const zona = body.byStore.find((row) => row.storeId === "zona-g");
    // calle-93: Ana, Caro, Gone; zona-g: Ana, Beto, Gone
    expect(c93?.purchasingMembers).toBe(3);
    expect(zona?.purchasingMembers).toBe(3);
    expect(body.purchasingMembers).toBe(4);
    expect((c93?.purchasingMembers ?? 0) + (zona?.purchasingMembers ?? 0)).toBeGreaterThan(body.purchasingMembers);
  });

  it("the overview and the summary say the same on the fields they share", async () => {
    const query = { from: D3, to: D0 };
    const overview = (await admin.get<AdminOverviewResponse>("/admin/analytics/overview", { query })).body;
    const summary = (await admin.get<AdminSummaryResponse>("/admin/summary", { query })).body;
    expect({
      signups: overview.totals.signups,
      identifiedPurchases: overview.totals.purchases,
      purchaseAmountCop: overview.totals.purchaseAmountCop,
      cerezasIssued: overview.totals.cerezasIssued,
      cerezasRedeemed: overview.totals.cerezasRedeemed,
      redemptions: overview.totals.redemptions,
      reversals: overview.totals.reversals,
    }).toEqual({
      signups: summary.totals.signups,
      identifiedPurchases: summary.totals.identifiedPurchases,
      purchaseAmountCop: summary.totals.purchaseAmountCop,
      cerezasIssued: summary.totals.cerezasIssued,
      cerezasRedeemed: summary.totals.cerezasRedeemed,
      redemptions: summary.totals.redemptions,
      reversals: summary.totals.reversals,
    });
  });

  it("the rewards and what is waiting add up to what was redeemed; their value is the snapshots", async () => {
    const points = (await admin.get<AdminPointsResponse>("/admin/analytics/points", { query: { from: D3, to: D0 } })).body;
    const overview = (await admin.get<AdminOverviewResponse>("/admin/analytics/overview", { query: { from: D3, to: D0 } })).body;
    const cerezas = points.byReward.reduce((sum, reward) => sum + reward.cerezas, 0);
    expect(points.heldNow).toBe(150);
    expect(cerezas + points.heldNow).toBe(points.redeemed);
    const snapshots = await t.db
      .selectFrom("redemptions as r")
      .innerJoin("members as m", "m.id", "r.member_id")
      .select("r.value_cop")
      .where("m.is_test", "=", false)
      .where("r.status", "=", "consumed")
      .where("r.voided_at", "is", null)
      .execute();
    const value = snapshots.reduce((sum, row) => sum + (row.value_cop ?? 0), 0);
    expect(points.byReward.reduce((sum, reward) => sum + reward.valueCop, 0)).toBe(value);
    expect(overview.totals.redemptionValueCop).toBe(value);

    const invite = points.byReward.find((reward) => reward.rewardId === "invite");
    expect(invite).toMatchObject({ redemptions: 2, cerezas: 300, atCounter: 1, inApp: 1, voided: 1, expiredOrReleased: 2, provisional: true, costTotalCop: null });
    // the expired hold was settled and the waiting one is not a redemption yet
    expect(points.byReward.find((reward) => reward.rewardId === "bagPaz")).toMatchObject({ redemptions: 0, cerezas: 0, valueCop: 0, costTotalCop: 0 });
  });

  it("the member list, paged to the end, holds the balances and the purchases; its CSV has as many rows", async () => {
    const overview = (await admin.get<AdminOverviewResponse>("/admin/analytics/overview", { query: { from: D3, to: D0 } })).body;
    const items: AdminMemberListResponse["items"] = [];
    let cursor: string | null = null;
    let total: number | null = null;
    let pages = 0;
    do {
      const res: { status: number; body: AdminMemberListResponse } = await admin.post<AdminMemberListResponse>("/admin/members/list", { limit: 2, sort: "cerezas_desc", ...(cursor ? { cursor } : {}) });
      expect(res.status).toBe(200);
      if (pages === 0) total = res.body.total;
      else expect(res.body.total).toBeNull();
      items.push(...res.body.items);
      cursor = res.body.nextCursor;
      pages += 1;
    } while (cursor && pages < 20);
    expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
    expect(items).toHaveLength(total ?? -1);
    expect(items.reduce((sum, item) => sum + item.cerezas, 0)).toBe(overview.now.exposure.cerezasOutstanding);
    const gonePurchases = await t.db.selectFrom("purchases").select((eb) => eb.fn.countAll<string>().as("n")).where("member_id", "=", gone.row.id).where("status", "=", "posted").executeTakeFirstOrThrow();
    expect(items.reduce((sum, item) => sum + item.purchases, 0) + Number(gonePurchases.n)).toBe(overview.totals.purchases);
    // earned minus redeemed is the balance of every row
    for (const item of items) expect(item.cerezasEarned - item.cerezasRedeemed, item.name).toBe(item.cerezas);
    // Ana: two visit days for three purchases
    expect(items.find((item) => item.id === ana.row.id)).toMatchObject({ purchases: 3, visitDays: 2, redemptions: 1, redeemedValueCop: 12_500 });

    const csv = await admin.post<AdminMemberExportResponse>("/admin/members/export", { sort: "cerezas_desc", reason: "Cuadre del libro" });
    expect(csv.status).toBe(200);
    expect(csv.body.rows).toBe(total);
    expect(csv.body.truncated).toBe(false);
    expect(csv.body.csv.trimEnd().split("\r\n")).toHaveLength((total ?? 0) + 1);
  });

  it("every ratio of every view counts a subset of its denominator, with and without a store", async () => {
    const views = ["/admin/analytics/overview", "/admin/analytics/loyalty", "/admin/analytics/points", "/admin/analytics/members", "/admin/analytics/operations"];
    for (const storeId of [undefined, "calle-93", "zona-g"]) {
      for (const view of views) {
        const res = await admin.get<AdminOverviewResponse | AdminLoyaltyResponse | AdminPointsResponse | AdminCompositionResponse | AdminOperationsResponse>(view, {
          query: storeId ? { storeId } : {},
        });
        expect(res.status, `${view} ${storeId ?? ""}`).toBe(200);
        for (const found of ratiosIn(res.body)) {
          expect(found.numerator, `${view} ${storeId ?? ""} ${found.path}`).toBeLessThanOrEqual(found.denominator);
          expect(found.numerator).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it("the redemption rate and the redeemer rate are programme-wide only", async () => {
    const all = (await admin.get<AdminPointsResponse>("/admin/analytics/points")).body;
    expect(all.redemptionRate.reason).not.toBe("programme_wide_only");
    // purchasers: Ana, Beto, Caro and the deleted member (Dora's only purchase was reversed); redeemed: Ana and Caro
    expect(all.redeemerRate).toMatchObject({ numerator: 2, denominator: 4 });
    const one = (await admin.get<AdminPointsResponse>("/admin/analytics/points", { query: { storeId: "calle-93" } })).body;
    for (const value of [one.redemptionRate, one.redeemerRate] as Ratio[]) {
      expect(value).toMatchObject({ value: null, sufficient: false, reason: "programme_wide_only" });
    }
    // the store's own numbers still come
    expect(one.byReward.find((reward) => reward.rewardId === "invite")).toMatchObject({ redemptions: 1, atCounter: 1, expiredOrReleased: 0 });
  });
});

describe("the books with a debt (0003): what a reversal could not take back", () => {
  let d: TestApp;
  let panel: TestClient;
  let eva: TestMember;
  let leo: TestMember;

  beforeAll(async () => {
    d = await createTestApp();
    panel = (await signedInAdmin(d)).client;
    const cashier = await makeStaff(d, { role: "cashier", storeIds: ["calle-93"] });
    const now = d.clock.now();
    const earlier = new Date(now.getTime() - 3 * HOUR);
    // Eva earns 320, spends 300 at the till, and the purchase is reversed: 20 taken, 300 owed.
    // Her next purchase (50 and the house's stamp again: 70) pays 70; the void of the redemption
    // gives 300 back, which pays the other 230 and leaves 70.
    eva = await makeMember(d, { name: "Eva Deuda", homeStoreId: "calle-93", verificationLevel: 1, cerezas: 0 });
    const big = await makePurchase(d, eva.row.id, { staffId: cashier.row.id, amountCop: 300_000, at: earlier });
    const spent = await makeCounterRedemption(d, eva.row.id, { staffId: cashier.row.id, rewardId: "cappuccino", at: earlier });
    expect((await panel.post(`/admin/purchases/${big.purchase.id}/reverse`, { reason: "wrong_member" })).status).toBe(200);
    await makePurchase(d, eva.row.id, { staffId: cashier.row.id, amountCop: 50_000 });
    expect((await panel.post(`/admin/redemptions/${spent.id}/void`, { reason: "wrong_member" })).status).toBe(200);
    // Leo is reversed into a debt and stays owing 150
    leo = await makeMember(d, { name: "Leo Deuda", homeStoreId: "zona-g", verificationLevel: 1, cerezas: 0 });
    const his = await makePurchase(d, leo.row.id, { staffId: cashier.row.id, amountCop: 150_000, at: earlier });
    await makeCounterRedemption(d, leo.row.id, { staffId: cashier.row.id, rewardId: "invite", at: earlier });
    expect((await panel.post(`/admin/purchases/${his.purchase.id}/reverse`, { reason: "refund" })).status).toBe(200);
  });

  afterAll(() => d.close());

  it("each member's debt is the sum of the debt column, and a member who owes holds nothing", async () => {
    for (const [member, cerezas, debt] of [[eva, 70, 0], [leo, 0, 150]] as const) {
      const row = await d.db.selectFrom("members").select(["cerezas", "debt"]).where("id", "=", member.row.id).executeTakeFirstOrThrow();
      expect(row, member.row.name ?? "").toEqual({ cerezas, debt });
      const sums = await d.db
        .selectFrom("cereza_ledger")
        .select((eb) => [eb.fn.sum<string>("delta").as("delta"), eb.fn.sum<string>("debt_delta").as("debt")])
        .where("member_id", "=", member.row.id)
        .executeTakeFirstOrThrow();
      expect({ cerezas: Number(sums.delta), debt: Number(sums.debt) }).toEqual({ cerezas, debt });
    }
    // what was owed came from reversals and went out through repayments, nothing else
    const byKind = await sql<{ kind: string; debt: string }>`SELECT kind, sum(debt_delta) AS debt FROM cereza_ledger WHERE debt_delta <> 0 GROUP BY kind ORDER BY kind`.execute(d.db);
    expect(byKind.rows.map((row) => [row.kind, Number(row.debt)])).toEqual([
      ["debt_repayment", -300],
      ["reversal", 450],
    ]);
  });

  it("the dashboard: issued minus redeemed is still the ledger, the debt reconciles, and both views show what is owed", async () => {
    const points = (await panel.get<AdminPointsResponse>("/admin/analytics/points")).body;
    const ledger = await d.db.selectFrom("cereza_ledger").select((eb) => eb.fn.sum<string>("delta").as("s")).executeTakeFirstOrThrow();
    expect(points.issued - points.redeemed).toBe(Number(ledger.s));
    expect(points.reconciliation.balanced).toBe(true);
    expect(points.reconciliation.debt).toEqual({ ledgerNet: 150, outstanding: 150, balanced: true });
    expect(points.outstandingDebt).toEqual({ members: 1, cerezas: 150 });
    // a repayment is counted with the reversals: cerezas that were issued and came back
    const back = await d.db.selectFrom("cereza_ledger").select((eb) => eb.fn.sum<string>("delta").as("s")).where("kind", "in", ["reversal", "debt_repayment"]).executeTakeFirstOrThrow();
    expect(points.issuedByKind.reversal).toBe(Number(back.s));
    expect(Number(back.s)).toBe(-20 - 20 - 300);
    const operations = (await panel.get<AdminOperationsResponse>("/admin/analytics/operations")).body;
    expect(operations.outstandingDebt).toEqual({ members: 1, cerezas: 150 });
    const profile = (await panel.get<{ member: { debt?: number } }>(`/admin/members/${leo.row.id}`)).body;
    expect(profile.member.debt).toBe(150);
  });
});
