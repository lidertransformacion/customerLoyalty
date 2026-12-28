import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { ConsumeRedemptionResponse } from "@/src/contract/api";
import type { RewardId } from "@/src/data/rules";
import { REDEMPTION_HOLD_MINUTES } from "@/src/data/rules";

import { withMemberLock } from "../../src/db/tx";
import { releaseRedemption } from "../../src/domain/redemptions";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeHeldRedemption, makeMember, makePilotStore, setFlag } from "../helpers/factories";
import { audits, HOUR, ledgerRows, memberRow, MINUTE, refFor, till, type Till } from "./helpers";

/** `POST /counter/redemptions/consume`: the counter hands over the reward the member is holding. */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
});

afterEach(() => t.clock.reset());
afterAll(() => t.close());

function consume(who: Till, memberId: string, redemptionId: string) {
  return who.client.post<ConsumeRedemptionResponse>("/counter/redemptions/consume", { memberRef: refFor(t, who, memberId), redemptionId });
}

async function holder(options: { cerezas?: number; rewardId?: RewardId } = {}) {
  const member = await makeMember(t, { verificationLevel: 1, cerezas: options.cerezas ?? 300 });
  const held = await makeHeldRedemption(t, member.row.id, { rewardId: options.rewardId ?? "invite" });
  return { member, held };
}

describe("handing over a reward", () => {
  it("marks it consumed, by whom and where; the cerezas left when it was held, so the ledger does not move", async () => {
    const cashier = await till(t);
    const { member, held } = await holder();
    const rowsBefore = await ledgerRows(t, member.row.id);

    const res = await consume(cashier, member.row.id, held.id);
    expect(res.status).toBe(200);
    expect(res.body.redemption).toMatchObject({ id: held.id, rewardId: "invite", cost: 150, status: "consumed", consumedStoreId: "calle-93" });
    expect(res.body.redemption.consumedAt).not.toBeNull();
    expect(res.body.member).toMatchObject({ cerezas: 150, activeRedemption: null });

    expect(await ledgerRows(t, member.row.id)).toBe(rowsBefore);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(150);
    const row = await t.db.selectFrom("redemptions").selectAll().where("id", "=", held.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "consumed", consumed_by: cashier.id, consumed_store_id: "calle-93" });

    const rows = await audits(t, "redemption.consumed", { targetId: held.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_id: cashier.id, actor_role: "cashier", store_id: "calle-93" });
    expect(rows[0]?.details).toMatchObject({ memberId: member.row.id, rewardId: "invite", cost: 150 });
  });

  it("a lead and an admin may hand over too", async () => {
    for (const role of ["store_lead", "admin"] as const) {
      const who = await till(t, role);
      const { member, held } = await holder();
      expect((await consume(who, member.row.id, held.id)).status, role).toBe(200);
    }
  });

  it("the same cashier sending it again gets the first answer again; nothing is consumed or audited twice", async () => {
    const cashier = await till(t);
    const { member, held } = await holder();
    const first = await consume(cashier, member.row.id, held.id);
    const retry = await consume(cashier, member.row.id, held.id);
    expect(retry.status).toBe(200);
    expect(retry.body.redemption).toEqual(first.body.redemption);
    expect(await audits(t, "redemption.consumed", { targetId: held.id })).toHaveLength(1);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(150);
  });

  it("409 redemption_not_active for another till once it was handed over", async () => {
    const cashier = await till(t);
    const colleague = await till(t);
    const { member, held } = await holder();
    expect((await consume(cashier, member.row.id, held.id)).status).toBe(200);
    const res = await consume(colleague, member.row.id, held.id);
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("redemption_not_active");
  });

  it("two tills at once: the reward is handed over exactly once", async () => {
    const one = await till(t);
    const two = await till(t);
    const { member, held } = await holder();
    const results = await Promise.all([consume(one, member.row.id, held.id), consume(two, member.row.id, held.id)]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(results.find((res) => res.status === 409)?.error?.code).toBe("redemption_not_active");
    expect(await audits(t, "redemption.consumed", { targetId: held.id })).toHaveLength(1);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(150);
  });
});

