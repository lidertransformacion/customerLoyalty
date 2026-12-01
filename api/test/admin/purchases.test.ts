import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdminRedemptionRow, Page, PurchaseResponse, PurchaseView } from "@/src/contract/api";

import { withMemberLock } from "../../src/db/tx";
import type { RedemptionRow } from "../../src/db/types";
import { consumeRedemption, releaseRedemption } from "../../src/domain/redemptions";
import { businessDate } from "../../src/lib/time";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeHeldRedemption, makeMember, makePilotStore, makePurchase, makeStaff, randomCedula, type TestMember, type TestStaff } from "../helpers/factories";
import { auditRows, auditText, balanceOf, ledgerOf, signedInAdmin } from "./helpers";

let t: TestApp;
let admin: TestClient;
let adminId: string;
let cashier93: TestStaff;
let cashierG: TestStaff;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ago = (ms: number) => new Date(t.clock.now().getTime() - ms);

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  const signedIn = await signedInAdmin(t, { name: "Admin De Compras" });
  admin = signedIn.client;
  adminId = signedIn.row.id;
  cashier93 = await makeStaff(t, { role: "cashier", name: "Cajero Noventa", storeIds: ["calle-93"] });
  cashierG = await makeStaff(t, { role: "cashier", name: "Cajera Zona", storeIds: ["zona-g"] });
});

afterAll(() => t.close());

const listPurchases = (query: Record<string, string> = {}) => admin.get<Page<PurchaseView>>("/admin/purchases", { query });
const reverse = (purchaseId: string, body: unknown, client: TestClient = admin) => client.post<PurchaseResponse>(`/admin/purchases/${purchaseId}/reverse`, body);

