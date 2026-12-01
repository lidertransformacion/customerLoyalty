import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { CounterMemberResponse } from "@/src/contract/api";

import { createTestApp, type TestApp } from "../helpers/app";
import { makeMember, makePilotStore, randomCedula, setFlag, staffClient } from "../helpers/factories";
import { auditText, audits, memberRow, refFor, till, type Till } from "../counter/helpers";

/**
 * `POST /counter/members/identity-in-person`: level 2 without biometrics (Decreto 1377 de 2013,
 * art. 6). A lead or an admin holds the physical cédula, ticks two checks and types its number,
 * which must hash to the account's. Cashiers cannot; nobody without a session can.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
});

beforeEach(async () => {
  await setFlag(t, "identity_verification", true);
});

afterEach(() => t.clock.reset());
afterAll(() => t.close());

const CHECKS = { originalDocument: true, photoMatches: true };
const PATH = "/counter/members/identity-in-person";

function verify(who: Till, memberId: string, cedula: string, checks: Record<string, boolean> = CHECKS) {
  return who.client.post<CounterMemberResponse>(PATH, { memberRef: refFor(t, who, memberId), cedula, checks });
}

describe("identity in person", () => {
  it("a lead with the document in hand: level 2 (and cédula seen), audited with the method, the lead and the store; no number anywhere", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const res = await verify(lead, member.row.id, member.cedula);
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(res.body.member.verificationLevel).toBe(2);
    const row = await memberRow(t, member.row.id);
    expect(row).toMatchObject({ verification_level: 2, identity_verified_via: "in_person", id_seen_by: lead.id, id_seen_store_id: "calle-93" });
    expect(row.identity_verified_at).not.toBeNull();
    const lines = await audits(t, "member.identity_verified", { targetId: member.row.id });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ actor_id: lead.id, actor_role: "store_lead", store_id: "calle-93" });
    expect(lines[0]?.details).toMatchObject({ method: "in_person", previousLevel: 0, level: 2 });
    expect(await auditText(t)).not.toContain(member.cedula);
    expect(t.logText()).not.toContain(member.cedula);

    // again: answered as is, no second line, the first lead stays on record
    const other = await till(t, "admin");
    expect((await verify(other, member.row.id, member.cedula)).body.member.verificationLevel).toBe(2);
    expect(await audits(t, "member.identity_verified", { targetId: member.row.id })).toHaveLength(1);
  });

  it("keeps who saw the cédula first when the member was already at level 1", async () => {
    const first = await till(t, "store_lead");
    const member = await makeMember(t, { verificationLevel: 1 });
    const seenAt = (await memberRow(t, member.row.id)).id_seen_at;
    expect((await verify(first, member.row.id, member.cedula)).status).toBe(200);
    const row = await memberRow(t, member.row.id);
    expect(row.verification_level).toBe(2);
    expect(row.id_seen_at?.getTime()).toBe(seenAt?.getTime());
  });

  it("a number that is not the account's is 422 cedula_mismatch, changes nothing and counts as a miss", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    let wrong = randomCedula();
    while (wrong === member.cedula) wrong = randomCedula();
    const res = await verify(lead, member.row.id, wrong);
    expect(res.status).toBe(422);
    expect(res.error?.code).toBe("cedula_mismatch");
    expect((await memberRow(t, member.row.id)).verification_level).toBe(0);
    const misses = await audits(t, "counter.member_resolved", { actorId: lead.id });
    expect(misses.at(-1)?.details).toMatchObject({ found: false, purpose: "identity_in_person" });
    expect(await auditText(t)).not.toContain(wrong);
  });

  it("both checks must be ticked: 422 checks_incomplete", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const res = await verify(lead, member.row.id, member.cedula, { originalDocument: true, photoMatches: false });
    expect(res.status).toBe(422);
    expect(res.error?.code).toBe("checks_incomplete");
    expect((await memberRow(t, member.row.id)).verification_level).toBe(0);
  });

  it("a cashier is 403 forbidden; nobody without a session; a member session is nobody here", async () => {
    const cashier = await till(t, "cashier");
    const member = await makeMember(t);
    const refused = await verify(cashier, member.row.id, member.cedula);
    expect(refused.status).toBe(403);
    expect(refused.error?.code).toBe("forbidden");
    const anonymous = await t.client().post(PATH, { memberRef: "x", cedula: member.cedula, checks: CHECKS });
    expect(anonymous.status).toBe(401);
    expect((await memberRow(t, member.row.id)).verification_level).toBe(0);
  });

  it("a lead may not verify their own account", async () => {
    const cedula = randomCedula();
    const lead = await till(t, "store_lead", { cedula });
    const own = await makeMember(t, { cedula });
    const res = await verify(lead, own.row.id, cedula);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("self_redemption_blocked");
  });

  it("with the flag off it is 403 feature_off, like the provider's path", async () => {
    await setFlag(t, "identity_verification", false);
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const res = await verify(lead, member.row.id, member.cedula);
    expect(res.status).toBe(403);
    expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "identity_verification" } });
  });

  it("a lead acts only at a store they work at", async () => {
    const lead = await till(t, "store_lead");
    const member = await makeMember(t);
    const elsewhere = { ...lead, storeId: "zona-g", client: await staffClient(t, lead.id, "zona-g") };
    const res = await verify(elsewhere, member.row.id, member.cedula);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("store_scope");
  });
});
