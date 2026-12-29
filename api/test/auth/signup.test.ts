import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MemberSessionResponse } from "@/src/contract/api";
import { LOGIN_CODE_MINUTES, WELCOME_BONUS, WELCOME_STAMPS } from "@/src/data/rules";

import { phoneHmac } from "../../src/lib/phone";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeContact, makeInviteCode, makeMember, makePolicy, setFlag } from "../helpers/factories";
import { e164, fakeOtp, freshPhone, freshProof, signupWithProof, type FakeOtp } from "../helpers/otp";

/**
 * `POST /auth/signup` behind the door (29-Dec): the form carries the phone that just received a
 * code and the proof `POST /auth/code/login` handed back for it. No proof, no account.
 */

let t: TestApp;
let otp: FakeOtp;
let invite: string;

beforeAll(async () => {
  otp = fakeOtp();
  t = await createTestApp({ otp });
  await makePolicy(t, "test-1");
  invite = await makeInviteCode(t, { code: "AMIGOS-93", maxUses: 1000 });
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  otp.reset();
  await setFlag(t, "invite_required", true);
  await setFlag(t, "signup_open", true);
});

async function memberByPhone(phone: string) {
  const contact = await t.db.selectFrom("member_contacts").select("member_id").where("kind", "=", "phone").where("value", "=", e164(phone)).where("removed_at", "is", null).executeTakeFirst();
  if (!contact) return undefined;
  return t.db.selectFrom("members").selectAll().where("id", "=", contact.member_id).where("status", "<>", "deleted").executeTakeFirst();
}

async function inviteUses(code: string): Promise<number> {
  return (await t.db.selectFrom("invite_codes").select("uses").where("code", "=", code).executeTakeFirstOrThrow()).uses;
}

/** A proof for a fresh number, from a fresh browser (the one that will sign up). */
async function proofFor(phone = freshPhone()) {
  const browser = t.client();
  const proof = await freshProof(t, otp, browser, phone);
  return { ...proof, browser, national: phone };
}