describe("the list of purchases", () => {
  let ana: TestMember;
  let luis: TestMember;
  const ids: Record<"old" | "yesterday" | "cedula" | "newest", string> = { old: "", yesterday: "", cedula: "", newest: "" };
  let all: string[];

  beforeAll(async () => {
    ana = await makeMember(t, { name: "Ana Lista", cedula: randomCedula() });
    luis = await makeMember(t, { name: "Luis Fila" });
    ids.old = (await makePurchase(t, ana.row.id, { staffId: cashier93.row.id, storeId: "calle-93", amountCop: 30_000, identifiedBy: "qr", at: ago(3 * DAY) })).purchase.id;
    ids.yesterday = (await makePurchase(t, luis.row.id, { staffId: cashier93.row.id, storeId: "calle-93", amountCop: 40_000, identifiedBy: "cedula", at: ago(DAY) })).purchase.id;
    ids.cedula = (await makePurchase(t, ana.row.id, { staffId: cashierG.row.id, storeId: "zona-g", amountCop: 50_000, identifiedBy: "cedula", at: ago(2 * MINUTE) })).purchase.id;
    ids.newest = (await makePurchase(t, luis.row.id, { staffId: cashierG.row.id, storeId: "zona-g", amountCop: 60_000, identifiedBy: "qr", at: ago(MINUTE) })).purchase.id;
    // three days old: far outside the cashier's fifteen minutes and the lead's business day
    const reversed = await reverse(ids.old, { reason: "duplicate" });
    expect(reversed.status).toBe(200);
    all = [ids.newest, ids.cedula, ids.yesterday, ids.old];
  });

  it("is newest first, with the member by first name and last four digits, and reversible by the admin", async () => {
    const res = await listPurchases();
    expect(res.status).toBe(200);
    expect(res.body.items.map((item) => item.id)).toEqual(all);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.items[1]).toMatchObject({
      id: ids.cedula,
      storeId: "zona-g",
      amountCop: 50_000,
      cerezasEarned: 50,
      stampBonus: 20,
      stampsEarned: 1,
      status: "posted",
      identifiedBy: "cedula",
      staff: { id: cashierG.row.id, name: "Cajera Zona" },
      memberFirstName: "Ana",
      memberLastInitial: "L.",
      memberCedulaLast4: ana.cedula.slice(-4),
      reversible: true,
      reversibleUntil: null,
      reversal: null,
    });
    expect(res.body.items[3]).toMatchObject({ id: ids.old, status: "reversed", reversible: false, reversal: { by: { id: adminId, name: "Admin De Compras" }, reason: "duplicate", cerezasReversed: 50, shortfall: 0 } });
    expect(res.text).not.toContain(ana.cedula);
  });

  it("filters by store, status, cashier, member, how the member was identified and business dates", async () => {
    const idsOf = async (query: Record<string, string>) => (await listPurchases(query)).body.items.map((item) => item.id);
    expect(await idsOf({ storeId: "zona-g" })).toEqual([ids.newest, ids.cedula]);
    expect(await idsOf({ storeId: "usaquen" })).toEqual([]);
    expect(await idsOf({ status: "reversed" })).toEqual([ids.old]);
    expect(await idsOf({ status: "posted" })).toEqual([ids.newest, ids.cedula, ids.yesterday]);
    expect(await idsOf({ staffId: cashier93.row.id })).toEqual([ids.yesterday, ids.old]);
    expect(await idsOf({ memberId: ana.row.id })).toEqual([ids.cedula, ids.old]);
    expect(await idsOf({ identifiedBy: "cedula" })).toEqual([ids.cedula, ids.yesterday]);
    expect(await idsOf({ memberId: luis.row.id, storeId: "zona-g", identifiedBy: "qr", status: "posted" })).toEqual([ids.newest]);

    // business dates are the store's (Bogotá), inclusive at both ends
    const dateOf = new Map((await listPurchases()).body.items.map((item) => [item.id, item.businessDate]));
    const yesterday = businessDate(ago(DAY));
    const old = businessDate(ago(3 * DAY));
    expect(dateOf.get(ids.yesterday)).toBe(yesterday);
    expect(await idsOf({ from: yesterday, to: yesterday })).toEqual(all.filter((id) => dateOf.get(id) === yesterday));
    expect(await idsOf({ from: old, to: yesterday })).toEqual(all.filter((id) => (dateOf.get(id) ?? "") <= yesterday));
    expect(await idsOf({ to: old })).toEqual([ids.old]);
    expect(await idsOf({ from: businessDate(new Date(t.clock.now().getTime() + DAY)) })).toEqual([]);
  });

  it("pages with an opaque cursor: every row once, in order, whatever the page size", async () => {
    for (const limit of ["1", "2", "3"]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res: Awaited<ReturnType<typeof listPurchases>> = await listPurchases({ limit, ...(cursor ? { cursor } : {}) });
        expect(res.status).toBe(200);
        expect(res.body.items.length).toBeLessThanOrEqual(Number(limit));
        seen.push(...res.body.items.map((item) => item.id));
        cursor = res.body.nextCursor;
        pages += 1;
      } while (cursor && pages < 10);
      expect(seen, `limit ${limit}`).toEqual(all);
      expect(pages).toBe(Math.ceil(all.length / Number(limit)));
    }
    // the cursor keeps its place under a filter too
    const first = await listPurchases({ limit: "1", status: "posted" });
    const second = await listPurchases({ limit: "1", status: "posted", cursor: first.body.nextCursor ?? "" });
    expect([first.body.items[0]?.id, second.body.items[0]?.id]).toEqual([ids.newest, ids.cedula]);
  });

  it("refuses a filter it cannot read", async () => {
    const bad: [Record<string, string>, string][] = [
      [{ cursor: "no-es-un-cursor" }, "query.cursor"],
      [{ cursor: Buffer.from(JSON.stringify(["ayer", "x"])).toString("base64url") }, "query.cursor"],
      [{ from: "2026-02-30" }, "query.from"],
      [{ from: "30/11/2026" }, "query.from"],
      [{ from: "2026-12-02", to: "2026-12-01" }, "query.from"],
      [{ status: "pending" }, "query.status"],
      [{ memberId: ana.cedula }, "query.memberId"],
      [{ limit: "0" }, "query.limit"],
      [{ limit: "201" }, "query.limit"],
      [{ cedula: ana.cedula }, "query.cedula"],
    ];
    for (const [query, field] of bad) {
      const res = await listPurchases(query);
      expect(res.status, JSON.stringify(query)).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
      expect(res.error?.fields, JSON.stringify(query)).toHaveProperty([field]);
      expect(res.text).not.toContain(ana.cedula);
    }
  });

  it("every listing is audited with its filters", async () => {
    await listPurchases({ memberId: ana.row.id, storeId: "zona-g", status: "posted", limit: "5" });
    const row = (await auditRows(t, "admin.purchases_listed")).at(-1);
    expect(row).toMatchObject({
      actor_id: adminId,
      actor_role: "admin",
      target_type: "member",
      target_id: ana.row.id,
      store_id: "zona-g",
      details: { filters: { memberId: ana.row.id, storeId: "zona-g", status: "posted", limit: 5 }, results: 1 },
    });
    await listPurchases();
    expect((await auditRows(t, "admin.purchases_listed")).at(-1)).toMatchObject({ target_type: null, store_id: null, details: { filters: {}, results: 4 } });
  });
});

