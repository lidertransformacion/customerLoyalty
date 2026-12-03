import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdminOverviewResponse, AdminRedemptionRow, AdminStaffRow, Page, RewardValueRow } from "@/src/contract/api";

import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeCounterRedemption, makeHeldRedemption, makeMember, makePilotStore, makeStaff, randomCedula, staffClient, type TestStaff } from "../helpers/factories";
import { auditRows, balanceOf, ledgerOf, signedInAdmin } from "./helpers";

/**
 * What a reward is worth (`/admin/rewards`), the admin's void of a delivered redemption
 * (`POST /admin/redemptions/:id/void`), what the redemption list now shows, and `hasCedula`.
 */

let t: TestApp;
let admin: TestClient;
let adminId: string;
let cashier: TestStaff;

const DAY = 86_400_000;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  const signedIn = await signedInAdmin(t, { name: "Admin De Premios" });
  admin = signedIn.client;
  adminId = signedIn.row.id;
  cashier = await makeStaff(t, { role: "cashier", name: "Cajera De Premios", storeIds: ["calle-93"], cedula: randomCedula() });
});

afterAll(() => t.close());

describe("what a reward is worth", () => {
  it("lists the seed of 0002 as provisional", async () => {
    const res = await admin.get<{ items: RewardValueRow[] }>("/admin/rewards");
    expect(res.status).toBe(200);
    expect(res.body.items.map((row) => [row.rewardId, row.points, row.menuPriceCop, row.costCop, row.provisional, row.updatedBy])).toEqual([
      ["welcome", 0, 16_000, null, true, null],
      ["cappuccino", 300, 12_500, null, true, null],
      ["invite", 150, 12_500, null, true, null],
      ["bagPaz", 1000, 44_100, null, true, null],
    ]);
  });

  it("a new value is a new row, with its reason in the audit log; history keeps its snapshot", async () => {
    const before = await makeMember(t, { name: "Antes Del Precio", verificationLevel: 1, cerezas: 400 });
    const old = await makeCounterRedemption(t, before.row.id, { staffId: cashier.row.id, rewardId: "cappuccino" });
    expect(old.value_cop).toBe(12_500);

    const res = await admin.put<{ reward: RewardValueRow }>("/admin/rewards/cappuccino", { menuPriceCop: 13_500, costCop: 4_200, reason: "Precio de origen único" });
    expect(res.status).toBe(200);
    expect(res.body.reward).toMatchObject({ rewardId: "cappuccino", points: 300, menuPriceCop: 13_500, costCop: 4_200, provisional: false, updatedBy: { id: adminId, name: "Admin De Premios" } });
    const rows = await t.db.selectFrom("reward_values").selectAll().where("reward_id", "=", "cappuccino").orderBy("id").execute();
    expect(rows.map((row) => [row.menu_price_cop, row.set_by])).toEqual([
      [12_500, null],
      [13_500, adminId],
    ]);
    const [line] = (await auditRows(t, "reward.value_set")).slice(-1);
    expect(line).toMatchObject({ target_type: "reward", target_id: "cappuccino", details: { rewardId: "cappuccino", menuPriceCop: 13_500, costCop: 4_200, reason: "Precio de origen único" } });

    // the earlier redemption keeps its value; a new one takes the new one
    expect((await t.db.selectFrom("redemptions").select("value_cop").where("id", "=", old.id).executeTakeFirstOrThrow()).value_cop).toBe(12_500);
    const after = await makeMember(t, { name: "Después Del Precio", verificationLevel: 1, cerezas: 400 });
    expect((await makeCounterRedemption(t, after.row.id, { staffId: cashier.row.id, rewardId: "cappuccino" })).cost_cop).toBe(4_200);
  });

  it("stays provisional on the dashboard until every reward was confirmed, and has a cost only when all do", async () => {
    let exposure = (await admin.get<AdminOverviewResponse>("/admin/analytics/overview")).body.now.exposure;
    expect(exposure).toMatchObject({ provisional: true, costCopPerCereza: null, maxAtCostCop: null, referenceRewardId: "invite" });
    expect((await admin.put("/admin/rewards/invite", { menuPriceCop: 12_500, costCop: 4_200, reason: "Confirmado por finanzas" })).status).toBe(200);
    expect((await admin.put("/admin/rewards/bagPaz", { menuPriceCop: 44_100, costCop: 21_000, reason: "Confirmado por finanzas" })).status).toBe(200);
    exposure = (await admin.get<AdminOverviewResponse>("/admin/analytics/overview")).body.now.exposure;
    expect(exposure.provisional).toBe(false);
    expect(exposure.costCopPerCereza).toBe(4_200 / 150);
    expect(exposure.maxAtCostCop).toBe(Math.round(exposure.cerezasOutstanding * (4_200 / 150)));
  });

  it("refuses an unknown reward, a missing or personal reason and a price out of bounds", async () => {
    expect((await admin.put("/admin/rewards/croissant", { menuPriceCop: 9_000, costCop: null, reason: "No existe este premio" })).status).toBe(400);
    expect((await admin.put("/admin/rewards/invite", { menuPriceCop: 9_000, costCop: null, reason: "" })).status).toBe(422);
    expect((await admin.put("/admin/rewards/invite", { menuPriceCop: 9_000, costCop: null, reason: "Lo dijo 1.098.765.432" })).status).toBe(400);
    expect((await admin.put("/admin/rewards/invite", { menuPriceCop: 0, costCop: null, reason: "Gratis para todos" })).status).toBe(400);
    expect((await admin.put("/admin/rewards/invite", { menuPriceCop: 9_000, costCop: -1, reason: "Costo negativo" })).status).toBe(400);
  });
});

