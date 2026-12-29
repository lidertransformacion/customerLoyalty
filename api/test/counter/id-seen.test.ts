import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { CounterMemberResponse, ResolveMemberResponse } from "@/src/contract/api";
import { MEMBER_REF_MINUTES } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { makeHeldRedemption, makeMember, makePilotStore, randomCedula } from "../helpers/factories";
import { auditText, audits, memberRow, MINUTE, refFor, till, type Till } from "./helpers";

/** `POST /counter/members/id-seen`: the lead, with the document in hand, raises the account to level 1. */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
});

afterEach(() => t.clock.reset());
afterAll(() => t.close());

function seen(who: Till, memberId: string, cedula: string, memberRef = refFor(t, who, memberId)) {
  return who.client.post<CounterMemberResponse>("/counter/members/id-seen", { memberRef, cedula });
}

describe("cédula vista", () => {
  it("a lead types the number from the document: level 1, who saw it and where, and the member can redeem", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t, { cerezas: 200 });
    expect(member.row.verification_level).toBe(0);

    const res = await seen(lead, member.row.id, member.cedula);
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({ verificationLevel: 1, canRedeem: true, cedulaLast4: member.cedula.slice(-4) });

    const row = await memberRow(t, member.row.id);
    expect(row).toMatchObject({ verification_level: 1, id_seen_by: lead.id, id_seen_store_id: "calle-93" });
    expect(row.id_seen_at).not.toBeNull();

    const rows = await audits(t, "member.id_seen", { targetId: member.row.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_id: lead.id, actor_role: "store_lead", store_id: "calle-93" });
    expect(rows[0]?.details).toMatchObject({ previousLevel: 0, level: 1 });
    expect(await auditText(t)).not.toContain(member.cedula);
    expect(t.logText()).not.toContain(member.cedula);

    // the first redemption is open now: the member holds a reward and the counter hands it over
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    const cashier = await till(t);
    const handed = await cashier.client.post("/counter/redemptions/consume", { memberRef: refFor(t, cashier, member.row.id), redemptionId: held.id });
    expect(handed.status).toBe(200);
  });

  it("works from the reference the resolve gave, and an admin may do it too", async () => {
    const admin = await till(t, "admin");
    const member = await makeMember(t);
    const resolved = await admin.client.post<ResolveMemberResponse>("/counter/members/resolve", { cedula: member.cedula });
    const res = await seen(admin, member.row.id, member.cedula, resolved.body.memberRef);
    expect(res.status).toBe(200);
    expect(res.body.member.verificationLevel).toBe(1);
  });

  it("a cashier may not: 403, and the level does not move", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const res = await seen(cashier, member.row.id, member.cedula);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("forbidden");
    expect((await memberRow(t, member.row.id)).verification_level).toBe(0);
    expect((await t.client().post("/counter/members/id-seen", {})).status).toBe(401);
  });

  it("422 cedula_mismatch when the number is not the account's; nothing changes and the try is on record", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const res = await seen(lead, member.row.id, randomCedula());
    expect(res.status).toBe(422);
    expect(res.error?.code).toBe("cedula_mismatch");
    expect(Object.keys(res.error ?? {}).sort()).toEqual(["code", "message", "requestId"]);
    expect((await memberRow(t, member.row.id)).verification_level).toBe(0);
    expect(await audits(t, "member.id_seen", { targetId: member.row.id })).toHaveLength(0);
    const tries = await audits(t, "counter.member_resolved", { targetId: member.row.id });
    expect(tries).toHaveLength(1);
    expect(tries[0]?.details).toMatchObject({ found: false, purpose: "id_seen" });
  });

  it("29-Dec: an account born at the phone door has no cedula; the first document the lead holds becomes it, unless another account has it", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    await t.db.updateTable("members").set({ cedula_hmac: null, cedula_last4: null, password_hash: null }).where("id", "=", member.row.id).execute();
    const cedula = randomCedula();
    // not found by the number yet
    expect((await lead.client.post("/counter/members/resolve", { cedula })).status).toBe(404);

    // another account's number is refused, and nothing is attached
    const other = await makeMember(t);
    const taken = await seen(lead, member.row.id, other.cedula);
    expect(taken.status).toBe(409);
    expect(taken.error?.code).toBe("cedula_taken");
    expect(await memberRow(t, member.row.id)).toMatchObject({ cedula_hmac: null, cedula_last4: null, verification_level: 0 });

    const res = await seen(lead, member.row.id, cedula);
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({ verificationLevel: 1, cedulaLast4: cedula.slice(-4) });
    const row = await memberRow(t, member.row.id);
    expect(row).toMatchObject({ verification_level: 1, cedula_last4: cedula.slice(-4), id_seen_by: lead.id });
    expect(row.cedula_hmac).not.toBeNull();
    const rows = await audits(t, "member.id_seen", { targetId: member.row.id });
    expect(rows[0]?.details).toMatchObject({ previousLevel: 0, level: 1, documentAttached: true });
    expect(await auditText(t)).not.toContain(cedula);
    expect(t.logText()).not.toContain(cedula);

    // from now on the number finds the account, and any other number is a mismatch
    const found = await lead.client.post<ResolveMemberResponse>("/counter/members/resolve", { cedula });
    expect(found.status).toBe(200);
    expect(found.body.member.cedulaLast4).toBe(cedula.slice(-4));
    const wrong = await seen(lead, member.row.id, randomCedula());
    expect(wrong.status).toBe(422);
    expect(wrong.error?.code).toBe("cedula_mismatch");
  });

  it("400 for what cannot be a cedula", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const res = await seen(lead, member.row.id, "22222222");
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed", fields: { cedula: "invalid" } });
  });

  it("seen once is seen: a second tick answers 200, writes nothing and keeps who saw it first", async () => {
    const first = await till(t, "store_lead");
    const second = await till(t, "store_lead");
    const member = await makeMember(t);
    expect((await seen(first, member.row.id, member.cedula)).status).toBe(200);
    const before = await memberRow(t, member.row.id);
    const res = await seen(second, member.row.id, member.cedula);
    expect(res.status).toBe(200);
    expect(res.body.member.verificationLevel).toBe(1);
    const after = await memberRow(t, member.row.id);
    expect(after.id_seen_by).toBe(first.id);
    expect(after.id_seen_at).toEqual(before.id_seen_at);
    expect(await audits(t, "member.id_seen", { targetId: member.row.id })).toHaveLength(1);
  });

  it("two leads at once: one row in the audit log", async () => {
    const first = await till(t, "store_lead");
    const second = await till(t, "store_lead");
    const member = await makeMember(t);
    const results = await Promise.all([seen(first, member.row.id, member.cedula), seen(second, member.row.id, member.cedula)]);
    expect(results.map((res) => res.status)).toEqual([200, 200]);
    expect(await audits(t, "member.id_seen", { targetId: member.row.id })).toHaveLength(1);
  });

  it("403 account_suspended for a suspended account", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t, { status: "suspended" });
    const res = await seen(lead, member.row.id, member.cedula);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("account_suspended");
    expect((await memberRow(t, member.row.id)).verification_level).toBe(0);
  });

  it("needs a reference of this lead at this store that has not run out", async () => {
    const lead = await till(t, "store_lead");
    const other = await till(t, "store_lead");
    const member = await makeMember(t);
    const foreign = await seen(lead, member.row.id, member.cedula, refFor(t, other, member.row.id));
    expect(foreign.status).toBe(400);
    expect(foreign.error?.code).toBe("member_ref_invalid");

    const memberRef = refFor(t, lead, member.row.id);
    t.clock.advance((MEMBER_REF_MINUTES + 1) * MINUTE);
    const late = await seen(lead, member.row.id, member.cedula, memberRef);
    expect(late.status).toBe(410);
    expect(late.error?.code).toBe("member_ref_expired");
    expect((await memberRow(t, member.row.id)).verification_level).toBe(0);
  });
});
