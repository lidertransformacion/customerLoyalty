import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdminTierConfigResponse, AdminTierOverviewResponse, HomeDocument, MemberSessionResponse, MeTierResponse, SetTierConfigRequest } from "@/src/contract/api";
import { DEFAULT_TIER_RULES, TIERS, type Tier, type TierRules } from "@/src/data/rules";

import { withMemberLock } from "../../src/db/tx";
import { reversePurchase } from "../../src/domain/purchases";
import { currentTierConfig, evaluateDueTiers, tierConfigVersion } from "../../src/domain/tiers";
import { businessDate } from "../../src/lib/time";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeMember, makePilotStore, makePurchase, makeStaff, memberClient, staffClient } from "../helpers/factories";
import { audits, register, standAtNoon, till } from "../counter/helpers";

/**
 * The cards (schema 7): Café, Plata, Oro, Negra. What the migration seeds, how a member goes up
 * and down, the multiplier as its own ledger line and its exact reversal, two purchases at once,
 * the secret perks, and the panel's routes with who may call them.
 */

const DAY = 86_400_000;

let t: TestApp;
let admin: TestClient;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  standAtNoon(t);
  admin = await staffClient(t, (await makeStaff(t, { role: "admin" })).row.id, null);
});

afterAll(() => t.close());

/** A new version of the rules, written straight to the books (as the panel would, without the HTTP). */
async function useRules(levels: Record<Exclude<Tier, "cafe">, [number, number, number, number]>, graceDays = 30): Promise<number> {
  const version = (await currentTierConfig(t.db)).version + 1;
  await t.db.insertInto("tier_configs").values({ version, window_days: 90, grace_days: graceDays, note: "prueba" }).execute();
  await t.db
    .insertInto("tier_config_levels")
    .values(
      TIERS.map((tier) => {
        const [minVisits, minSpend, minStores, permille] = tier === "cafe" ? [0, 0, 0, 1000] : levels[tier];
        return {
          version,
          tier,
          min_visits: minVisits,
          min_spend_cop: minSpend,
          min_stores: minStores,
          multiplier_permille: permille,
          perks: JSON.stringify(DEFAULT_TIER_RULES.levels.find((level) => level.tier === tier)?.perks ?? []),
        };
      }),
    )
    .execute();
  return version;
}

const SMALL: Record<Exclude<Tier, "cafe">, [number, number, number, number]> = { plata: [2, 100_000, 1, 1100], oro: [3, 200_000, 1, 1250], negra: [4, 300_000, 2, 1500] };

async function setTier(memberId: string, tier: Tier, graceUntil: string | null = null): Promise<void> {
  await t.db.updateTable("member_tiers").set({ tier, grace_until: graceUntil }).where("member_id", "=", memberId).execute();
}

async function state(memberId: string) {
  return t.db.selectFrom("member_tiers").selectAll().where("member_id", "=", memberId).executeTakeFirstOrThrow();
}

async function history(memberId: string) {
  return t.db.selectFrom("tier_history").selectAll().where("member_id", "=", memberId).orderBy("id").execute();
}

function daysAgo(n: number): Date {
  return new Date(t.clock.now().getTime() - n * DAY);
}

describe("migration 0007", () => {
  it("seeds version 1 as the owner's proposal, with the defaults of the shared rules", async () => {
    const v1 = await tierConfigVersion(t.db, 1);
    expect(v1).not.toBeNull();
    expect(v1?.proposal).toBe(true);
    expect({ windowDays: v1?.windowDays, graceDays: v1?.graceDays, levels: v1?.levels }).toEqual({
      windowDays: DEFAULT_TIER_RULES.windowDays,
      graceDays: DEFAULT_TIER_RULES.graceDays,
      levels: DEFAULT_TIER_RULES.levels,
    } satisfies TierRules);
  });

  it("starts every new member at Café, with its first line of history", async () => {
    const member = await makeMember(t);
    expect(await state(member.row.id)).toMatchObject({ tier: "cafe", grace_until: null });
    expect(await history(member.row.id)).toMatchObject([{ kind: "initial", from_tier: null, to_tier: "cafe", reason: "signup" }]);
  });

  it("keeps the rules and the history append-only", async () => {
    const member = await makeMember(t);
    await expect(sql`UPDATE tier_configs SET grace_days = 1`.execute(t.db)).rejects.toThrow();
    await expect(sql`DELETE FROM tier_config_levels`.execute(t.db)).rejects.toThrow();
    await expect(sql`DELETE FROM tier_history WHERE member_id = ${member.row.id}`.execute(t.db)).rejects.toThrow();
  });
});