describe("the list of redemptions", () => {
  let rosa: TestMember;
  let tomas: TestMember;
  let consumed: RedemptionRow;
  let released: RedemptionRow;
  let held: RedemptionRow;
  let older: RedemptionRow;
  let all: string[];

  beforeAll(async () => {
    rosa = await makeMember(t, { name: "Rosa Canje", verificationLevel: 1, cerezas: 900 });
    tomas = await makeMember(t, { name: "Tomás Viejo", verificationLevel: 1, cerezas: 300 });
    older = await makeHeldRedemption(t, tomas.row.id, { rewardId: "invite", at: ago(2 * DAY) });
    await withMemberLock(t.db, tomas.row.id, (trx) => consumeRedemption(trx, tomas.row.id, older.id, { staffId: cashierG.row.id, storeId: "zona-g", now: ago(2 * DAY - MINUTE) }));
    // yesterday: a reward handed over today would use up the day's allowance (rule version 2) and refuse the holds below
    consumed = await makeHeldRedemption(t, rosa.row.id, { rewardId: "cappuccino", at: ago(DAY + 9 * MINUTE) });
    await withMemberLock(t.db, rosa.row.id, (trx) => consumeRedemption(trx, rosa.row.id, consumed.id, { staffId: cashier93.row.id, storeId: "calle-93", now: ago(DAY + 8 * MINUTE) }));
    released = await makeHeldRedemption(t, rosa.row.id, { rewardId: "invite", at: ago(6 * MINUTE) });
    await withMemberLock(t.db, rosa.row.id, (trx) => releaseRedemption(trx, rosa.row.id, released.id, ago(5 * MINUTE)));
    held = await makeHeldRedemption(t, rosa.row.id, { rewardId: "invite", at: ago(MINUTE) });
    all = [held.id, released.id, consumed.id, older.id];
  });

  const listRedemptions = (query: Record<string, string> = {}) => admin.get<Page<AdminRedemptionRow>>("/admin/redemptions", { query });
  const idsOf = async (query: Record<string, string>) => (await listRedemptions(query)).body.items.map((item) => item.id);

  it("is newest first, with the member and who handed the reward over", async () => {
    const res = await listRedemptions();
    expect(res.status).toBe(200);
    expect(res.body.items.map((item) => item.id)).toEqual(all);
    expect(res.body.nextCursor).toBeNull();
    expect(res.body.items[2]).toMatchObject({
      id: consumed.id,
      rewardId: "cappuccino",
      cost: 300,
      status: "consumed",
      consumedStoreId: "calle-93",
      consumedBy: { id: cashier93.row.id, name: "Cajero Noventa" },
      memberId: rosa.row.id,
      memberName: "Rosa Canje",
    });
    expect(res.body.items[0]).toMatchObject({ id: held.id, status: "held", consumedAt: null, consumedBy: null, consumedStoreId: null });
    expect(res.body.items[1]).toMatchObject({ id: released.id, status: "released", consumedBy: null });
  });

  it("filters by status, store of the hand-over, member and business dates, and pages", async () => {
    expect(await idsOf({ status: "consumed" })).toEqual([consumed.id, older.id]);
    expect(await idsOf({ status: "held" })).toEqual([held.id]);
    expect(await idsOf({ status: "expired" })).toEqual([]);
    expect(await idsOf({ storeId: "zona-g" })).toEqual([older.id]);
    expect(await idsOf({ memberId: tomas.row.id })).toEqual([older.id]);
    expect(await idsOf({ memberId: rosa.row.id, status: "released" })).toEqual([released.id]);

    const dayOf = (row: RedemptionRow) => businessDate(row.created_at);
    const rows = [held, released, consumed, older];
    expect(await idsOf({ from: dayOf(older), to: dayOf(older) })).toEqual(rows.filter((row) => dayOf(row) === dayOf(older)).map((row) => row.id));
    expect(await idsOf({ from: dayOf(held) })).toEqual(rows.filter((row) => dayOf(row) >= dayOf(held)).map((row) => row.id));
    expect(await idsOf({ to: businessDate(ago(10 * DAY)) })).toEqual([]);

    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const res: Awaited<ReturnType<typeof listRedemptions>> = await listRedemptions({ limit: "1", ...(cursor ? { cursor } : {}) });
      expect(res.body.items).toHaveLength(1);
      seen.push(...res.body.items.map((item) => item.id));
      cursor = res.body.nextCursor;
    } while (cursor && seen.length < 10);
    expect(seen).toEqual(all);
  });

  it("refuses what it cannot read, and every listing is audited", async () => {
    const bad: Record<string, string>[] = [{ status: "pending" }, { from: "2026-13-01" }, { from: "2026-12-02", to: "2026-12-01" }, { cursor: "%%%" }, { nombre: "Rosa" }];
    for (const query of bad) {
      const res = await listRedemptions(query);
      expect(res.status, JSON.stringify(query)).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
    }
    await listRedemptions({ memberId: rosa.row.id, status: "consumed" });
    expect((await auditRows(t, "admin.redemptions_listed")).at(-1)).toMatchObject({
      actor_id: adminId,
      target_type: "member",
      target_id: rosa.row.id,
      details: { filters: { memberId: rosa.row.id, status: "consumed" }, results: 1 },
    });
    expect(await auditText(t)).not.toContain("Rosa");
  });
});

