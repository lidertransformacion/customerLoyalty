import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RULE_VERSION, STAMP_BONUS, WELCOME_BONUS, placeStampKey, welcomeStampKey } from "@/src/data/rules";

import { lockMember, withMemberLock, withSavepoint, withTransaction } from "../src/db/tx";
import { currentBalance, postLedger, postStampBonus } from "../src/domain/ledger";
import { grantStamp, liveStamps } from "../src/domain/stamps";
import { buildMemberView, counterName, maskContact, memberCanRedeem, rewardViews } from "../src/domain/views";
import { ApiError, isUniqueViolation } from "../src/lib/errors";
import { createTestApp, type TestApp } from "./helpers/app";
import { rawClient } from "./helpers/db";
import { makeMember, makePolicy, makeStaff } from "./helpers/factories";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

const system = { type: "system" } as const;

async function balanceOf(memberId: string): Promise<number> {
  return (await t.db.selectFrom("members").select("cerezas").where("id", "=", memberId).executeTakeFirstOrThrow()).cerezas;
}

describe("postLedger", () => {
  it("chains several movements in one transaction and leaves the cached balance equal to the last row", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    await withMemberLock(t.db, member.row.id, async (trx) => {
      await postLedger(trx, member.row.id, { kind: "welcome", delta: WELCOME_BONUS, sourceType: "signup", sourceId: member.row.id, actor: system });
      await postLedger(trx, member.row.id, { kind: "purchase", delta: 50, sourceType: "purchase", sourceId: "p-1", actor: system, labelArgs: { amountCop: 50_000 } });
      await postLedger(trx, member.row.id, { kind: "stamp_bonus", delta: STAMP_BONUS, sourceType: "stamp", sourceId: "s-1", actor: system });
    });
    // the Saturday checkpoint: sign up, buy COP 50.000, see 170
    expect(await balanceOf(member.row.id)).toBe(170);
    const rows = await t.db.selectFrom("cereza_ledger").select(["kind", "delta", "balance_after", "label_args", "rule_version"]).where("member_id", "=", member.row.id).orderBy("id").execute();
    expect(rows.map((row) => [row.kind, row.delta, row.balance_after])).toEqual([
      ["welcome", 100, 100],
      ["purchase", 50, 150],
      ["stamp_bonus", 20, 170],
    ]);
    expect(rows[1]?.label_args).toEqual({ amountCop: 50_000 });
    expect(rows.every((row) => row.rule_version === RULE_VERSION)).toBe(true);
  });

  it("refuses to spend more than there is, saying how many are missing, and writes nothing", async () => {
    const member = await makeMember(t, { cerezas: 120 });
    const attempt = withMemberLock(t.db, member.row.id, (trx) =>
      postLedger(trx, member.row.id, { kind: "redemption", delta: -150, sourceType: "redemption", sourceId: "r-1", actor: { type: "member", id: member.row.id } }),
    );
    await expect(attempt).rejects.toMatchObject({ code: "insufficient_cerezas", status: 409, details: { missing: 30 } });
    expect(await balanceOf(member.row.id)).toBe(120);
  });

  it("the same source cannot post twice", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const post = () =>
      withMemberLock(t.db, member.row.id, (trx) =>
        postLedger(trx, member.row.id, { kind: "purchase", delta: 30, sourceType: "purchase", sourceId: "same-purchase", actor: system }),
      );
    await post();
    await expect(post()).rejects.toSatisfy((error) => isUniqueViolation(error));
    expect(await balanceOf(member.row.id)).toBe(30);
  });

  it("a failure anywhere in the transaction undoes every movement of it", async () => {
    const member = await makeMember(t, { cerezas: 200 });
    await expect(
      withMemberLock(t.db, member.row.id, async (trx) => {
        await postLedger(trx, member.row.id, { kind: "redemption", delta: -150, sourceType: "redemption", sourceId: "r-2", actor: system });
        throw new Error("something after the hold failed");
      }),
    ).rejects.toThrow("something after the hold failed");
    expect(await balanceOf(member.row.id)).toBe(200);
    const rows = await t.db.selectFrom("cereza_ledger").select("id").where("member_id", "=", member.row.id).execute();
    expect(rows).toHaveLength(1);
  });

  it("refuses a zero or fractional movement before it reaches the database", async () => {
    const member = await makeMember(t);
    for (const delta of [0, 1.5, Number.NaN]) {
      await expect(
        withMemberLock(t.db, member.row.id, (trx) => postLedger(trx, member.row.id, { kind: "adjustment", delta, sourceType: "adjustment", sourceId: `bad-${delta}`, actor: system, note: "x" })),
      ).rejects.toThrow(/non-zero integer/);
    }
  });

  it("records who moved the cerezas and why, for an adjustment", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const admin = await makeStaff(t, { role: "admin" });
    await withMemberLock(t.db, member.row.id, (trx) =>
      postLedger(trx, member.row.id, { kind: "adjustment", delta: 40, sourceType: "adjustment", sourceId: crypto.randomUUID(), actor: { type: "staff", id: admin.row.id }, note: "Compra del sábado que no quedó registrada" }),
    );
    const row = await t.db.selectFrom("cereza_ledger").selectAll().where("member_id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ kind: "adjustment", actor_type: "staff", actor_id: admin.row.id, note: "Compra del sábado que no quedó registrada", balance_after: 40 });
  });
});