describe("going up", () => {
  it("at once, when the purchase makes the member qualify (visits AND spend)", async () => {
    await useRules(SMALL);
    const member = await makeMember(t);
    const first = await makePurchase(t, member.row.id, { amountCop: 60_000, at: daysAgo(2) });
    expect(first.tier).toEqual({ before: "cafe", after: "cafe" });
    // spend reached on one day is not enough: two visits are asked
    const same = await makePurchase(t, member.row.id, { amountCop: 60_000, at: daysAgo(2) });
    expect(same.tier.after).toBe("cafe");
    const second = await makePurchase(t, member.row.id, { amountCop: 10_000, at: daysAgo(1) });
    expect(second.tier).toEqual({ before: "cafe", after: "plata" });
    // the purchase that lifted the card was paid at the card shown: Café, no bonus
    expect(second.earned.tierBonus).toBeUndefined();
    expect((await state(member.row.id)).tier).toBe("plata");
    expect((await history(member.row.id)).at(-1)).toMatchObject({ kind: "up", from_tier: "cafe", to_tier: "plata", reason: "purchase", purchase_id: second.purchase.id, visits: 2, spend_cop: 130_000 });
  });

  it("asks Negra for two different stores", async () => {
    await useRules(SMALL);
    const member = await makeMember(t);
    for (let day = 4; day >= 1; day -= 1) await makePurchase(t, member.row.id, { amountCop: 100_000, at: daysAgo(day) });
    expect((await state(member.row.id)).tier).toBe("oro");
    await makePurchase(t, member.row.id, { amountCop: 5_000, storeId: "zona-g", at: daysAgo(0) });
    expect((await state(member.row.id)).tier).toBe("negra");
  });

  it("two purchases at once crossing the threshold: one step up, one line of history", async () => {
    await useRules({ plata: [1, 100_000, 1, 1100], oro: [3, 200_000, 1, 1250], negra: [4, 300_000, 2, 1500] });
    const member = await makeMember(t);
    const both = await Promise.all([makePurchase(t, member.row.id, { amountCop: 60_000 }), makePurchase(t, member.row.id, { amountCop: 60_000 })]);
    expect(both.map((posted) => posted.purchase.tier).sort()).toEqual(["cafe", "cafe"]);
    expect(both.map((posted) => posted.tier.after).sort()).toEqual(["cafe", "plata"]);
    const ups = (await history(member.row.id)).filter((row) => row.kind === "up");
    expect(ups).toHaveLength(1);
    expect((await state(member.row.id)).tier).toBe("plata");
    const bonuses = await t.db.selectFrom("cereza_ledger").select("id").where("member_id", "=", member.row.id).where("kind", "=", "tier_bonus").execute();
    expect(bonuses).toHaveLength(0);
  });
});

describe("the multiplier", () => {
  it("pays «Bono Plata» as its own ledger line, floor, and a reversal takes back exactly what the purchase gave", async () => {
    await useRules(SMALL);
    const member = await makeMember(t);
    await setTier(member.row.id, "plata");
    const balanceBefore = (await t.db.selectFrom("members").select("cerezas").where("id", "=", member.row.id).executeTakeFirstOrThrow()).cerezas;

    const cashier = await till(t);
    const res = await register(t, cashier, member.row.id, { amountCop: 65_000 });
    expect(res.status).toBe(201);
    expect(res.body.earned).toMatchObject({ base: 65, tierBonus: 6, stampBonus: 20, total: 91 });
    expect(res.body.tier).toEqual({ before: "plata", after: "plata" });
    expect(res.body.member.tier).toBe("plata");

    const rows = await t.db.selectFrom("cereza_ledger").selectAll().where("purchase_id", "=", res.body.purchase.id).orderBy("id").execute();
    expect(rows.map((row) => [row.kind, row.delta])).toEqual([
      ["purchase", 65],
      ["tier_bonus", 6],
      ["stamp_bonus", 20],
    ]);
    expect(rows[1]?.label_args).toEqual({ tier: "plata" });
    const purchase = await t.db.selectFrom("purchases").selectAll().where("id", "=", res.body.purchase.id).executeTakeFirstOrThrow();
    expect(purchase).toMatchObject({ tier: "plata", tier_bonus: 6, cerezas_earned: 65 });

    const adminRow = await makeStaff(t, { role: "admin" });
    const reversed = await withMemberLock(t.db, member.row.id, (trx, row) =>
      reversePurchase(trx, row, purchase, { by: { id: adminRow.row.id, role: "admin", storeId: null }, reason: "wrong_amount", now: t.clock.now() }),
    );
    expect(reversed.reversed).toBe(91);
    const reversal = await t.db.selectFrom("cereza_ledger").selectAll().where("purchase_id", "=", purchase.id).where("kind", "=", "reversal").executeTakeFirstOrThrow();
    expect(reversal.delta).toBe(-91);
    const balanceAfter = (await t.db.selectFrom("members").select("cerezas").where("id", "=", member.row.id).executeTakeFirstOrThrow()).cerezas;
    expect(balanceAfter).toBe(balanceBefore);
  });

  it("is ×1,25 at Oro and ×1,50 at Negra, rounding down", async () => {
    await useRules(SMALL);
    const oro = await makeMember(t);
    const negra = await makeMember(t);
    await setTier(oro.row.id, "oro");
    await setTier(negra.row.id, "negra");
    expect((await makePurchase(t, oro.row.id, { amountCop: 65_000 })).earned.tierBonus).toBe(16);
    expect((await makePurchase(t, negra.row.id, { amountCop: 65_000 })).earned.tierBonus).toBe(32);
  });
});