describe("what is not handed over", () => {
  it("409 redemption_not_active after the ten minutes, and the cerezas go back", async () => {
    const cashier = await till(t);
    const { member, held } = await holder();
    t.clock.advance((REDEMPTION_HOLD_MINUTES + 1) * MINUTE);
    const res = await consume(cashier, member.row.id, held.id);
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("redemption_not_active");
    // the next look at the member settles the hold
    const resolved = await cashier.client.post<{ member: { cerezas: number; activeRedemption: unknown } }>("/counter/members/resolve", { cedula: member.cedula });
    expect(resolved.body.member).toMatchObject({ cerezas: 300, activeRedemption: null });
  });

  it("409 redemption_not_active for one the member cancelled", async () => {
    const cashier = await till(t);
    const { member, held } = await holder();
    await withMemberLock(t.db, member.row.id, (trx) => releaseRedemption(trx, member.row.id, held.id, t.clock.now()));
    const res = await consume(cashier, member.row.id, held.id);
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("redemption_not_active");
    expect((await memberRow(t, member.row.id)).cerezas).toBe(300);
  });

  it("404 for a redemption that is somebody else's, exactly like one that does not exist", async () => {
    const cashier = await till(t);
    const { held } = await holder();
    const stranger = await makeMember(t, { verificationLevel: 1 });
    const theirs = await consume(cashier, stranger.row.id, held.id);
    const none = await consume(cashier, stranger.row.id, crypto.randomUUID());
    expect(theirs.status).toBe(404);
    expect({ ...theirs.error, requestId: null }).toEqual({ ...none.error, requestId: null });
    const row = await t.db.selectFrom("redemptions").select("status").where("id", "=", held.id).executeTakeFirstOrThrow();
    expect(row.status).toBe("held");
  });

  it("403 verification_required when the member is below the level the reward asks for", async () => {
    const cashier = await till(t);
    const { member, held } = await holder({ rewardId: "bagPaz", cerezas: 2000 });
    // the account went back to level 0 after the hold (an admin undoing a wrong "cédula vista"); the bag asks for level 1 (0016)
    await t.db.updateTable("members").set({ verification_level: 0, id_seen_at: null }).where("id", "=", member.row.id).execute();
    const res = await consume(cashier, member.row.id, held.id);
    expect(res.status).toBe(403);
    expect(res.error).toMatchObject({ code: "verification_required", details: { requiredLevel: 1, currentLevel: 0 } });
    expect((await t.db.selectFrom("redemptions").select("status").where("id", "=", held.id).executeTakeFirstOrThrow()).status).toBe("held");
  });

  it("403 redemptions_frozen inside the 24 hours after a counter password reset", async () => {
    const cashier = await till(t);
    const { member, held } = await holder();
    const until = new Date(t.clock.now().getTime() + 20 * HOUR);
    await t.db.updateTable("members").set({ redemptions_frozen_until: until }).where("id", "=", member.row.id).execute();
    const res = await consume(cashier, member.row.id, held.id);
    expect(res.status).toBe(403);
    expect(res.error).toMatchObject({ code: "redemptions_frozen", details: { until: until.toISOString() } });
  });

  it("403 account_suspended for a suspended member", async () => {
    const cashier = await till(t);
    const { member, held } = await holder();
    await t.db.updateTable("members").set({ status: "suspended" }).where("id", "=", member.row.id).execute();
    const res = await consume(cashier, member.row.id, held.id);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("account_suspended");
  });

  it("400 member_ref_invalid with a colleague's reference, 400 for an id that is not one, 401 without a session", async () => {
    const cashier = await till(t);
    const colleague = await till(t);
    const { member, held } = await holder();
    const stolen = await cashier.client.post("/counter/redemptions/consume", { memberRef: refFor(t, colleague, member.row.id), redemptionId: held.id });
    expect(stolen.status).toBe(400);
    expect(stolen.error?.code).toBe("member_ref_invalid");
    const malformed = await cashier.client.post("/counter/redemptions/consume", { memberRef: refFor(t, cashier, member.row.id), redemptionId: "42" });
    expect(malformed.error).toMatchObject({ code: "validation_failed", fields: { redemptionId: "invalid" } });
    expect((await t.client().post("/counter/redemptions/consume", {})).status).toBe(401);
  });

  it("403 feature_off while redeem is switched off", async () => {
    const cashier = await till(t);
    const { member, held } = await holder();
    await setFlag(t, "redeem", false);
    try {
      const res = await consume(cashier, member.row.id, held.id);
      expect(res.status).toBe(403);
      expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "redeem" } });
    } finally {
      await setFlag(t, "redeem", true);
    }
  });
});