describe("the member lock", () => {
  it("twenty simultaneous movements for one member take turns: none is lost", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    await Promise.all(
      Array.from({ length: 20 }, (_unused, index) =>
        withMemberLock(t.db, member.row.id, (trx) =>
          postLedger(trx, member.row.id, { kind: "purchase", delta: 10, sourceType: "purchase", sourceId: `parallel-${index}`, actor: system }),
        ),
      ),
    );
    expect(await balanceOf(member.row.id)).toBe(200);
    const rows = await t.db.selectFrom("cereza_ledger").select(["balance_after"]).where("member_id", "=", member.row.id).orderBy("id").execute();
    expect(rows.map((row) => row.balance_after)).toEqual(Array.from({ length: 20 }, (_unused, index) => (index + 1) * 10));
  });

  it("two simultaneous redemptions cannot both spend the same balance", async () => {
    const member = await makeMember(t, { cerezas: 200 });
    const spend = (id: string) =>
      withMemberLock(t.db, member.row.id, (trx) =>
        postLedger(trx, member.row.id, { kind: "redemption", delta: -150, sourceType: "redemption", sourceId: id, actor: system }),
      ).then(() => "spent", (error: unknown) => (error as ApiError).code);
    const results = await Promise.all([spend("race-a"), spend("race-b")]);
    expect(results.sort()).toEqual(["insufficient_cerezas", "spent"]);
    expect(await balanceOf(member.row.id)).toBe(50);
  });

  it("gives the member row as it is under the lock, and 404 for nobody", async () => {
    const member = await makeMember(t, { cerezas: 75 });
    const seen = await withMemberLock(t.db, member.row.id, async (trx, row) => ({ row, balance: await currentBalance(trx, member.row.id) }));
    expect(seen.row.id).toBe(member.row.id);
    expect(seen.balance).toBe(75);
    await expect(withMemberLock(t.db, crypto.randomUUID(), async () => "never")).rejects.toMatchObject({ code: "member_not_found" });
  });

  it("gives up after three seconds when another transaction holds the member, instead of hanging", async () => {
    const member = await makeMember(t);
    const holder = rawClient(t.database);
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM members WHERE id = $1 FOR UPDATE", [member.row.id]);
      const started = Date.now();
      const blocked = withMemberLock(t.db, member.row.id, async () => "never");
      await expect(blocked).rejects.toMatchObject({ code: "55P03" });
      const waited = Date.now() - started;
      expect(waited).toBeGreaterThanOrEqual(2500);
      expect(waited).toBeLessThan(4500);
    } finally {
      await holder.query("ROLLBACK");
      await holder.end();
    }
  });

  it("a savepoint lets an expected constraint failure be answered without losing the transaction", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    await withMemberLock(t.db, member.row.id, async (trx) => {
      await postLedger(trx, member.row.id, { kind: "purchase", delta: 10, sourceType: "purchase", sourceId: "sp-1", actor: system });
      await expect(
        withSavepoint(trx, () => postLedger(trx, member.row.id, { kind: "purchase", delta: 10, sourceType: "purchase", sourceId: "sp-1", actor: system })),
      ).rejects.toSatisfy((error) => isUniqueViolation(error));
      // the transaction is still usable
      await postLedger(trx, member.row.id, { kind: "purchase", delta: 5, sourceType: "purchase", sourceId: "sp-2", actor: system });
    });
    expect(await balanceOf(member.row.id)).toBe(15);
  });

  it("locks two members in one transaction when asked in order", async () => {
    const [first, second] = [await makeMember(t), await makeMember(t)].sort((a, b) => a.row.id.localeCompare(b.row.id));
    const ids = await withTransaction(t.db, async (trx) => [(await lockMember(trx, first!.row.id)).id, (await lockMember(trx, second!.row.id)).id]);
    expect(ids).toEqual([first!.row.id, second!.row.id]);
  });
});

