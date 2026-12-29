import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { HomeDocument, MemberExport, MemberSessionResponse } from "@/src/contract/api";

import { createTestApp, type TestApp } from "../helpers/app";
import { makeInviteCode, makeMember, makePilotStore, makePolicy, makePurchase, memberClient, setFlag } from "../helpers/factories";
import { fakeOtp, freshProof, signupWithProof } from "../helpers/otp";

/** `PUT /me/profile-details`: gender and birth year, optional, never at sign-up, under the `demographics` consent. */

let t: TestApp;

const otp = fakeOtp();

beforeAll(async () => {
  t = await createTestApp({ otp });
  await makePolicy(t, "test-1");
  await makePilotStore(t);
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  await setFlag(t, "profile_details", true);
});

const THIS_YEAR = Number(new Date().toLocaleString("en-CA", { timeZone: "America/Bogota", year: "numeric" }));

async function demographicsRows(memberId: string) {
  return t.db.selectFrom("consents").selectAll().where("member_id", "=", memberId).where("purpose", "=", "demographics").orderBy("id").execute();
}

async function auditRows(memberId: string, action: string) {
  return t.db.selectFrom("audit_log").selectAll().where("target_id", "=", memberId).where("action", "=", action).orderBy("id").execute();
}

async function signedIn(options: { cedula?: string } = {}) {
  const member = await makeMember(t, options);
  return { member, browser: await memberClient(t, member.row.id) };
}

function put(browser: Awaited<ReturnType<typeof memberClient>>, body: Record<string, unknown>) {
  return browser.put<MemberSessionResponse>("/me/profile-details", body);
}

describe("save", () => {
  it("stores what was sent, marks the question asked, and appends the consent once per policy", async () => {
    const { member, browser } = await signedIn();
    const res = await put(browser, { action: "save", gender: "woman", birthYear: 1990, consent: true });
    expect(res.status).toBe(200);
    expect(res.body.member.profileDetails).toEqual({
      gender: "woman",
      birthYear: 1990,
      askedAt: expect.any(String),
      consent: { granted: true, at: expect.any(String), policyVersion: "test-1" },
    });
    // the sign-up purposes stay as they were: `demographics` lives only in profileDetails
    expect(Object.keys(res.body.member.consents)).not.toContain("demographics");
    expect(res.body.member.nudges).not.toContain("profile_details");

    const rows = await demographicsRows(member.row.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ granted: true, policy_version: "test-1", source: "settings" });

    // a change under the same policy is another save, and no new consent row
    const changed = await put(browser, { action: "save", birthYear: 1991, consent: true });
    expect(changed.body.member.profileDetails).toMatchObject({ gender: "woman", birthYear: 1991 });
    expect(await demographicsRows(member.row.id)).toHaveLength(1);

    const updates = await auditRows(member.row.id, "member.profile_updated");
    expect(updates.map((row) => row.details)).toEqual([
      { changed: ["gender", "birthYear"], action: "save" },
      { changed: ["birthYear"], action: "save" },
    ]);
    const consentAudits = await auditRows(member.row.id, "member.consent_changed");
    expect(consentAudits.map((row) => row.details)).toEqual([{ purpose: "demographics", granted: true, policyVersion: "test-1" }]);
    // which fields, never the values
    const text = JSON.stringify([...updates, ...consentAudits]);
    expect(text).not.toContain("woman");
    expect(text).not.toContain("1991");
  });

  it("Home and GET /me say the consent stands", async () => {
    const { browser } = await signedIn();
    await put(browser, { action: "save", gender: "other", consent: true });
    const home = (await browser.get<HomeDocument>("/me/home")).body;
    expect(home.member.profileDetails).toMatchObject({ gender: "other", birthYear: null, consent: { granted: true, policyVersion: "test-1" } });
    const me = (await browser.get<MemberSessionResponse>("/me")).body;
    expect(me.member.profileDetails).toEqual(home.member.profileDetails);
  });

  it("without `consent: true`: 422 consent_required, and nothing is stored", async () => {
    const { member, browser } = await signedIn();
    for (const body of [{ action: "save", gender: "man" }, { action: "save", gender: "man", consent: false }]) {
      const res = await put(browser, body);
      expect(res.status).toBe(422);
      expect(res.error?.code).toBe("consent_required");
    }
    const row = await t.db.selectFrom("members").selectAll().where("id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ gender: null, birth_year: null, demographics_asked_at: null });
    expect(await demographicsRows(member.row.id)).toHaveLength(0);
  });

  it(`a birth year from ${THIS_YEAR - 100} to ${THIS_YEAR - 18}; anything else is 400`, async () => {
    const { browser } = await signedIn();
    for (const birthYear of [THIS_YEAR - 17, THIS_YEAR - 101, 3000]) {
      const res = await put(browser, { action: "save", birthYear, consent: true });
      expect(res.status, String(birthYear)).toBe(400);
      expect(res.error, String(birthYear)).toMatchObject({ code: "validation_failed", fields: { birthYear: "out_of_range" } });
    }
    for (const birthYear of [THIS_YEAR - 18, THIS_YEAR - 100]) {
      expect((await put(browser, { action: "save", birthYear, consent: true })).status, String(birthYear)).toBe(200);
    }
    expect((await put(browser, { action: "save", birthYear: 1990.5, consent: true })).status).toBe(400);
    const gender = await put(browser, { action: "save", gender: "femenino", consent: true });
    expect(gender.error).toMatchObject({ code: "validation_failed", fields: { gender: "invalid" } });
    expect((await put(browser, { action: "olvidar" })).error).toMatchObject({ code: "validation_failed", fields: { action: "invalid" } });
  });

  it("both answers \"Prefiero no decirlo\" (null): stored as nothing, like an erase", async () => {
    const { member, browser } = await signedIn();
    await put(browser, { action: "save", gender: "man", consent: true });
    const res = await put(browser, { action: "save", gender: null, birthYear: null, consent: true });
    expect(res.body.member.profileDetails).toMatchObject({ gender: null, birthYear: null, consent: { granted: false } });
    expect((await demographicsRows(member.row.id)).map((row) => row.granted)).toEqual([true, false]);
  });

  it("with the flag off: save is 403 feature_off; decline and erase still work", async () => {
    const { member, browser } = await signedIn();
    await put(browser, { action: "save", gender: "woman", consent: true });
    await setFlag(t, "profile_details", false);
    const res = await put(browser, { action: "save", gender: "man", consent: true });
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("feature_off");
    expect((await put(browser, { action: "decline" })).status).toBe(200);
    const erased = await put(browser, { action: "erase" });
    expect(erased.status).toBe(200);
    expect(erased.body.member.profileDetails).toMatchObject({ gender: null, birthYear: null, consent: { granted: false } });
    expect((await demographicsRows(member.row.id)).map((row) => row.granted)).toEqual([true, false]);
  });
});

