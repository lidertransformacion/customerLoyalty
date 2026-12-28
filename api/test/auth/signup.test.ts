import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MemberSessionResponse } from "@/src/contract/api";
import { WELCOME_BONUS, WELCOME_STAMPS } from "@/src/data/rules";

import { cedulaHmac } from "../../src/lib/cedula";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeInviteCode, makeMember, makePolicy, randomCedula, setFlag } from "../helpers/factories";
import { GOOD_PASSWORD, dotted, signupForm } from "./helpers";

let t: TestApp;
let invite: string;

beforeAll(async () => {
  t = await createTestApp();
  await makePolicy(t, "test-1");
  invite = await makeInviteCode(t, { code: "AMIGOS-93", maxUses: 1000 });
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  await setFlag(t, "invite_required", true);
  await setFlag(t, "signup_open", true);
});

async function memberByCedula(cedula: string) {
  return t.db
    .selectFrom("members")
    .selectAll()
    .where("cedula_hmac", "=", cedulaHmac(t.env.cedulaHmacKey, cedula))
    .where("status", "<>", "deleted")
    .executeTakeFirst();
}

async function inviteUses(code: string): Promise<number> {
  return (await t.db.selectFrom("invite_codes").select("uses").where("code", "=", code).executeTakeFirstOrThrow()).uses;
}