describe("stamps", () => {
  const now = new Date("2026-11-30T15:00:00Z");

  it("a first visit to a house leaves a stamp and its 20 cerezas; the second visit does not", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const visit = (at: Date) =>
      withMemberLock(t.db, member.row.id, async (trx) => {
        const stamp = await grantStamp(trx, { memberId: member.row.id, family: "place", key: placeStampKey("calle-93"), storeId: "calle-93", now: at });
        if (stamp) await postStampBonus(trx, stamp, system, at);
        return stamp;
      });
    const first = await visit(now);
    expect(first).toMatchObject({ family: "place", stamp_key: "place:calle-93", store_id: "calle-93" });
    expect(first?.fresh_until.toISOString()).toBe("2027-11-30T15:00:00.000Z");
    expect(await visit(new Date("2026-12-05T15:00:00Z"))).toBeNull();
    expect(await balanceOf(member.row.id)).toBe(STAMP_BONUS);
    // twelve months later the same house is a first time again
    expect(await visit(new Date("2027-11-30T15:00:00Z"))).not.toBeNull();
    expect(await balanceOf(member.row.id)).toBe(2 * STAMP_BONUS);
    expect(await liveStamps(t.db, member.row.id)).toHaveLength(2);
  });

  it("welcome stamps come without cerezas", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    await withMemberLock(t.db, member.row.id, async (trx) => {
      for (const index of [0, 1]) await grantStamp(trx, { memberId: member.row.id, family: "welcome", key: welcomeStampKey(index), now });
    });
    expect((await liveStamps(t.db, member.row.id)).map((stamp) => stamp.stamp_key).sort()).toEqual(["welcome:1", "welcome:2"]);
    expect(await balanceOf(member.row.id)).toBe(0);
  });

  it("two requests granting the same stamp at once produce one stamp", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const grant = () =>
      withMemberLock(t.db, member.row.id, (trx) => grantStamp(trx, { memberId: member.row.id, family: "place", key: placeStampKey("zona-g"), storeId: "zona-g", now }));
    const results = await Promise.all([grant(), grant(), grant()]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await liveStamps(t.db, member.row.id)).toHaveLength(1);
  });

  it("a revoked stamp no longer counts and can be earned again", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const grant = () => withMemberLock(t.db, member.row.id, (trx) => grantStamp(trx, { memberId: member.row.id, family: "place", key: placeStampKey("calle-85"), now }));
    const first = await grant();
    await t.db.updateTable("stamps").set({ revoked_at: now, revoked_reason: "purchase_reversed" }).where("id", "=", first!.id).execute();
    expect(await liveStamps(t.db, member.row.id)).toHaveLength(0);
    expect(await grant()).not.toBeNull();
  });
});