describe("going down", () => {
  it("a reversal never drops the card on the spot: the grace starts", async () => {
    await useRules({ plata: [1, 100_000, 1, 1100], oro: [3, 200_000, 1, 1250], negra: [4, 300_000, 2, 1500] });
    const member = await makeMember(t);
    const posted = await makePurchase(t, member.row.id, { amountCop: 120_000 });
    expect(posted.tier.after).toBe("plata");
    const adminRow = await makeStaff(t, { role: "admin" });
    const purchase = await t.db.selectFrom("purchases").selectAll().where("id", "=", posted.purchase.id).executeTakeFirstOrThrow();
    await withMemberLock(t.db, member.row.id, (trx, row) => reversePurchase(trx, row, purchase, { by: { id: adminRow.row.id, role: "admin", storeId: null }, reason: "refund", now: t.clock.now() }));
    const after = await state(member.row.id);
    expect(after.tier).toBe("plata");
    expect(after.grace_until).not.toBeNull();
    expect((await history(member.row.id)).at(-1)).toMatchObject({ kind: "grace_started", reason: "reversal", to_tier: "plata" });
  });

  it("the daily run keeps the card through the grace, then steps down one card at a time", async () => {
    await useRules(SMALL);
    const member = await makeMember(t);
    await setTier(member.row.id, "oro");
    const now = t.clock.now();
    const today = businessDate(now);

    await evaluateDueTiers(t.db, now);
    const first = await state(member.row.id);
    expect(first).toMatchObject({ tier: "oro", evaluated_on: today });
    const graceUntil = first.grace_until as string;
    expect(Date.parse(graceUntil) - Date.parse(today)).toBe(30 * DAY);

    // the same day again does nothing
    await evaluateDueTiers(t.db, now);
    expect((await history(member.row.id)).filter((row) => row.kind === "grace_started")).toHaveLength(1);

    // the last day of the grace: still Oro
    await evaluateDueTiers(t.db, new Date(now.getTime() + 30 * DAY));
    expect((await state(member.row.id)).tier).toBe("oro");

    // the day after: Plata, never straight to Café, and a new grace
    await evaluateDueTiers(t.db, new Date(now.getTime() + 31 * DAY));
    const second = await state(member.row.id);
    expect(second.tier).toBe("plata");
    expect(second.grace_until).not.toBeNull();

    await evaluateDueTiers(t.db, new Date(now.getTime() + 62 * DAY));
    expect(await state(member.row.id)).toMatchObject({ tier: "cafe", grace_until: null });
    expect((await history(member.row.id)).map((row) => row.kind)).toEqual(["initial", "grace_started", "down", "down"]);
  });

  it("qualifying again clears the grace", async () => {
    await useRules({ plata: [1, 100_000, 1, 1100], oro: [3, 200_000, 1, 1250], negra: [4, 300_000, 2, 1500] });
    const member = await makeMember(t);
    await setTier(member.row.id, "plata", businessDate(new Date(t.clock.now().getTime() + 10 * DAY)));
    await makePurchase(t, member.row.id, { amountCop: 120_000 });
    expect(await state(member.row.id)).toMatchObject({ tier: "plata", grace_until: null });
    expect((await history(member.row.id)).at(-1)).toMatchObject({ kind: "grace_cleared", reason: "purchase" });
  });
});