describe("POST /auth/signup", () => {
  it("creates the account in one go: member, the phone as its verified door, consents, welcome, stamps, session", async () => {
    const { phoneProof, phone, national, browser } = await proofFor();
    const usesBefore = await inviteUses(invite);
    const res = await browser.post<MemberSessionResponse>("/auth/signup", signupWithProof({ phone, phoneProof }, { name: "  Laura   Gómez ", inviteCode: invite }));

    expect(res.status).toBe(201);
    const view = res.body.member;
    expect(view).toMatchObject({
      name: "Laura Gómez",
      cedulaMasked: "••••",
      hasCedula: false,
      hasPassword: false,
      verificationLevel: 0,
      cerezas: WELCOME_BONUS,
      level: { earned: "rumbo", held: "rumbo" },
      stampCount: WELCOME_STAMPS,
      visits: 0,
      lastPurchaseAt: null,
      locale: "es",
      // 0016: a new account can take the small rewards at once; the bag waits for the cedula at the counter
      canRedeem: true,
      redemptionsFrozenUntil: null,
      activeRedemptionId: null,
    });
    expect(view.contacts).toEqual([expect.objectContaining({ kind: "phone", masked: `•••• ${national.slice(-4)}`, verified: true })]);
    expect(view.lastLedgerId).not.toBeNull();
    // the phone is on file: nothing to nudge about a contact; the cedula is the counter's business
    expect(view.nudges).not.toContain("add_contact");
    // the required box is three consents, each with the policy version in force; the optional ones start unanswered
    for (const purpose of ["adult", "data_treatment", "terms"] as const) {
      expect(view.consents[purpose]).toMatchObject({ granted: true, policyVersion: "test-1" });
    }
    for (const purpose of ["personalisation", "marketing_whatsapp", "marketing_email", "marketing_sms"] as const) {
      expect(view.consents[purpose]).toEqual({ granted: false, at: null, policyVersion: null });
    }

    // signed in: the cookie this answer set opens /me
    const me = await browser.get<MemberSessionResponse>("/me");
    expect(me.status).toBe(200);
    expect(me.body.member.id).toBe(view.id);

    const row = await t.db.selectFrom("members").selectAll().where("id", "=", view.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ cedula_hmac: null, cedula_last4: null, password_hash: null });
    const contact = await t.db.selectFrom("member_contacts").selectAll().where("member_id", "=", view.id).executeTakeFirstOrThrow();
    expect(contact).toMatchObject({ kind: "phone", value: phone, removed_at: null });
    expect(contact.verified_at).not.toBeNull();
    // the proof is spent, for this member
    const proof = await t.db.selectFrom("phone_proofs").selectAll().where("phone_hmac", "=", phoneHmac(t.env.cedulaHmacKey, phone)).executeTakeFirstOrThrow();
    expect(proof.member_id).toBe(view.id);
    expect(proof.used_at).not.toBeNull();

    const consents = await t.db.selectFrom("consents").selectAll().where("member_id", "=", view.id).execute();
    expect(consents.map((consent) => consent.purpose).sort()).toEqual(["adult", "data_treatment", "terms"]);
    const session = await t.db.selectFrom("sessions").selectAll().where("member_id", "=", view.id).executeTakeFirstOrThrow();
    for (const consent of consents) {
      expect(consent).toMatchObject({ granted: true, policy_version: "test-1", source: "signup", session_id: session.id });
    }

    // the agreements between modules: the welcome movement and the welcome stamps
    const ledger = await t.db.selectFrom("cereza_ledger").selectAll().where("member_id", "=", view.id).execute();
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ kind: "welcome", delta: WELCOME_BONUS, balance_after: WELCOME_BONUS, source_type: "signup", source_id: view.id });
    const stamps = await t.db.selectFrom("stamps").selectAll().where("member_id", "=", view.id).orderBy("stamp_key").execute();
    expect(stamps.map((stamp) => [stamp.family, stamp.stamp_key])).toEqual([
      ["welcome", "welcome:1"],
      ["welcome", "welcome:2"],
    ]);

    expect(await inviteUses(invite)).toBe(usesBefore + 1);
    const inviteRow = await t.db.selectFrom("invite_codes").select("id").where("code", "=", invite).executeTakeFirstOrThrow();
    expect(row.invite_code_id).toBe(inviteRow.id);

    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.signup").where("target_id", "=", view.id).executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ actor_type: "member", actor_id: view.id, target_type: "member" });
    expect(audit.details).toMatchObject({ policyVersion: "test-1", inviteCodeId: inviteRow.id, optionalPurposes: [], door: "phone", proofId: proof.id });
    const verified = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.phone_verified").where("target_id", "=", view.id).executeTakeFirstOrThrow();
    expect(verified.details).toEqual({ contactId: contact.id, via: "signup", proofId: proof.id });
  });

  it("stores the optional boxes the member ticked, one row each", async () => {
    const proof = await proofFor();
    const res = await proof.browser.post<MemberSessionResponse>("/auth/signup", signupWithProof(proof, { inviteCode: invite, consents: { personalisation: true, marketing_whatsapp: true } }));
    expect(res.status).toBe(201);
    expect(res.body.member.consents.personalisation).toMatchObject({ granted: true, policyVersion: "test-1" });
    expect(res.body.member.consents.marketing_whatsapp.granted).toBe(true);
    expect(res.body.member.consents.marketing_email.granted).toBe(false);
    const rows = await t.db.selectFrom("consents").select("purpose").where("member_id", "=", res.body.member.id).execute();
    expect(rows.map((row) => row.purpose).sort()).toEqual(["adult", "data_treatment", "marketing_whatsapp", "personalisation", "terms"]);
  });

  it("leaving the optional boxes out of the form is the same as leaving them unticked", async () => {
    const proof = await proofFor();
    const form = signupWithProof(proof, { inviteCode: invite });
    const res = await proof.browser.post<MemberSessionResponse>("/auth/signup", { ...form, consents: { adult: true, data_treatment: true, terms: true } });
    expect(res.status).toBe(201);
    expect(res.body.member.consents.marketing_sms.granted).toBe(false);
  });

  it("refuses 422 consent_required unless all three of the required box are ticked; the proof is not spent", async () => {
    const proof = await proofFor();
    for (const missing of ["adult", "data_treatment", "terms"] as const) {
      const res = await proof.browser.post("/auth/signup", signupWithProof(proof, { inviteCode: invite, consents: { [missing]: false } }));
      expect(res.status, missing).toBe(422);
      expect(res.error?.code).toBe("consent_required");
      expect(await memberByPhone(proof.phone)).toBeUndefined();
    }
    // the same proof, with the box ticked, still opens: a refusal before the account spends nothing
    expect((await proof.browser.post("/auth/signup", signupWithProof(proof, { inviteCode: invite }))).status).toBe(201);
  });

  it("refuses 409 policy_outdated for a version that is not the one in force", async () => {
    const proof = await proofFor();
    const old = await proof.browser.post("/auth/signup", signupWithProof(proof, { inviteCode: invite, policyVersion: "test-0" }));
    expect(old.status).toBe(409);
    expect(old.error?.code).toBe("policy_outdated");
    expect(await memberByPhone(proof.phone)).toBeUndefined();
  });

  it("a newly published policy replaces the old one: the old version is refused from then on", async () => {
    const sender = fakeOtp();
    const other = await createTestApp({ otp: sender });
    try {
      await makePolicy(other, "v1");
      const code = await makeInviteCode(other);
      const first = await freshProof(other, sender);
      expect((await other.client().post("/auth/signup", signupWithProof(first, { inviteCode: code, policyVersion: "v1" }))).status).toBe(201);
      other.clock.advance(120_000);
      await makePolicy(other, "v2");
      const second = await freshProof(other, sender);
      const stale = await other.client().post("/auth/signup", signupWithProof(second, { inviteCode: code, policyVersion: "v1" }));
      expect(stale.error?.code).toBe("policy_outdated");
      const fresh = await other.client().post<MemberSessionResponse>("/auth/signup", signupWithProof(second, { inviteCode: code, policyVersion: "v2" }));
      expect(fresh.status).toBe(201);
      expect(fresh.body.member.consents.terms.policyVersion).toBe("v2");
    } finally {
      await other.close();
    }
  });

  it("refuses while no policy is published at all", async () => {
    const sender = fakeOtp();
    const empty = await createTestApp({ otp: sender });
    try {
      const code = await makeInviteCode(empty);
      const proof = await freshProof(empty, sender);
      const res = await empty.client().post("/auth/signup", signupWithProof(proof, { inviteCode: code }));
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe("policy_outdated");
      expect(await empty.db.selectFrom("members").select("id").execute()).toHaveLength(0);
      expect(await empty.db.selectFrom("sessions").select("id").execute()).toHaveLength(0);
    } finally {
      await empty.close();
    }
  });

  it("refuses a malformed form as 400 validation_failed, before the proof is looked at", async () => {
    const proof = await proofFor();
    const noName = await proof.browser.post("/auth/signup", { ...signupWithProof(proof, { inviteCode: invite }), name: " " });
    expect(noName.error).toMatchObject({ code: "validation_failed", fields: { name: "too_short" } });
    // the browser never sends a balance: a field the contract does not have is refused, not ignored
    const extra = await proof.browser.post("/auth/signup", { ...signupWithProof(proof, { inviteCode: invite }), cerezas: 5000 });
    expect(extra.error).toMatchObject({ code: "validation_failed", fields: { cerezas: "unknown" } });
    // the old door's fields are unknown too
    const oldDoor = await proof.browser.post("/auth/signup", { ...signupWithProof(proof, { inviteCode: invite }), cedula: "1032456789", password: "una clave larga 77" });
    expect(oldDoor.error).toMatchObject({ code: "validation_failed", fields: { cedula: "unknown", password: "unknown" } });
    const noPhone = await proof.browser.post("/auth/signup", { ...signupWithProof(proof, { inviteCode: invite }), phone: undefined });
    expect(noPhone.error).toMatchObject({ code: "validation_failed", fields: { phone: "required" } });
    const noProof = await proof.browser.post("/auth/signup", { ...signupWithProof(proof, { inviteCode: invite }), phoneProof: undefined });
    expect(noProof.error).toMatchObject({ code: "validation_failed", fields: { phoneProof: "required" } });
    const badPhone = await proof.browser.post("/auth/signup", { ...signupWithProof(proof, { inviteCode: invite }), phone: "12" });
    expect(badPhone.error).toMatchObject({ code: "validation_failed", fields: { phone: "invalid" } });
    expect(await memberByPhone(proof.phone)).toBeUndefined();
  });

  describe("the proof of the phone", () => {
    it("is 403 phone_proof_invalid when it is made up, for another number, or already spent; nothing is created", async () => {
      const proof = await proofFor();
      const other = await proofFor();
      for (const [label, form] of [
        ["made up", signupWithProof({ phone: proof.phone, phoneProof: "A".repeat(43) }, { inviteCode: invite })],
        ["too short", signupWithProof({ phone: proof.phone, phoneProof: "abc" }, { inviteCode: invite })],
        ["another number's", signupWithProof({ phone: proof.phone, phoneProof: other.phoneProof }, { inviteCode: invite })],
        ["for a number that never asked", signupWithProof({ phone: e164(freshPhone()), phoneProof: proof.phoneProof }, { inviteCode: invite })],
      ] as const) {
        const res = await t.client().post("/auth/signup", form);
        expect(res.status, label).toBe(403);
        expect(res.error?.code, label).toBe("phone_proof_invalid");
        expect(res.headers["set-cookie"], label).toBeUndefined();
      }
      expect(await memberByPhone(proof.phone)).toBeUndefined();
      expect(await memberByPhone(other.phone)).toBeUndefined();
      // the proof itself is intact: a refusal of a wrong one spends nothing
      expect((await proof.browser.post("/auth/signup", signupWithProof(proof, { inviteCode: invite }))).status).toBe(201);
      // and now it is spent
      const again = await t.client().post("/auth/signup", signupWithProof(proof, { inviteCode: invite }));
      expect(again.status).toBe(403);
      expect(again.error?.code).toBe("phone_proof_invalid");
    });

    it(`expires after ${LOGIN_CODE_MINUTES} minutes`, async () => {
      const proof = await proofFor();
      t.clock.advance((LOGIN_CODE_MINUTES + 1) * 60_000);
      const res = await proof.browser.post("/auth/signup", signupWithProof(proof, { inviteCode: invite }));
      expect(res.status).toBe(403);
      expect(res.error?.code).toBe("phone_proof_invalid");
      expect(await memberByPhone(proof.phone)).toBeUndefined();
      // a new code earns a new proof
      const fresh = await freshProof(t, otp, proof.browser, proof.national);
      expect((await proof.browser.post("/auth/signup", signupWithProof(fresh, { inviteCode: invite }))).status).toBe(201);
    });

    it("the proof is checked before the invite: without a proof a stranger learns nothing about the codes", async () => {
      const phone = e164(freshPhone());
      const withBadInvite = await t.client().post("/auth/signup", signupWithProof({ phone, phoneProof: "B".repeat(43) }, { inviteCode: "NO-EXISTE" }));
      const withoutInvite = await t.client().post("/auth/signup", signupWithProof({ phone, phoneProof: "B".repeat(43) }));
      const withGoodInvite = await t.client().post("/auth/signup", signupWithProof({ phone, phoneProof: "B".repeat(43) }, { inviteCode: invite }));
      for (const res of [withBadInvite, withoutInvite, withGoodInvite]) {
        expect(res.status).toBe(403);
        expect(res.error?.code).toBe("phone_proof_invalid");
      }
    });

    it("two sign-ups with the same proof at once: one account, one welcome, one invite use", async () => {
      const proof = await proofFor();
      const code = await makeInviteCode(t, { code: "CARRERA-1", maxUses: 10 });
      const answers = await Promise.all([0, 1, 2, 3].map(() => t.client().post<MemberSessionResponse>("/auth/signup", signupWithProof(proof, { inviteCode: code }))));
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 403, 403, 403]);
      for (const answer of answers.filter((item) => item.status === 403)) {
        expect(answer.error?.code).toBe("phone_proof_invalid");
        // the loser of the race carries no session cookie home
        expect(answer.headers["set-cookie"]).toBeUndefined();
      }
      const winner = answers.find((answer) => answer.status === 201)!;
      const members = await t.db.selectFrom("members").select(["id", "cerezas"]).where("id", "=", winner.body.member.id).execute();
      expect(members[0]?.cerezas).toBe(WELCOME_BONUS);
      expect(await t.db.selectFrom("member_contacts").select("id").where("value", "=", proof.phone).execute()).toHaveLength(1);
      expect(await t.db.selectFrom("cereza_ledger").select("id").where("member_id", "=", winner.body.member.id).execute()).toHaveLength(1);
      expect(await t.db.selectFrom("sessions").select("id").where("member_id", "=", winner.body.member.id).execute()).toHaveLength(1);
      expect(await inviteUses(code)).toBe(1);
    });
  });

  describe("the invite code of the pilot", () => {
    it("is required while the flag says so: 403 invite_required without one", async () => {
      const proof = await proofFor();
      for (const inviteCode of [undefined, "", "   "]) {
        const res = await proof.browser.post("/auth/signup", signupWithProof(proof, inviteCode === undefined ? {} : { inviteCode }));
        expect(res.status).toBe(403);
        expect(res.error?.code).toBe("invite_required");
      }
      expect(await memberByPhone(proof.phone)).toBeUndefined();
    });

    it("answers 403 invite_invalid for a code that does not exist, is switched off, expired or used up", async () => {
      const off = await makeInviteCode(t, { code: "APAGADO-1", active: false });
      const expired = await makeInviteCode(t, { code: "VENCIDO-1", expiresAt: new Date(t.clock.now().getTime() - 1000) });
      const spent = await makeInviteCode(t, { code: "GASTADO-1", maxUses: 1 });
      const first = await proofFor();
      expect((await first.browser.post("/auth/signup", signupWithProof(first, { inviteCode: spent }))).status).toBe(201);
      for (const inviteCode of ["NO-EXISTE", "x", off, expired, spent]) {
        const proof = await proofFor();
        const res = await proof.browser.post("/auth/signup", signupWithProof(proof, { inviteCode }));
        expect(res.status, inviteCode).toBe(403);
        expect(res.error?.code, inviteCode).toBe("invite_invalid");
        expect(await memberByPhone(proof.phone)).toBeUndefined();
      }
      expect(await inviteUses(spent)).toBe(1);
    });

    it("is read without minding case or spaces", async () => {
      const proof = await proofFor();
      expect((await proof.browser.post("/auth/signup", signupWithProof(proof, { inviteCode: " amigos-93 " }))).status).toBe(201);
    });

    it("an invite that is not yet expired works until its time, and not after", async () => {
      const code = await makeInviteCode(t, { code: "PRONTO-1", expiresAt: new Date(t.clock.now().getTime() + 60_000) });
      const first = await proofFor();
      expect((await first.browser.post("/auth/signup", signupWithProof(first, { inviteCode: code }))).status).toBe(201);
      t.clock.advance(61_000);
      const second = await proofFor();
      expect((await second.browser.post("/auth/signup", signupWithProof(second, { inviteCode: code }))).error?.code).toBe("invite_invalid");
    });

    it("is not needed once the flag is off; a code typed anyway is counted if good and ignored if not", async () => {
      await setFlag(t, "invite_required", false);
      const first = await proofFor();
      const without = await first.browser.post<MemberSessionResponse>("/auth/signup", signupWithProof(first));
      expect(without.status).toBe(201);
      const row = await t.db.selectFrom("members").select("invite_code_id").where("id", "=", without.body.member.id).executeTakeFirstOrThrow();
      expect(row.invite_code_id).toBeNull();

      const usesBefore = await inviteUses(invite);
      const second = await proofFor();
      expect((await second.browser.post("/auth/signup", signupWithProof(second, { inviteCode: invite }))).status).toBe(201);
      expect(await inviteUses(invite)).toBe(usesBefore + 1);
      const third = await proofFor();
      expect((await third.browser.post("/auth/signup", signupWithProof(third, { inviteCode: "NO-EXISTE" }))).status).toBe(201);
    });

    it("the store of the invite becomes the home store, unless the member chose one", async () => {
      const cohort = await makeInviteCode(t, { code: "USAQUEN-1", storeId: "usaquen" });
      const first = await proofFor();
      const byInvite = await first.browser.post<MemberSessionResponse>("/auth/signup", signupWithProof(first, { inviteCode: cohort }));
      expect(byInvite.body.member.homeStoreId).toBe("usaquen");
      const second = await proofFor();
      const chosen = await second.browser.post<MemberSessionResponse>("/auth/signup", signupWithProof(second, { inviteCode: cohort, homeStoreId: "zona-g", locale: "en" }));
      expect(chosen.body.member).toMatchObject({ homeStoreId: "zona-g", locale: "en" });
      const third = await proofFor();
      const unknown = await third.browser.post("/auth/signup", signupWithProof(third, { inviteCode: cohort, homeStoreId: "no-existe" }));
      expect(unknown.error).toMatchObject({ code: "validation_failed", fields: { homeStoreId: "unknown" } });
    });

    it("the last use of an invite goes to one of two people racing for it", async () => {
      const code = await makeInviteCode(t, { code: "ULTIMO-1", maxUses: 1 });
      const proofs = await Promise.all([0, 1, 2].map(() => proofFor()));
      const answers = await Promise.all(proofs.map((proof) => proof.browser.post("/auth/signup", signupWithProof(proof, { inviteCode: code }))));
      expect(answers.map((answer) => answer.status).sort()).toEqual([201, 403, 403]);
      for (const answer of answers.filter((item) => item.status === 403)) expect(answer.error?.code).toBe("invite_invalid");
      expect(await inviteUses(code)).toBe(1);
    });
  });

  describe("a phone that already has an account", () => {
    it("is 409 phone_taken when an account took the number between the code and the form; the invite is not spent", async () => {
      const proof = await proofFor();
      const existing = await makeMember(t);
      await makeContact(t, existing.row.id, { kind: "phone", value: proof.phone });
      const usesBefore = await inviteUses(invite);
      const res = await proof.browser.post("/auth/signup", signupWithProof(proof, { inviteCode: invite }));
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe("phone_taken");
      // the refusal says nothing about the account behind it
      expect(res.text).not.toContain(existing.row.id);
      expect(res.text).not.toContain("Laura");
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(await inviteUses(invite)).toBe(usesBefore);
      expect(await t.db.selectFrom("member_contacts").select("id").where("value", "=", proof.phone).execute()).toHaveLength(1);
      const refused = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.signup_refused").where("target_id", "=", existing.row.id).execute();
      expect(refused).toHaveLength(1);
      expect(refused[0]?.details).toMatchObject({ reason: "phone_taken" });
      expect(JSON.stringify(refused)).not.toContain(proof.national);
    });

    it("cannot normally be reached: the code for a member's number signs the member in instead of handing out a proof", async () => {
      const existing = await makeMember(t);
      const phone = freshPhone();
      await makeContact(t, existing.row.id, { kind: "phone", value: e164(phone) });
      const browser = t.client();
      const asked = await browser.post<{ phone: string }>("/auth/code", { phone, country: "CO" });
      expect(asked.status).toBe(200);
      const entered = await browser.post<{ outcome: string }>("/auth/code/login", { phone, code: otp.codeFor(e164(phone)) });
      expect(entered.body.outcome).toBe("signed_in");
      expect(await t.db.selectFrom("phone_proofs").select("id").where("phone_hmac", "=", phoneHmac(t.env.cedulaHmacKey, e164(phone))).execute()).toHaveLength(0);
    });

    it("is free again after the account was deleted", async () => {
      const gone = await makeMember(t);
      const phone = freshPhone();
      const contact = await makeContact(t, gone.row.id, { kind: "phone", value: e164(phone) });
      await t.db.updateTable("member_contacts").set({ removed_at: t.clock.now() }).where("id", "=", contact.id).execute();
      await t.db.updateTable("members").set({ status: "deleted", deleted_at: t.clock.now(), name: null }).where("id", "=", gone.row.id).execute();
      const proof = await proofFor(phone);
      const res = await proof.browser.post<MemberSessionResponse>("/auth/signup", signupWithProof(proof, { inviteCode: invite }));
      expect(res.status).toBe(201);
      expect(res.body.member.id).not.toBe(gone.row.id);
      expect(res.body.member.cerezas).toBe(WELCOME_BONUS);
    });
  });

  it("signing up on a phone that was signed in closes the session it had", async () => {
    const first = await proofFor();
    const signedFirst = await first.browser.post<MemberSessionResponse>("/auth/signup", signupWithProof(first, { inviteCode: invite }));
    expect(signedFirst.status).toBe(201);
    const second = await freshProof(t, otp, first.browser);
    const signedSecond = await first.browser.post<MemberSessionResponse>("/auth/signup", signupWithProof(second, { inviteCode: invite }));
    expect(signedSecond.status).toBe(201);
    expect((await first.browser.get<MemberSessionResponse>("/me")).body.member.id).toBe(signedSecond.body.member.id);
    const old = await t.db.selectFrom("sessions").select(["revoked_at", "revoked_reason"]).where("member_id", "=", signedFirst.body.member.id).executeTakeFirstOrThrow();
    expect(old.revoked_at).not.toBeNull();
    expect(old.revoked_reason).toBe("replaced");
  });

  it("is closed by the signup_open flag", async () => {
    const proof = await proofFor();
    await setFlag(t, "signup_open", false);
    const res = await proof.browser.post("/auth/signup", signupWithProof(proof, { inviteCode: invite }));
    expect(res.status).toBe(403);
    expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "signup_open" } });
  });

  it("leaves no phone, name or proof in the logs or in the audit log", async () => {
    const proof = await proofFor();
    const form = signupWithProof(proof, { name: "Nombre Muy Privado", inviteCode: invite });
    expect((await proof.browser.post("/auth/signup", form)).status).toBe(201);
    expect((await t.client().post("/auth/signup", form)).error?.code).toBe("phone_proof_invalid");
    const logs = t.logText();
    const audit = JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute());
    for (const secret of [proof.national, proof.phone, "Nombre Muy Privado", proof.phoneProof]) {
      expect(logs.includes(secret), secret).toBe(false);
      expect(audit.includes(secret), secret).toBe(false);
    }
  });
});