describe("the admin's void", () => {
  it("voids a hand-over of a week ago: the cerezas come back and the dashboard counts it as voided", async () => {
    const member = await makeMember(t, { name: "Canje Equivocado", verificationLevel: 1, cerezas: 400 });
    const weekAgo = new Date(t.clock.now().getTime() - 7 * DAY);
    const redemption = await makeCounterRedemption(t, member.row.id, { staffId: cashier.row.id, rewardId: "invite", at: weekAgo, input: "keyboard" });
    const before = (await admin.get<AdminOverviewResponse>("/admin/analytics/overview")).body.totals;
    expect(await balanceOf(t, member.row.id)).toBe(250);

    const res = await admin.post<{ redemption: AdminRedemptionRow }>(`/admin/redemptions/${redemption.id}/void`, { reason: "wrong_member" });
    expect(res.status).toBe(200);
    expect(res.body.redemption).toMatchObject({
      id: redemption.id,
      memberId: member.row.id,
      memberName: "Canje Equivocado",
      status: "consumed",
      initiatedBy: "counter",
      consumedBy: { id: cashier.row.id, name: "Cajera De Premios" },
      voidedBy: { id: adminId, name: "Admin De Premios" },
      voidReason: "wrong_member",
      presenceInput: "keyboard",
      valueCop: 12_500,
    });
    expect(res.body.redemption.voidedAt).not.toBeNull();
    expect(await balanceOf(t, member.row.id)).toBe(400);
    expect((await ledgerOf(t, member.row.id)).at(-1)).toMatchObject({ kind: "redemption_release", delta: 150, store_id: "calle-93", actor_id: adminId });
    const [line] = (await auditRows(t, "redemption.voided")).slice(-1);
    expect(line).toMatchObject({
      actor_id: adminId,
      target_type: "redemption",
      target_id: redemption.id,
      store_id: "calle-93",
      details: { memberId: member.row.id, rewardId: "invite", cost: 150, reason: "wrong_member", hasNote: false, via: "panel" },
    });

    const after = (await admin.get<AdminOverviewResponse>("/admin/analytics/overview")).body.totals;
    expect(after.redemptions).toBe(before.redemptions - 1);
    expect(after.voids).toBe(before.voids + 1);
    expect(after.redemptionValueCop).toBe(before.redemptionValueCop - 12_500);

    const again = await admin.post(`/admin/redemptions/${redemption.id}/void`, { reason: "wrong_member" });
    expect(again.status).toBe(409);
    expect(again.error?.code).toBe("already_voided");
  });

  it("refuses what was not delivered, what does not exist, a missing note, a cedula in it, and one's own account", async () => {
    const holder = await makeMember(t, { name: "Aún Esperando", verificationLevel: 1, cerezas: 400 });
    const held = await makeHeldRedemption(t, holder.row.id);
    expect((await admin.post(`/admin/redemptions/${held.id}/void`, { reason: "not_delivered" })).status).toBe(404);
    expect((await admin.post(`/admin/redemptions/${crypto.randomUUID()}/void`, { reason: "not_delivered" })).status).toBe(404);

    const member = await makeMember(t, { name: "Otro Canje", verificationLevel: 1, cerezas: 400 });
    const redemption = await makeCounterRedemption(t, member.row.id, { staffId: cashier.row.id });
    expect((await admin.post(`/admin/redemptions/${redemption.id}/void`, { reason: "other" })).status).toBe(422);
    expect((await admin.post(`/admin/redemptions/${redemption.id}/void`, { reason: "other", note: "Era de 1098765432" })).status).toBe(400);
    expect((await admin.post(`/admin/redemptions/${redemption.id}/void`, { reason: "mistake" })).status).toBe(400);

    // an admin whose own cedula is on the member's account
    const cedula = randomCedula();
    const self = await makeMember(t, { name: "Admin Como Cliente", cedula, verificationLevel: 1, cerezas: 400 });
    const own = await makeCounterRedemption(t, self.row.id, { staffId: cashier.row.id });
    const ownAdmin = await makeStaff(t, { role: "admin", cedula });
    const ownClient = await staffClient(t, ownAdmin.row.id, null);
    const refused = await ownClient.post(`/admin/redemptions/${own.id}/void`, { reason: "other", note: "Me equivoqué yo" });
    expect(refused.status).toBe(403);
    expect(refused.error?.code).toBe("self_redemption_blocked");
    expect(await balanceOf(t, self.row.id)).toBe(250);

    // with a note, another admin can
    const ok = await admin.post<{ redemption: AdminRedemptionRow }>(`/admin/redemptions/${own.id}/void`, { reason: "other", note: "El cliente no lo quiso" });
    expect(ok.status).toBe(200);
    expect((await t.db.selectFrom("redemptions").select("void_note").where("id", "=", own.id).executeTakeFirstOrThrow()).void_note).toBe("El cliente no lo quiso");
  });

  it("a redemption of a deleted account is a conflict: there is no balance to give back to", async () => {
    const member = await makeMember(t, { name: "Cuenta Que Se Fue", verificationLevel: 1, cerezas: 400 });
    const redemption = await makeCounterRedemption(t, member.row.id, { staffId: cashier.row.id });
    expect((await admin.post(`/admin/members/${member.row.id}/status`, { status: "deleted", reason: "Pidió borrar su cuenta" })).status).toBe(200);
    expect((await admin.post(`/admin/redemptions/${redemption.id}/void`, { reason: "wrong_member" })).status).toBe(409);
  });
});