describe("the member view", () => {
  it("shows what the member's own app needs, and never the cedula or the password", async () => {
    await makePolicy(t, "v1");
    const member = await makeMember(t, { name: "Laura Gómez", cedula: "1032456789", cerezas: 100 });
    await t.db.insertInto("consents").values([
      { member_id: member.row.id, purpose: "adult", granted: true, policy_version: "v1", source: "signup" },
      { member_id: member.row.id, purpose: "data_treatment", granted: true, policy_version: "v1", source: "signup" },
      { member_id: member.row.id, purpose: "terms", granted: true, policy_version: "v1", source: "signup" },
    ]).execute();
    const flags = await t.ctx.flags.all();
    const view = await buildMemberView(t.db, member.row.id, { now: new Date(), flags });
    expect(view).toMatchObject({
      id: member.row.id,
      name: "Laura Gómez",
      cedulaMasked: "•••• 6789",
      verificationLevel: 0,
      cerezas: 100,
      level: { earned: "rumbo", held: "rumbo" },
      stampCount: 0,
      visits: 0,
      lastPurchaseAt: null,
      canRedeem: true,
      redemptionsFrozenUntil: null,
      contacts: [],
      nudges: ["add_contact", "show_cedula_at_counter"],
    });
    expect(view.consents.terms).toMatchObject({ granted: true, policyVersion: "v1" });
    expect(view.consents.personalisation).toEqual({ granted: false, at: null, policyVersion: null });
    expect(view.consents.marketing_whatsapp.granted).toBe(false);
    expect(view.lastLedgerId).toMatch(/^\d+$/);
    const text = JSON.stringify(view);
    expect(text).not.toContain("1032456789");
    // 0016: `hasPassword` says whether the account has one; the password itself, its hash and the cedula's hmac never appear
    expect(text).not.toMatch(/"password|_hash|hash"|hmac/i);
  });

  it("level 1 opens redemptions, a counter reset freezes them for a day, and contacts are masked", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 320 });
    await t.db.insertInto("member_contacts").values([
      { member_id: member.row.id, kind: "phone", value: "+573001234567" },
      { member_id: member.row.id, kind: "email", value: "laura@example.com" },
    ]).execute();
    const flags = await t.ctx.flags.all();
    const now = new Date();
    const view = await buildMemberView(t.db, member.row.id, { now, flags });
    expect(view.canRedeem).toBe(true);
    expect(view.nudges).toEqual([]);
    expect(view.contacts.map((contact) => [contact.kind, contact.masked, contact.verified])).toEqual([
      ["phone", "•••• 4567", false],
      ["email", "l•••@example.com", false],
    ]);
    expect(JSON.stringify(view)).not.toContain("3001234567");

    const row = await t.db.selectFrom("members").selectAll().where("id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(rewardViews(row, { now, flags, hasActiveRedemption: false, welcomeAvailable: false })).toEqual([
      { id: "cappuccino", cost: 300, requiredLevel: 0, available: true, blockedBy: null },
      { id: "invite", cost: 150, requiredLevel: 0, available: true, blockedBy: null },
      { id: "bagPaz", cost: 1000, requiredLevel: 1, available: false, blockedBy: "insufficient" },
    ]);
    // schema 12: the welcome leads the list while the member has not received it; free, level 0
    expect(rewardViews({ ...row, verification_level: 0, cerezas: 0 }, { now, flags, hasActiveRedemption: false, welcomeAvailable: true })[0]).toEqual({
      id: "welcome",
      cost: 0,
      requiredLevel: 0,
      available: true,
      blockedBy: null,
    });
    expect(rewardViews(row, { now, flags, hasActiveRedemption: true, welcomeAvailable: false })[0]?.blockedBy).toBe("hold_active");
    expect(rewardViews({ ...row, cerezas: 149 }, { now, flags, hasActiveRedemption: false, welcomeAvailable: false }).map((reward) => reward.blockedBy)).toEqual(["insufficient", "insufficient", "insufficient"]);
    // 0016: a phone-only account (level 0) takes the small rewards; the bag (above 300) waits for the cedula to be seen
    expect(rewardViews({ ...row, verification_level: 0 }, { now, flags, hasActiveRedemption: false, welcomeAvailable: false }).map((reward) => reward.blockedBy)).toEqual([null, null, "verification_required"]);
    expect(rewardViews(row, { now, flags: { ...flags, redeem: false }, hasActiveRedemption: false, welcomeAvailable: false })[1]?.blockedBy).toBe("feature_off");

    const frozenUntil = new Date(now.getTime() + 24 * 3_600_000);
    await t.db.updateTable("members").set({ redemptions_frozen_until: frozenUntil }).where("id", "=", member.row.id).execute();
    const frozen = await buildMemberView(t.db, member.row.id, { now, flags });
    expect(frozen.canRedeem).toBe(false);
    expect(frozen.redemptionsFrozenUntil).toBe(frozenUntil.toISOString());
    expect(memberCanRedeem({ ...row, redemptions_frozen_until: frozenUntil }, new Date(frozenUntil.getTime() + 1))).toBe(true);
    expect(rewardViews({ ...row, redemptions_frozen_until: frozenUntil }, { now, flags, hasActiveRedemption: false, welcomeAvailable: false })[1]?.blockedBy).toBe("redemptions_frozen");
  });

  it("the level comes from the stamps, and rests one step after 90 days without a purchase", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const earned = new Date("2026-06-01T15:00:00Z");
    await withMemberLock(t.db, member.row.id, async (trx) => {
      for (const index of [0, 1]) await grantStamp(trx, { memberId: member.row.id, family: "welcome", key: welcomeStampKey(index), now: earned });
      for (const store of ["zona-g", "calle-93", "calle-85"]) await grantStamp(trx, { memberId: member.row.id, family: "place", key: placeStampKey(store), now: earned });
      await grantStamp(trx, { memberId: member.row.id, family: "profile", key: "profile:PAZ", now: earned });
    });
    await t.db.updateTable("members").set({ last_purchase_at: earned, visits: 3 }).where("id", "=", member.row.id).execute();
    const flags = await t.ctx.flags.all();
    const soon = await buildMemberView(t.db, member.row.id, { now: new Date("2026-07-01T15:00:00Z"), flags });
    expect(soon.stampCount).toBe(6);
    expect(soon.level).toEqual({ earned: "travesia", held: "travesia" });
    const later = await buildMemberView(t.db, member.row.id, { now: new Date("2026-11-30T15:00:00Z"), flags });
    expect(later.level).toEqual({ earned: "travesia", held: "rumbo" });
  });

  it("greets at the counter by first name and an initial", () => {
    expect(counterName("Laura Gómez Restrepo")).toEqual({ firstName: "Laura", lastInitial: "G." });
    expect(counterName("  ana  ")).toEqual({ firstName: "ana", lastInitial: "" });
    expect(counterName(null)).toEqual({ firstName: "", lastInitial: "" });
    expect(maskContact("email", "x@y.co")).toBe("x•••@y.co");
  });

  it("nobody is behind an unknown or deleted id", async () => {
    const flags = await t.ctx.flags.all();
    await expect(buildMemberView(t.db, crypto.randomUUID(), { now: new Date(), flags })).rejects.toMatchObject({ code: "unauthenticated" });
    expect(sql).toBeDefined();
  });
});