describe("the member's app", () => {
  it("GET /me and Home carry the card, its window and the next card", async () => {
    await useRules(SMALL);
    const member = await makeMember(t);
    await makePurchase(t, member.row.id, { amountCop: 60_000, at: daysAgo(3) });
    const client = await memberClient(t, member.row.id);
    const me = await client.get<MemberSessionResponse>("/me");
    expect(me.status).toBe(200);
    expect(me.body.member.tier).toMatchObject({
      current: "cafe",
      qualified: "cafe",
      graceUntil: null,
      multiplierPermille: 1000,
      activity: { visits: 1, spendCop: 60_000, stores: 1 },
      next: { tier: "plata", minVisits: 2, minSpendCop: 100_000, minStores: 1, multiplierPermille: 1100 },
      window: { days: 90 },
    });
    expect(me.body.member.tier?.series).toHaveLength(6);
    expect(me.body.member.tier?.series.reduce((sum, month) => sum + month.spendCop, 0)).toBe(60_000);
  });

  it("Home tells the phone the card went up, once", async () => {
    await useRules(SMALL);
    const member = await makeMember(t);
    await makePurchase(t, member.row.id, { amountCop: 60_000, at: daysAgo(1) });
    const client = await memberClient(t, member.row.id);
    const before = await client.get<HomeDocument>("/me/home");
    await makePurchase(t, member.row.id, { amountCop: 60_000 });
    const after = await client.get<HomeDocument>("/me/home", { query: { since: before.body.member.lastLedgerId ?? "0" } });
    expect(after.body.news?.tierUp).toBe("plata");
    expect(after.body.member.tier?.current).toBe("plata");
  });

  it("GET /me/tier never sends a secret perk of a card the member has not reached", async () => {
    await useRules(SMALL);
    const member = await makeMember(t);
    const client = await memberClient(t, member.row.id);
    const cafe = await client.get<MeTierResponse>("/me/tier");
    expect(cafe.status).toBe(200);
    expect(cafe.body.levels.map((level) => level.tier)).toEqual(["cafe", "plata", "oro", "negra"]);
    for (const level of cafe.body.levels.slice(1)) {
      const secrets = level.perks.filter((perk) => perk.secret);
      expect(secrets.length).toBeGreaterThan(0);
      for (const secret of secrets) expect(secret).toEqual({ icon: "surprise", title: null, body: null, secret: true, locked: true });
    }
    for (const title of ["Tu bebida de la casa, a tu nombre", "Una cata privada", "Un día en la finca"]) expect(cafe.text).not.toContain(title);
    // the open perks are there, the coworking among them
    expect(cafe.text).toContain("Pase de coworking");

    await setTier(member.row.id, "oro");
    const oro = await client.get<MeTierResponse>("/me/tier");
    expect(oro.text).toContain("Tu bebida de la casa, a tu nombre");
    expect(oro.text).toContain("Una cata privada");
    expect(oro.text).not.toContain("Un día en la finca");
    expect(oro.body.tier.current).toBe("oro");
  });
});