describe("the redemption list and the team", () => {
  it("shows the value, who voided, why and how the code arrived, and filters by voided and by origin", async () => {
    const all = await admin.get<Page<AdminRedemptionRow>>("/admin/redemptions", { query: { limit: "200" } });
    expect(all.status).toBe(200);
    const voided = await admin.get<Page<AdminRedemptionRow>>("/admin/redemptions", { query: { voided: "true", limit: "200" } });
    expect(voided.body.items.length).toBeGreaterThan(0);
    expect(voided.body.items.every((row) => row.voidedAt !== null && row.voidedBy !== null && row.voidReason !== null)).toBe(true);
    const standing = await admin.get<Page<AdminRedemptionRow>>("/admin/redemptions", { query: { voided: "false", limit: "200" } });
    expect(standing.body.items.every((row) => row.voidedAt === null && row.voidedBy === null)).toBe(true);
    expect(voided.body.items.length + standing.body.items.length).toBe(all.body.items.length);

    const counter = await admin.get<Page<AdminRedemptionRow>>("/admin/redemptions", { query: { initiatedBy: "counter", limit: "200" } });
    expect(counter.body.items.every((row) => row.initiatedBy === "counter" && row.presenceInput !== null)).toBe(true);
    const app = await admin.get<Page<AdminRedemptionRow>>("/admin/redemptions", { query: { initiatedBy: "member", limit: "200" } });
    expect(app.body.items.every((row) => row.initiatedBy === "member" && row.presenceInput === null)).toBe(true);
    expect(app.body.items).toHaveLength(1);
    expect((await admin.get("/admin/redemptions", { query: { voided: "yes" } })).status).toBe(400);
  });

  it("says whose cedula is on file", async () => {
    const res = await admin.get<{ items: AdminStaffRow[] }>("/admin/staff");
    expect(res.body.items.find((row) => row.id === cashier.row.id)?.hasCedula).toBe(true);
    expect(res.body.items.find((row) => row.id === adminId)?.hasCedula).toBe(false);
  });
});