describe("POST /auth/signup", () => {
  it("creates the account in one go: member, consents, welcome, stamps, session", async () => {
    const cedula = randomCedula();
    const browser = t.client();
    const usesBefore = await inviteUses(invite);
    const res = await browser.post<MemberSessionResponse>("/auth/signup", signupForm({ name: "  Laura   Gómez ", cedula, inviteCode: invite }));

    expect(res.status).toBe(201);
    const view = res.body.member;
    expect(view).toMatchObject({
      name: "Laura Gómez",
      cedulaMasked: `•••• ${cedula.slice(-4)}`,
      verificationLevel: 0,
      cerezas: WELCOME_BONUS,
      level: { earned: "rumbo", held: "rumbo" },
      stampCount: WELCOME_STAMPS,
      visits: 0,
      lastPurchaseAt: null,
      locale: "es",
      contacts: [],
      // 0016: a new account can take the small rewards at once; the bag waits for the cedula
      canRedeem: true,
      redemptionsFrozenUntil: null,
      activeRedemptionId: null,
    });
    expect(view.lastLedgerId).not.toBeNull();
    expect(view.nudges).toEqual(expect.arrayContaining(["add_contact", "show_cedula_at_counter"]));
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
    expect(row.cedula_last4).toBe(cedula.slice(-4));
    expect(row.cedula_hmac?.equals(cedulaHmac(t.env.cedulaHmacKey, cedula))).toBe(true);
    expect(row.password_hash).toMatch(/^\$(argon2id|scrypt)\$/);
    // the number itself is nowhere in the row
    expect(JSON.stringify({ ...row, cedula_hmac: row.cedula_hmac?.toString("hex") })).not.toContain(cedula);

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
    expect(audit.details).toMatchObject({ policyVersion: "test-1", inviteCodeId: inviteRow.id, optionalPurposes: [] });
  });

  it("stores the optional boxes the member ticked, one row each", async () => {
    const res = await t.client().post<MemberSessionResponse>(
      "/auth/signup",
      signupForm({ inviteCode: invite, consents: { personalisation: true, marketing_whatsapp: true } }),
    );
    expect(res.status).toBe(201);
    expect(res.body.member.consents.personalisation).toMatchObject({ granted: true, policyVersion: "test-1" });
    expect(res.body.member.consents.marketing_whatsapp.granted).toBe(true);
    expect(res.body.member.consents.marketing_email.granted).toBe(false);
    const rows = await t.db.selectFrom("consents").select("purpose").where("member_id", "=", res.body.member.id).execute();
    expect(rows.map((row) => row.purpose).sort()).toEqual(["adult", "data_treatment", "marketing_whatsapp", "personalisation", "terms"]);
  });

  it("leaving the optional boxes out of the form is the same as leaving them unticked", async () => {
    const form = signupForm({ inviteCode: invite });
    const res = await t.client().post<MemberSessionResponse>("/auth/signup", { ...form, consents: { adult: true, data_treatment: true, terms: true } });
    expect(res.status).toBe(201);
    expect(res.body.member.consents.marketing_sms.granted).toBe(false);
  });

  it("refuses 422 consent_required unless all three of the required box are ticked, and creates nothing", async () => {
    for (const missing of ["adult", "data_treatment", "terms"] as const) {
      const cedula = randomCedula();
      const res = await t.client().post("/auth/signup", signupForm({ cedula, inviteCode: invite, consents: { [missing]: false } }));
      expect(res.status, missing).toBe(422);
      expect(res.error?.code).toBe("consent_required");
      expect(await memberByCedula(cedula)).toBeUndefined();
    }
  });

  it("refuses 409 policy_outdated for a version that is not the one in force", async () => {
    const cedula = randomCedula();
    const old = await t.client().post("/auth/signup", signupForm({ cedula, inviteCode: invite, policyVersion: "test-0" }));
    expect(old.status).toBe(409);
    expect(old.error?.code).toBe("policy_outdated");
    expect(await memberByCedula(cedula)).toBeUndefined();
  });

  it("a newly published policy replaces the old one: the old version is refused from then on", async () => {
    const other = await createTestApp();
    try {
      await makePolicy(other, "v1");
      const code = await makeInviteCode(other);
      expect((await other.client().post("/auth/signup", signupForm({ inviteCode: code, policyVersion: "v1" }))).status).toBe(201);
      other.clock.advance(120_000);
      await makePolicy(other, "v2");
      const stale = await other.client().post("/auth/signup", signupForm({ inviteCode: code, policyVersion: "v1" }));
      expect(stale.error?.code).toBe("policy_outdated");
      const fresh = await other.client().post<MemberSessionResponse>("/auth/signup", signupForm({ inviteCode: code, policyVersion: "v2" }));
      expect(fresh.status).toBe(201);
      expect(fresh.body.member.consents.terms.policyVersion).toBe("v2");
    } finally {
      await other.close();
    }
  });

  it("refuses while no policy is published at all", async () => {
    const empty = await createTestApp();
    try {
      const code = await makeInviteCode(empty);
      const cedula = randomCedula();
      const res = await empty.client().post("/auth/signup", signupForm({ cedula, inviteCode: code }));
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe("policy_outdated");
      expect(await empty.db.selectFrom("members").select("id").execute()).toHaveLength(0);
      expect(await empty.db.selectFrom("sessions").select("id").execute()).toHaveLength(0);
    } finally {
      await empty.close();
    }
  });

  it("refuses a weak password with the reason, before anything is created", async () => {
    const cedula = "1032456789";
    const cases: [string, string][] = [
      ["corta", "too_short"],
      ["12345678", "common"],
      [`clave ${cedula}`, "contains_cedula"],
      ["mi 1.032.456.789 mia", "contains_cedula"],
      ["x".repeat(129), "too_long"],
    ];
    for (const [password, reason] of cases) {
      const res = await t.client().post("/auth/signup", signupForm({ cedula, password, inviteCode: invite }));
      expect(res.status, password.slice(0, 12)).toBe(422);
      expect(res.error).toMatchObject({ code: "weak_password", fields: { password: reason } });
    }
    expect(await memberByCedula(cedula)).toBeUndefined();
  });

  it("refuses what cannot be a cedula, and a malformed form, as 400 validation_failed", async () => {
    for (const cedula of ["11111111", "12345", "abc123456", "2032456789"]) {
      const res = await t.client().post("/auth/signup", signupForm({ cedula, inviteCode: invite }));
      expect(res.status, cedula).toBe(400);
      expect(res.error).toMatchObject({ code: "validation_failed", fields: { cedula: expect.any(String) } });
    }
    const noName = await t.client().post("/auth/signup", { ...signupForm({ inviteCode: invite }), name: " " });
    expect(noName.error).toMatchObject({ code: "validation_failed", fields: { name: "too_short" } });
    // the browser never sends a balance: a field the contract does not have is refused, not ignored
    const extra = await t.client().post("/auth/signup", { ...signupForm({ inviteCode: invite }), cerezas: 5000 });
    expect(extra.error).toMatchObject({ code: "validation_failed", fields: { cerezas: "unknown" } });
  });

  describe("the invite code of the pilot", () => {
    it("is required while the flag says so: 403 invite_required without one", async () => {
      const cedula = randomCedula();
      for (const inviteCode of [undefined, "", "   "]) {
        const res = await t.client().post("/auth/signup", signupForm({ cedula, ...(inviteCode === undefined ? {} : { inviteCode }) }));
        expect(res.status).toBe(403);
        expect(res.error?.code).toBe("invite_required");
      }
      expect(await memberByCedula(cedula)).toBeUndefined();
    });

    it("answers 403 invite_invalid for a code that does not exist, is switched off, expired or used up", async () => {
      const off = await makeInviteCode(t, { code: "APAGADO-1", active: false });
      const expired = await makeInviteCode(t, { code: "VENCIDO-1", expiresAt: new Date(t.clock.now().getTime() - 1000) });
      const spent = await makeInviteCode(t, { code: "GASTADO-1", maxUses: 1 });
      expect((await t.client().post("/auth/signup", signupForm({ inviteCode: spent }))).status).toBe(201);
      for (const inviteCode of ["NO-EXISTE", "x", off, expired, spent]) {
        const cedula = randomCedula();
        const res = await t.client().post("/auth/signup", signupForm({ cedula, inviteCode }));
        expect(res.status, inviteCode).toBe(403);
        expect(res.error?.code, inviteCode).toBe("invite_invalid");
        expect(await memberByCedula(cedula)).toBeUndefined();
      }
      expect(await inviteUses(spent)).toBe(1);
    });

    it("is read without minding case or spaces", async () => {
      const res = await t.client().post("/auth/signup", signupForm({ inviteCode: " amigos-93 " }));
      expect(res.status).toBe(201);
    });

    it("an invite that is not yet expired works until its time, and not after", async () => {
      const code = await makeInviteCode(t, { code: "PRONTO-1", expiresAt: new Date(t.clock.now().getTime() + 60_000) });
      expect((await t.client().post("/auth/signup", signupForm({ inviteCode: code }))).status).toBe(201);
      t.clock.advance(61_000);
      expect((await t.client().post("/auth/signup", signupForm({ inviteCode: code }))).error?.code).toBe("invite_invalid");
    });

    it("is not needed once the flag is off; a code typed anyway is counted if good and ignored if not", async () => {
      await setFlag(t, "invite_required", false);
      const without = await t.client().post<MemberSessionResponse>("/auth/signup", signupForm());
      expect(without.status).toBe(201);
      const row = await t.db.selectFrom("members").select("invite_code_id").where("id", "=", without.body.member.id).executeTakeFirstOrThrow();
      expect(row.invite_code_id).toBeNull();

      const usesBefore = await inviteUses(invite);
      expect((await t.client().post("/auth/signup", signupForm({ inviteCode: invite }))).status).toBe(201);
      expect(await inviteUses(invite)).toBe(usesBefore + 1);
      expect((await t.client().post("/auth/signup", signupForm({ inviteCode: "NO-EXISTE" }))).status).toBe(201);
    });

    it("the store of the invite becomes the home store, unless the member chose one", async () => {
      const cohort = await makeInviteCode(t, { code: "USAQUEN-1", storeId: "usaquen" });
      const byInvite = await t.client().post<MemberSessionResponse>("/auth/signup", signupForm({ inviteCode: cohort }));
      expect(byInvite.body.member.homeStoreId).toBe("usaquen");
      const chosen = await t.client().post<MemberSessionResponse>("/auth/signup", signupForm({ inviteCode: cohort, homeStoreId: "zona-g", locale: "en" }));
      expect(chosen.body.member).toMatchObject({ homeStoreId: "zona-g", locale: "en" });
      const unknown = await t.client().post("/auth/signup", signupForm({ inviteCode: cohort, homeStoreId: "no-existe" }));
      expect(unknown.error).toMatchObject({ code: "validation_failed", fields: { homeStoreId: "unknown" } });
    });
  });

  describe("a cedula that already has an account", () => {
    it("is 409 cedula_taken with a valid invite, however the number is written, and the invite is not spent", async () => {
      const existing = await makeMember(t);
      const usesBefore = await inviteUses(invite);
      for (const cedula of [existing.cedula, dotted(existing.cedula), ` ${existing.cedula} `]) {
        const res = await t.client().post("/auth/signup", signupForm({ cedula, inviteCode: invite }));
        expect(res.status, cedula.length.toString()).toBe(409);
        expect(res.error?.code).toBe("cedula_taken");
        // the refusal says nothing about the account behind it
        expect(res.text).not.toContain(existing.row.id);
        expect(res.text).not.toContain("Laura");
      }
      expect(await inviteUses(invite)).toBe(usesBefore);
      expect(await t.db.selectFrom("members").select("id").where("cedula_hmac", "=", existing.row.cedula_hmac).execute()).toHaveLength(1);
    });

    it("tells a stranger without a valid invite nothing: the answer is the one a free cedula gets", async () => {
      const existing = await makeMember(t);
      const free = randomCedula();
      for (const inviteCode of [undefined, "NO-EXISTE"]) {
        const taken = await t.client().post("/auth/signup", signupForm({ cedula: existing.cedula, ...(inviteCode ? { inviteCode } : {}) }));
        const untaken = await t.client().post("/auth/signup", signupForm({ cedula: free, ...(inviteCode ? { inviteCode } : {}) }));
        expect(taken.status).toBe(403);
        expect(taken.error?.code).toBe(untaken.error?.code);
        expect(taken.error?.message).toBe(untaken.error?.message);
      }
      // nor do the refusals that come before the invite: they are the same for a member's cedula and a free one
      const weak = await t.client().post("/auth/signup", signupForm({ cedula: existing.cedula, password: "corta", inviteCode: invite }));
      expect(weak.error?.code).toBe("weak_password");
      const unticked = await t.client().post("/auth/signup", signupForm({ cedula: existing.cedula, inviteCode: invite, consents: { terms: false } }));
      expect(unticked.error?.code).toBe("consent_required");
    });

    it("is free again after the account was deleted", async () => {
      const gone = await makeMember(t);
      await t.db.updateTable("members").set({ status: "deleted", deleted_at: t.clock.now(), name: null }).where("id", "=", gone.row.id).execute();
      const res = await t.client().post<MemberSessionResponse>("/auth/signup", signupForm({ cedula: gone.cedula, inviteCode: invite }));
      expect(res.status).toBe(201);
      expect(res.body.member.id).not.toBe(gone.row.id);
      expect(res.body.member.cerezas).toBe(WELCOME_BONUS);
    });

    it("two sign-ups of the same cedula at once: one account, one welcome, one invite use", async () => {
      const cedula = randomCedula();
      const code = await makeInviteCode(t, { code: "CARRERA-1", maxUses: 10 });
      const answers = await Promise.all(
        [0, 1, 2, 3].map(() => t.client().post<MemberSessionResponse>("/auth/signup", signupForm({ cedula, inviteCode: code }))),
      );
      const statuses = answers.map((answer) => answer.status).sort();
      expect(statuses).toEqual([201, 409, 409, 409]);
      for (const answer of answers.filter((item) => item.status === 409)) {
        expect(answer.error?.code).toBe("cedula_taken");
        // the loser of the race carries no session cookie home
        expect(answer.headers["set-cookie"]).toBeUndefined();
      }
      const members = await t.db.selectFrom("members").select(["id", "cerezas"]).where("cedula_hmac", "=", cedulaHmac(t.env.cedulaHmacKey, cedula)).execute();
      expect(members).toHaveLength(1);
      expect(members[0]?.cerezas).toBe(WELCOME_BONUS);
      expect(await t.db.selectFrom("cereza_ledger").select("id").where("member_id", "=", members[0]!.id).execute()).toHaveLength(1);
      expect(await t.db.selectFrom("sessions").select("id").where("member_id", "=", members[0]!.id).execute()).toHaveLength(1);
      expect(await inviteUses(code)).toBe(1);
    });
  });

  it("the last use of an invite goes to one of two people racing for it", async () => {
    const code = await makeInviteCode(t, { code: "ULTIMO-1", maxUses: 1 });
    const answers = await Promise.all([0, 1, 2].map(() => t.client().post("/auth/signup", signupForm({ inviteCode: code }))));
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 403, 403]);
    for (const answer of answers.filter((item) => item.status === 403)) expect(answer.error?.code).toBe("invite_invalid");
    expect(await inviteUses(code)).toBe(1);
  });

  it("signing up on a phone that was signed in closes the session it had", async () => {
    const browser = t.client();
    const first = await browser.post<MemberSessionResponse>("/auth/signup", signupForm({ inviteCode: invite }));
    const second = await browser.post<MemberSessionResponse>("/auth/signup", signupForm({ inviteCode: invite }));
    expect(second.status).toBe(201);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.id).toBe(second.body.member.id);
    const old = await t.db.selectFrom("sessions").select(["revoked_at", "revoked_reason"]).where("member_id", "=", first.body.member.id).executeTakeFirstOrThrow();
    expect(old.revoked_at).not.toBeNull();
    expect(old.revoked_reason).toBe("replaced");
  });

  it("is closed by the signup_open flag", async () => {
    await setFlag(t, "signup_open", false);
    const res = await t.client().post("/auth/signup", signupForm({ inviteCode: invite }));
    expect(res.status).toBe(403);
    expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "signup_open" } });
  });

  it("leaves no cedula, name or password in the logs or in the audit log", async () => {
    const cedula = "1098765432";
    const form = signupForm({ cedula, name: "Nombre Muy Privado", password: `${GOOD_PASSWORD} privada`, inviteCode: invite });
    expect((await t.client().post("/auth/signup", form)).status).toBe(201);
    expect((await t.client().post("/auth/signup", form)).error?.code).toBe("cedula_taken");
    const logs = t.logText();
    const audit = JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute());
    for (const secret of [cedula, "Nombre Muy Privado", form.password ?? ""]) {
      expect(logs.includes(secret)).toBe(false);
      expect(audit.includes(secret)).toBe(false);
    }
  });
});