describe("decline and erase", () => {
  it("decline stores no answer and no consent; the app stops asking", async () => {
    const { member, browser } = await signedIn();
    t.clock.advance(25 * 3_600_000);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.nudges).toContain("profile_details");
    const res = await put(browser, { action: "decline" });
    expect(res.status).toBe(200);
    expect(res.body.member.profileDetails).toEqual({ gender: null, birthYear: null, askedAt: expect.any(String), consent: { granted: false, at: null, policyVersion: null } });
    expect(res.body.member.nudges).not.toContain("profile_details");
    expect(await demographicsRows(member.row.id)).toHaveLength(0);
    expect(await auditRows(member.row.id, "member.profile_updated")).toHaveLength(0);
  });

  it("erase nulls both and records the withdrawal; erasing what was never given writes no consent row", async () => {
    const { member, browser } = await signedIn();
    await put(browser, { action: "save", gender: "non_binary", birthYear: 1985, consent: true });
    const res = await put(browser, { action: "erase" });
    expect(res.status).toBe(200);
    expect(res.body.member.profileDetails).toMatchObject({ gender: null, birthYear: null, consent: { granted: false, policyVersion: "test-1" } });
    const row = await t.db.selectFrom("members").selectAll().where("id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ gender: null, birth_year: null });
    expect((await demographicsRows(member.row.id)).map((consent) => consent.granted)).toEqual([true, false]);
    expect((await auditRows(member.row.id, "member.consent_changed")).map((audit) => audit.details)).toEqual([
      { purpose: "demographics", granted: true, policyVersion: "test-1" },
      { purpose: "demographics", granted: false, policyVersion: "test-1" },
    ]);
    // again: nothing stands, nothing to withdraw
    await put(browser, { action: "erase" });
    expect(await demographicsRows(member.row.id)).toHaveLength(2);

    const fresh = await signedIn();
    expect((await put(fresh.browser, { action: "erase" })).status).toBe(200);
    expect(await demographicsRows(fresh.member.row.id)).toHaveLength(0);
  });
});

describe("where it shows and where it does not", () => {
  it("the export carries the two answers", async () => {
    const { browser } = await signedIn();
    await put(browser, { action: "save", gender: "woman", birthYear: 1979, consent: true });
    const exported = (await browser.get<MemberExport>("/me/export")).body;
    expect(exported.profileDetails).toEqual({ gender: "woman", birthYear: 1979 });
    expect(exported.consents.filter((consent) => consent.purpose === "demographics")).toHaveLength(1);
  });

  it("the nudge: not on a new account, after 24 hours or a first purchase, never once answered", async () => {
    const { member, browser } = await signedIn();
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.nudges).not.toContain("profile_details");
    await makePurchase(t, member.row.id);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.nudges).toContain("profile_details");
    await setFlag(t, "profile_details", false);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.nudges).not.toContain("profile_details");
  });

  it("never at sign-up: the form has no such field, and a new account has no answer and no consent for it", async () => {
    const invite = await makeInviteCode(t);
    const browser = t.client();
    const proof = await freshProof(t, otp, browser);
    const withGender = await browser.post("/auth/signup", { ...signupWithProof(proof, { inviteCode: invite }), gender: "woman" });
    expect(withGender.status).toBe(400);
    const res = await browser.post<MemberSessionResponse>("/auth/signup", signupWithProof(proof, { inviteCode: invite }));
    expect(res.status).toBe(201);
    expect(res.body.member.profileDetails).toEqual({ gender: null, birthYear: null, askedAt: null, consent: { granted: false, at: null, policyVersion: null } });
    expect(await demographicsRows(res.body.member.id)).toHaveLength(0);
  });

  it("needs a member session", async () => {
    expect((await t.client().put("/me/profile-details", { action: "decline" })).status).toBe(401);
  });

  it("a newer policy is a fresh answer: saving again appends a grant under it", async () => {
    const { member, browser } = await signedIn();
    await put(browser, { action: "save", gender: "man", consent: true });
    t.clock.advance(3_600_000);
    await makePolicy(t, "test-2");
    await put(browser, { action: "save", gender: "man", consent: true });
    expect((await demographicsRows(member.row.id)).map((row) => row.policy_version)).toEqual(["test-1", "test-2"]);
  });
});