describe("an admin reversal", () => {
  it("undoes a purchase of any age: cerezas back, stamp revoked, receipt free again, all in the audit log", async () => {
    const member = await makeMember(t, { cerezas: 100 });
    const bought = await makePurchase(t, member.row.id, { staffId: cashier93.row.id, amountCop: 80_000, receiptRef: "36725-033-0500", at: ago(40 * DAY) });
    expect(await balanceOf(t, member.row.id)).toBe(200);

    const res = await reverse(bought.purchase.id, { reason: "wrong_member", note: "  Era de otra mesa  " });
    expect(res.status).toBe(200);
    expect(res.body.purchase).toMatchObject({
      id: bought.purchase.id,
      status: "reversed",
      reversible: false,
      reversibleUntil: null,
      reversal: { by: { id: adminId, name: "Admin De Compras" }, reason: "wrong_member", note: "Era de otra mesa", cerezasReversed: 100, shortfall: 0 },
    });
    expect(await balanceOf(t, member.row.id)).toBe(100);
    expect((await ledgerOf(t, member.row.id)).at(-1)).toMatchObject({ kind: "reversal", delta: -100, purchase_id: bought.purchase.id, actor_type: "staff", actor_id: adminId });
    const stamps = await t.db.selectFrom("stamps").select(["revoked_at", "revoked_reason"]).where("purchase_id", "=", bought.purchase.id).execute();
    expect(stamps).toHaveLength(1);
    expect(stamps[0]?.revoked_at).not.toBeNull();
    expect((await t.db.selectFrom("members").select(["visits", "last_purchase_at"]).where("id", "=", member.row.id).executeTakeFirstOrThrow())).toEqual({ visits: 0, last_purchase_at: null });

    const audited = (await auditRows(t, "purchase.reversed")).filter((row) => row.target_id === bought.purchase.id);
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({
      actor_id: adminId,
      actor_role: "admin",
      store_id: "calle-93",
      details: { memberId: member.row.id, purchaseStoreId: "calle-93", reasonCode: "wrong_member", hasNote: true, cerezasReversed: 100, shortfall: 0, revokedStamps: 1, releasedRedemptionIds: [], via: "panel" },
    });
    // the typed note stays beside the purchase and out of the log
    expect(JSON.stringify(audited[0])).not.toContain("otra mesa");

    // the receipt can be registered again, for the right member this time
    const again = await makePurchase(t, (await makeMember(t)).row.id, { staffId: cashier93.row.id, amountCop: 80_000, receiptRef: "36725-033-0500" });
    expect(again.purchase.status).toBe("posted");
  });

  it("is refused without a reason code, with `other` and no note, with a cedula in the note, twice, or for nothing", async () => {
    const cedula = randomCedula();
    const member = await makeMember(t, { cedula, cerezas: 0 });
    const bought = await makePurchase(t, member.row.id, { staffId: cashier93.row.id, amountCop: 10_000 });
    // a missing reason code is `required`, like any other missing field; one that is not on the list is `invalid`
    expect((await reverse(bought.purchase.id, {})).error).toMatchObject({ code: "validation_failed", fields: { reason: "required" } });
    expect((await reverse(bought.purchase.id, { reason: "because" })).error).toMatchObject({ code: "validation_failed", fields: { reason: "invalid" } });
    for (const body of [{ reason: "other" }, { reason: "other", note: "   " }]) {
      const res = await reverse(bought.purchase.id, body);
      expect(res.status).toBe(422);
      expect(res.error).toMatchObject({ code: "reason_required", fields: { note: "required" } });
    }
    const withCedula = await reverse(bought.purchase.id, { reason: "other", note: `El de la cédula ${cedula}` });
    expect(withCedula.error).toMatchObject({ code: "validation_failed", fields: { note: "invalid" } });
    expect(withCedula.text).not.toContain(cedula);
    expect(await balanceOf(t, member.row.id)).toBe(30);
    expect((await auditRows(t, "purchase.reversed")).filter((row) => row.target_id === bought.purchase.id)).toHaveLength(0);

    expect((await reverse(bought.purchase.id, { reason: "other", note: "El cliente devolvió el pedido" })).status).toBe(200);
    const twice = await reverse(bought.purchase.id, { reason: "refund" });
    expect(twice.status).toBe(409);
    expect(twice.error?.code).toBe("already_reversed");
    expect(await balanceOf(t, member.row.id)).toBe(0);

    const missing = await reverse(crypto.randomUUID(), { reason: "refund" });
    expect(missing.status).toBe(404);
    expect(missing.error?.code).toBe("not_found");
    expect((await reverse("no-es-un-id", { reason: "refund" })).status).toBe(400);
  });

  it("takes back what is left and records the rest as a shortfall, never a negative balance", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const bought = await makePurchase(t, member.row.id, { staffId: cashier93.row.id, amountCop: 50_000 });
    expect(await balanceOf(t, member.row.id)).toBe(70);
    const spent = await admin.post(`/admin/members/${member.row.id}/adjustments`, { delta: -60, reason: "Simula cerezas ya gastadas" }, { idempotencyKey: true });
    expect(spent.status).toBe(201);

    const res = await reverse(bought.purchase.id, { reason: "refund" });
    expect(res.body.purchase.reversal).toMatchObject({ cerezasReversed: 10, shortfall: 60 });
    expect(await balanceOf(t, member.row.id)).toBe(0);
    expect((await auditRows(t, "purchase.reversed")).filter((row) => row.target_id === bought.purchase.id)[0]).toMatchObject({ details: { cerezasReversed: 10, shortfall: 60 } });
  });

  it("puts a reward the member is holding back first, so held cerezas cannot dodge the reversal", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 100 });
    const bought = await makePurchase(t, member.row.id, { staffId: cashier93.row.id, amountCop: 100_000 });
    const hold = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    expect(await balanceOf(t, member.row.id)).toBe(70);

    const res = await reverse(bought.purchase.id, { reason: "wrong_amount" });
    expect(res.body.purchase.reversal).toMatchObject({ cerezasReversed: 120, shortfall: 0 });
    expect(await balanceOf(t, member.row.id)).toBe(100);
    expect((await t.db.selectFrom("redemptions").select("status").where("id", "=", hold.id).executeTakeFirstOrThrow()).status).toBe("released");
    const released = (await auditRows(t, "redemption.released")).filter((row) => row.target_id === hold.id);
    expect(released).toHaveLength(1);
    expect(released[0]).toMatchObject({ actor_id: adminId, details: { memberId: member.row.id, rewardId: "invite", cost: 150, cause: "purchase_reversed", purchaseId: bought.purchase.id } });
    expect((await auditRows(t, "purchase.reversed")).filter((row) => row.target_id === bought.purchase.id)[0]).toMatchObject({ details: { releasedRedemptionIds: [hold.id] } });
  });

  it("two admins reversing the same purchase at once: it is reversed once", async () => {
    const other = await signedInAdmin(t);
    const member = await makeMember(t, { cerezas: 100 });
    const bought = await makePurchase(t, member.row.id, { staffId: cashier93.row.id, amountCop: 50_000 });
    const answers = await Promise.all([reverse(bought.purchase.id, { reason: "duplicate" }), reverse(bought.purchase.id, { reason: "duplicate" }, other.client), reverse(bought.purchase.id, { reason: "refund" })]);
    expect(answers.map((res) => res.status).sort()).toEqual([200, 409, 409]);
    for (const res of answers.filter((answer) => answer.status === 409)) expect(res.error?.code).toBe("already_reversed");
    expect(await balanceOf(t, member.row.id)).toBe(100);
    expect((await ledgerOf(t, member.row.id)).filter((row) => row.kind === "reversal")).toHaveLength(1);
    expect((await auditRows(t, "purchase.reversed")).filter((row) => row.target_id === bought.purchase.id)).toHaveLength(1);
  });

  it("a purchase of a deleted account is not reversed: there is no balance left to correct", async () => {
    const member = await makeMember(t);
    const bought = await makePurchase(t, member.row.id, { staffId: cashier93.row.id });
    expect((await admin.post(`/admin/members/${member.row.id}/status`, { status: "deleted", reason: "Solicitud de supresión" })).status).toBe(200);
    const res = await reverse(bought.purchase.id, { reason: "refund" });
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("conflict");
    expect((await t.db.selectFrom("purchases").select("status").where("id", "=", bought.purchase.id).executeTakeFirstOrThrow()).status).toBe("posted");
  });
});