describe("the panel", () => {
  function body(rules: TierRules = DEFAULT_TIER_RULES, note = "Ajuste de prueba"): SetTierConfigRequest {
    return { windowDays: rules.windowDays, graceDays: rules.graceDays, levels: rules.levels.map((level) => ({ ...level, perks: level.perks.map((perk) => ({ ...perk })) })), note };
  }

  it("reads the rules in force and its versions", async () => {
    const res = await admin.get<AdminTierConfigResponse>("/admin/tiers");
    expect(res.status).toBe(200);
    expect(res.body.config.levels.map((level) => level.tier)).toEqual(["cafe", "plata", "oro", "negra"]);
    expect(res.body.versions.at(-1)).toMatchObject({ version: 1, proposal: true, createdBy: null });
  });

  it("refuses thresholds that do not strictly increase, naming each field, and saves nothing", async () => {
    const before = (await currentTierConfig(t.db)).version;
    const bad = structuredClone(DEFAULT_TIER_RULES);
    bad.levels[2]!.minVisits = 10;
    bad.levels[3]!.minSpendCop = 1_500_000;
    const res = await admin.put("/admin/tiers", body(bad));
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe("validation_failed");
    expect(res.error?.fields).toMatchObject({ "levels.oro.minVisits": "not_increasing", "levels.negra.minSpendCop": "not_increasing" });
    const noNote = await admin.put("/admin/tiers", body(DEFAULT_TIER_RULES, ""));
    expect(noNote.error?.fields).toMatchObject({ note: "required" });
    expect((await currentTierConfig(t.db)).version).toBe(before);
  });

  it("saves a new version, audited, and the old one stays", async () => {
    const before = (await currentTierConfig(t.db)).version;
    const next = structuredClone(DEFAULT_TIER_RULES);
    next.levels[1]!.perks.push({ icon: "meeting", title: "Sala de reuniones", body: "1 hora al mes.", secret: false });
    const res = await admin.put<AdminTierConfigResponse>("/admin/tiers", body(next, "Sala para Plata"));
    expect(res.status).toBe(200);
    expect(res.body.config.version).toBe(before + 1);
    expect(res.body.config.proposal).toBe(false);
    expect(res.body.config.levels[1]?.perks.at(-1)).toEqual({ icon: "meeting", title: "Sala de reuniones", body: "1 hora al mes.", secret: false });
    expect(await tierConfigVersion(t.db, before)).not.toBeNull();
    const lines = await audits(t, "tier.config_changed");
    expect(lines.at(-1)).toMatchObject({ target_type: "tier_config", target_id: String(before + 1) });
  });

  it("shows the cards held, who is close to the next one and who is in grace; test accounts stay out of the numbers", async () => {
    await useRules(SMALL);
    const near = await makeMember(t, { name: "Cerca Desubir" });
    await makePurchase(t, near.row.id, { amountCop: 90_000, at: daysAgo(5) });
    await makePurchase(t, near.row.id, { amountCop: 5_000, at: daysAgo(5) });
    // 1 visit of 2, 95.000 of 100.000: 50 % (visits) is not close
    const close = await makeMember(t, { name: "Muy Cerca" });
    await setTier(close.row.id, "plata");
    for (let day = 3; day >= 2; day -= 1) await makePurchase(t, close.row.id, { amountCop: 90_000, at: daysAgo(day) });
    // Oro asks 3 visits and 200.000: 2 of 3 (67 %) is not close; make it 3 visits and 180.000 (90 %)
    await makePurchase(t, close.row.id, { amountCop: 1_000, at: daysAgo(1) });
    const risky = await makeMember(t, { name: "En Riesgo" });
    await setTier(risky.row.id, "oro", businessDate(new Date(t.clock.now().getTime() + 5 * DAY)));
    const tester = await makeMember(t, { isTest: true });
    await setTier(tester.row.id, "negra");

    const res = await admin.get<AdminTierOverviewResponse>("/admin/tiers/overview");
    expect(res.status).toBe(200);
    const live = await t.db.selectFrom("members").select("id").where("is_test", "=", false).where("status", "<>", "deleted").execute();
    expect(res.body.members).toBe(live.length);
    expect(Object.values(res.body.byTier).reduce((a, b) => a + b, 0)).toBe(live.length);
    expect(res.body.near.find((row) => row.id === close.row.id)).toMatchObject({ tier: "plata", target: "oro", closeness: 0.905 });
    expect(res.body.near.find((row) => row.id === near.row.id)).toBeUndefined();
    expect(res.body.atRisk.find((row) => row.id === risky.row.id)).toMatchObject({ tier: "oro", graceUntil: expect.any(String) });
    expect(res.text).not.toContain(near.cedula);
    expect((await audits(t, "admin.tiers_viewed")).length).toBeGreaterThan(0);
  });
});

describe("who may call the routes of the cards", () => {
  it("the member reads their own card; nobody else does", async () => {
    expect((await t.client().get("/me/tier")).status).toBe(401);
    const cashier = await till(t);
    expect((await cashier.client.get("/me/tier")).status).toBe(401);
  });

  it("only an admin reads or changes the rules and the lists", async () => {
    const member = await memberClient(t, (await makeMember(t)).row.id);
    const cashier = await till(t);
    const lead = await till(t, "store_lead");
    for (const [method, path] of [
      ["get", "/admin/tiers"],
      ["put", "/admin/tiers"],
      ["get", "/admin/tiers/overview"],
    ] as const) {
      const call = (client: TestClient) => (method === "get" ? client.get(path) : client.put(path, {}));
      expect((await call(t.client())).status, `anonymous ${path}`).toBe(401);
      expect((await call(member)).status, `member ${path}`).toBe(401);
      expect((await call(cashier.client)).status, `cashier ${path}`).toBe(403);
      expect((await call(lead.client)).status, `lead ${path}`).toBe(403);
    }
    expect((await admin.get("/admin/tiers/overview")).status).toBe(200);
  });
});
