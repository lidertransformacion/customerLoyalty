import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { LoginCodeResponse, LoginWithCodeResponse, MemberSessionResponse } from "@/src/contract/api";
import { LOGIN_CODE_MINUTES, OTP_PER_NETWORK_PER_HOUR, OTP_PER_PHONE_PER_DAY, OTP_PER_PHONE_PER_HOUR, OTP_RESEND_SECONDS } from "@/src/data/rules";

import { phoneHmac } from "../../src/lib/phone";
import { THROTTLE_FREE_FAILURES } from "../../src/lib/ratelimit";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeContact, makeMember, makePolicy, setFlag } from "../helpers/factories";
import { e164, fakeOtp, fakeTurnstile, freshPhone, passTheDoor, signUpByPhone, type FakeOtp } from "../helpers/otp";

/**
 * The door (29-Dec): a code to the phone, judged by Twilio Verify, is the only way in and the only
 * way to start an account. The sender here is a fake that records what it would have sent and
 * judges the code the way Verify does (`test/helpers/otp.ts`); no SMS leaves these tests.
 */

let t: TestApp;
let otp: FakeOtp;

beforeAll(async () => {
  otp = fakeOtp();
  t = await createTestApp({ otp });
  await makePolicy(t, "test-1");
  // the pilot's invite is the sign-up's own test; the door is what this file is about
  await setFlag(t, "invite_required", false);
});

afterAll(() => t.close());

beforeEach(() => {
  t.clock.reset();
  otp.reset();
  t.ctx.ipLimiter.reset();
});

async function requests(phone: string) {
  return t.db.selectFrom("otp_requests").selectAll().where("contact_hmac", "=", phoneHmac(t.env.cedulaHmacKey, e164(phone))).orderBy("created_at").execute();
}

/** Asks for a code for the number (as typed) from a browser, and returns what the sender received. */
async function ask(phone: string, options: { browser?: ReturnType<TestApp["client"]>; ip?: string; country?: string } = {}) {
  const browser = options.browser ?? t.client();
  const res = await browser.post<LoginCodeResponse>("/auth/code", { phone, ...(options.country ? { country: options.country } : {}) }, options.ip ? { ip: options.ip } : {});
  return { res, browser, code: res.status === 200 ? otp.codeFor(res.body.phone!) : null };
}

describe("POST /auth/code", () => {
  it("sends a code to the number as typed, counts it, and answers where it went and for how long", async () => {
    const phone = freshPhone();
    const { res } = await ask(`${phone.slice(0, 3)} ${phone.slice(3, 6)}-${phone.slice(6)}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ kind: "phone", phone: e164(phone), sentTo: `•••• ${phone.slice(-4)}`, channel: "sms", resendAfter: OTP_RESEND_SECONDS });
    expect(Math.abs(Date.parse(res.body.expiresAt) - (t.clock.now().getTime() + LOGIN_CODE_MINUTES * 60_000))).toBeLessThan(5_000);
    // the sender was asked exactly once, in the app's language, for the E.164 number
    expect(otp.sent).toEqual([{ to: e164(phone), kind: "phone", locale: "es", code: expect.stringMatching(/^\d{6}$/) }]);

    const rows = await requests(phone);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "phone", contact_last4: phone.slice(-4), country: "CO", purpose: "login", channel: "sms", status: "sent", member_id: null, sender_error_code: null });
    expect(rows[0]?.verification_sid).toMatch(/^VE[0-9a-f]{32}$/);
    // the row holds the number's keyed hash, never the number
    expect(JSON.stringify({ ...rows[0], contact_hmac: rows[0]!.contact_hmac.toString("hex") })).not.toContain(phone);

    // neither the number nor the code reaches the logs or the audit log
    const logs = t.logText();
    expect(logs).not.toContain(phone);
    expect(logs).not.toContain(otp.sent[0]!.code);
    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.login_code_sent").orderBy("id", "desc").limit(1).execute();
    expect(audit[0]?.details).toEqual({ otpRequestId: rows[0]!.id, channel: "sms", purpose: "login" });
    expect(audit[0]?.target_id).toBeNull();
    expect(JSON.stringify(audit)).not.toContain(phone);
  });

  it("answers the same whether or not the number has an account: nothing to learn from a phone", async () => {
    const { phone } = await signUpByPhone(t, otp);
    t.clock.advance(OTP_RESEND_SECONDS * 1000 + 1000);
    otp.reset();
    const known = await ask(phone);
    const stranger = await ask(freshPhone());
    expect(known.res.status).toBe(200);
    expect(stranger.res.status).toBe(200);
    expect(Object.keys(known.res.body).sort()).toEqual(Object.keys(stranger.res.body).sort());
    expect(known.res.body.channel).toBe(stranger.res.body.channel);
    expect(otp.sent).toHaveLength(2);
    // only the audit row knows: the account behind a known number is its target
    const known_rows = await requests(phone);
    expect(known_rows.at(-1)?.member_id).not.toBeNull();
  });

  it("sends in the language the app asked for", async () => {
    const res = await t.client().post<LoginCodeResponse>("/auth/code", { phone: freshPhone(), country: "CO", locale: "en" });
    expect(res.status).toBe(200);
    expect(otp.sent[0]?.locale).toBe("en");
  });

  it("refuses what cannot be a mobile as 400 validation_failed { phone }, and sends nothing", async () => {
    for (const phone of ["12", "6011234567", "tres cero cero", "+0573001234567", "300123456", "+5730012345678901234", "laura@example.com"]) {
      const res = await t.client().post("/auth/code", { phone, country: "CO" });
      expect(res.status, phone).toBe(400);
      expect(res.error, phone).toMatchObject({ code: "validation_failed", fields: { phone: "invalid" } });
    }
    expect((await t.client().post("/auth/code", { phone: "3001234567", country: "Colombia" })).error).toMatchObject({ code: "validation_failed", fields: { country: expect.any(String) } });
    expect((await t.client().post("/auth/code", { phone: "3001234567", country: "CO", turnstileToken: "" })).error).toMatchObject({ code: "validation_failed" });
    expect(otp.sent).toHaveLength(0);
    expect(await t.db.selectFrom("otp_requests").select("id").where("contact_last4", "=", "4567").execute()).toHaveLength(0);
  });

  it("reads the number with the selector's country, and a `+` number by itself", async () => {
    // the selector says Mexico; the house only sends to Colombia here
    const mexican = await t.client().post("/auth/code", { phone: "55 1234 5678", country: "MX" });
    expect(mexican.status).toBe(403);
    expect(mexican.error).toMatchObject({ code: "otp_country_not_allowed", details: { country: "MX" } });
    const international = await t.client().post("/auth/code", { phone: "+52 55 1234 5678", country: "CO" });
    expect(international.error).toMatchObject({ code: "otp_country_not_allowed", details: { country: "MX" } });
    // a Colombian number written with its prefix under any selector
    const res = await t.client().post<LoginCodeResponse>("/auth/code", { phone: "+57 300 123 4567", country: "MX" });
    expect(res.status).toBe(200);
    expect(res.body.phone).toBe("+573001234567");
    expect(otp.sent).toHaveLength(1);
    expect(await t.db.selectFrom("otp_requests").select("id").where("country", "=", "MX").execute()).toHaveLength(0);
  });

  it("sends to the countries OTP_ALLOWED_COUNTRIES names, and tells the app which they are", async () => {
    const wide = await createTestApp({ database: t.database, otp, env: { OTP_ALLOWED_COUNTRIES: "CO, mx ,CR" } });
    try {
      const config = await wide.client().get<{ otp: { countries: { code: string; dial: string }[]; defaultCountry: string; available: boolean; resendSeconds: number; codeMinutes: number; turnstileSiteKey: string | null } }>("/config");
      expect(config.body.otp).toEqual({
        countries: [
          { code: "CO", dial: "57" },
          { code: "MX", dial: "52" },
          { code: "CR", dial: "506" },
        ],
        defaultCountry: "CO",
        resendSeconds: OTP_RESEND_SECONDS,
        codeMinutes: LOGIN_CODE_MINUTES,
        turnstileSiteKey: null,
        available: true,
        emailDoor: false,
      });
      const mexican = await wide.client().post<LoginCodeResponse>("/auth/code", { phone: "55 1234 5678", country: "MX" });
      expect(mexican.status).toBe(200);
      expect(mexican.body.phone).toBe("+525512345678");
      const tico = await wide.client().post<LoginCodeResponse>("/auth/code", { phone: "8312 3456", country: "CR" });
      expect(tico.status).toBe(200);
      expect(tico.body.phone).toBe("+50683123456");
      const chilean = await wide.client().post("/auth/code", { phone: "+56 9 6123 4567", country: "CO" });
      expect(chilean.error).toMatchObject({ code: "otp_country_not_allowed", details: { country: "CL" } });
      // the selector's country is a hint: a number without `+` is read in that country, so the same digits mean different phones
      expect(await wide.db.selectFrom("otp_requests").select("country").where("country", "in", ["MX", "CR"]).execute()).toHaveLength(2);
    } finally {
      await wide.close();
    }
  });

  describe("the allowances", () => {
    it(`waits ${OTP_RESEND_SECONDS} s between two codes to one number: 429 rate_limited { otpLimit: "resend" }`, async () => {
      const phone = freshPhone();
      expect((await ask(phone)).res.status).toBe(200);
      t.clock.advance(20_000);
      const again = await ask(` ${phone} `);
      expect(again.res.status).toBe(429);
      expect(again.res.error).toMatchObject({ code: "rate_limited", details: { otpLimit: "resend" } });
      expect(again.res.error?.retryAfter).toBe(OTP_RESEND_SECONDS - 20);
      expect(again.res.headers["retry-after"]).toBe(String(OTP_RESEND_SECONDS - 20));
      // nothing was sent, nothing was counted
      expect(otp.sent).toHaveLength(1);
      expect(await requests(phone)).toHaveLength(1);
      t.clock.advance((OTP_RESEND_SECONDS - 20) * 1000);
      expect((await ask(phone)).res.status).toBe(200);
      expect(otp.sent).toHaveLength(2);
    });

    it(`sends at most ${OTP_PER_PHONE_PER_HOUR} codes an hour and ${OTP_PER_PHONE_PER_DAY} a day to one number`, async () => {
      const phone = freshPhone();
      for (let index = 0; index < OTP_PER_PHONE_PER_HOUR; index += 1) {
        expect((await ask(phone)).res.status, `code ${index + 1}`).toBe(200);
        t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
      }
      const hour = await ask(phone);
      expect(hour.res.status).toBe(429);
      expect(hour.res.error?.details).toEqual({ otpLimit: "phone" });
      expect(hour.res.error?.retryAfter).toBe(15 * 60);
      // the hour passes: the day's allowance is what is left
      t.clock.advance(3_600_000);
      for (let index = OTP_PER_PHONE_PER_HOUR; index < OTP_PER_PHONE_PER_DAY; index += 1) {
        expect((await ask(phone)).res.status, `code ${index + 1}`).toBe(200);
        t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
      }
      const day = await ask(phone);
      expect(day.res.status).toBe(429);
      expect(day.res.error?.details).toEqual({ otpLimit: "phone" });
      expect(otp.sent).toHaveLength(OTP_PER_PHONE_PER_DAY);
      t.clock.advance(24 * 3_600_000);
      expect((await ask(phone)).res.status).toBe(200);
    });

    it(`sends at most ${OTP_PER_NETWORK_PER_HOUR} codes an hour from one network (a shop's Wi-Fi), to any numbers`, async () => {
      for (let index = 0; index < OTP_PER_NETWORK_PER_HOUR; index += 1) {
        expect((await ask(freshPhone(), { ip: "198.51.100.7" })).res.status, `code ${index + 1}`).toBe(200);
      }
      const refused = await ask(freshPhone(), { ip: "198.51.100.9" });
      expect(refused.res.status).toBe(429);
      expect(refused.res.error?.details).toEqual({ otpLimit: "network" });
      // another network is untouched
      expect((await ask(freshPhone(), { ip: "203.0.113.40" })).res.status).toBe(200);
      t.clock.advance(3_600_000 + 1000);
      expect((await ask(freshPhone(), { ip: "198.51.100.7" })).res.status).toBe(200);
    });

    it("stops at the house's daily cap (OTP_DAILY_LIMIT), and a failed send counts too", async () => {
      const capped = await createTestApp({ otp, env: { OTP_DAILY_LIMIT: "3" } });
      try {
        expect((await capped.client().post("/auth/code", { phone: freshPhone(), country: "CO" }, { ip: "203.0.113.50" })).status).toBe(200);
        otp.failSendWith = "failed";
        expect((await capped.client().post("/auth/code", { phone: freshPhone(), country: "CO" }, { ip: "203.0.113.51" })).status).toBe(503);
        expect((await capped.client().post("/auth/code", { phone: freshPhone(), country: "CO" }, { ip: "203.0.113.52" })).status).toBe(200);
        const refused = await capped.client().post("/auth/code", { phone: freshPhone(), country: "CO" }, { ip: "203.0.113.53" });
        expect(refused.status).toBe(429);
        expect(refused.error?.details).toEqual({ otpLimit: "house" });
        expect(refused.error?.retryAfter).toBe(3600);
        expect(otp.sent).toHaveLength(2);
        capped.clock.advance(24 * 3_600_000 + 1000);
        expect((await capped.client().post("/auth/code", { phone: freshPhone(), country: "CO" }, { ip: "203.0.113.54" })).status).toBe(200);
      } finally {
        await capped.close();
      }
    });

    it("two taps on «Enviar» at once send one code", async () => {
      const phone = freshPhone();
      const answers = await Promise.all([0, 1, 2].map(() => t.client().post("/auth/code", { phone, country: "CO" })));
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 429, 429]);
      expect(otp.sent).toHaveLength(1);
      expect(await requests(phone)).toHaveLength(1);
    });
  });

  describe("when the sender says no", () => {
    it("an invalid number (60200) is 400 validation_failed { phone }; the request is on file as failed", async () => {
      const phone = freshPhone();
      otp.failSendWith = "invalid_number";
      const { res } = await ask(phone);
      expect(res.status).toBe(400);
      expect(res.error).toMatchObject({ code: "validation_failed", fields: { phone: "invalid" } });
      const rows = await requests(phone);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: "failed", sender_error_code: 60200, verification_sid: null });
      // the failure is logged by its code, with the number masked
      expect(t.logText()).toContain("60200");
      expect(t.logText()).not.toContain(phone);
    });

    it("the sender's own limit on the number (60203) is 429 rate_limited { otpLimit: \"sender\" }", async () => {
      otp.failSendWith = "too_many";
      const { res } = await ask(freshPhone());
      expect(res.status).toBe(429);
      expect(res.error).toMatchObject({ code: "rate_limited", details: { otpLimit: "sender" } });
      expect(res.error?.retryAfter).toBe(600);
    });

    it("a blocked number or country (60605 / 60410) is 403 otp_number_blocked", async () => {
      otp.failSendWith = "blocked";
      const { res } = await ask(freshPhone());
      expect(res.status).toBe(403);
      expect(res.error?.code).toBe("otp_number_blocked");
    });

    it("a sender that fails is 503 otp_failed, asked once and not again; the member asks again", async () => {
      const phone = freshPhone();
      otp.failSendWith = "failed";
      const { res } = await ask(phone);
      expect(res.status).toBe(503);
      expect(res.error?.code).toBe("otp_failed");
      expect(otp.sent).toHaveLength(0);
      expect((await requests(phone))[0]?.status).toBe("failed");
      // the failed one counts for the pause between two codes: paying twice for one failure is what the pause is for
      expect((await ask(phone)).res.error?.details).toEqual({ otpLimit: "resend" });
      t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
      const { res: again, code } = await ask(phone);
      expect(again.status).toBe(200);
      expect(code).toMatch(/^\d{6}$/);
    });
  });

  it("is 503 login_code_unavailable without a sender: nobody gets in", async () => {
    const bare = await createTestApp({ database: t.database, otp: null });
    try {
      const res = await bare.client().post("/auth/code", { phone: freshPhone(), country: "CO" });
      expect(res.status).toBe(503);
      expect(res.error?.code).toBe("login_code_unavailable");
      expect((await bare.client().post("/auth/code/login", { phone: freshPhone(), code: "123456" })).error?.code).toBe("login_code_unavailable");
      expect(await bare.db.selectFrom("otp_requests").select("id").execute()).toEqual(await t.db.selectFrom("otp_requests").select("id").execute());
    } finally {
      await bare.close();
    }
  });

  describe("the human check (Turnstile)", () => {
    it("with the keys set, a code needs a token the verifier accepts; without one nothing is counted or sent", async () => {
      const turnstile = fakeTurnstile(true);
      const guarded = await createTestApp({ database: t.database, otp, turnstile });
      try {
        const phone = freshPhone();
        const missing = await guarded.client().post("/auth/code", { phone, country: "CO" });
        expect(missing.status).toBe(403);
        expect(missing.error?.code).toBe("captcha_failed");
        turnstile.verdict = false;
        const refused = await guarded.client().post("/auth/code", { phone, country: "CO", turnstileToken: "bot-token" });
        expect(refused.status).toBe(403);
        expect(refused.error?.code).toBe("captcha_failed");
        expect(otp.sent).toHaveLength(0);
        expect(await requests(phone)).toHaveLength(0);
        turnstile.verdict = true;
        const ok = await guarded.client().post<LoginCodeResponse>("/auth/code", { phone, country: "CO", turnstileToken: "human-token" });
        expect(ok.status).toBe(200);
        expect(turnstile.seen).toEqual(["bot-token", "human-token"]);
        expect(otp.sent).toHaveLength(1);
        // the check is at the door only: a signed-in member changing their number is not asked again
        const { browser } = await signUpByPhone(t, otp);
        expect((await browser.post("/me/contacts/phone/code", { phone: freshPhone(), country: "CO" })).status).toBe(200);
      } finally {
        await guarded.close();
      }
    });

    it("without the keys there is no check, and the app is told so", async () => {
      const config = await t.client().get<{ otp: { turnstileSiteKey: string | null } }>("/config");
      expect(config.body.otp.turnstileSiteKey).toBeNull();
      expect((await t.client().post("/auth/code", { phone: freshPhone(), country: "CO", turnstileToken: "ignored" })).status).toBe(200);
    });
  });
});

describe("POST /auth/code/login", () => {
  it("the right code for a number with an account signs in on this phone and marks the number verified", async () => {
    const { phone, member } = await signUpByPhone(t, otp);
    await t.db.updateTable("member_contacts").set({ verified_at: null }).where("member_id", "=", member.id).execute();
    t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
    const { code } = await ask(phone);
    const browser = t.client();
    // the number as the app sends it back (E.164), the code with the space people type in the middle
    const res = await browser.post<LoginWithCodeResponse>("/auth/code/login", { phone, code: `${code!.slice(0, 3)} ${code!.slice(3)}` });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("signed_in");
    if (res.body.outcome !== "signed_in") throw new Error("unreachable");
    expect(res.body.member.id).toBe(member.id);
    expect(res.body.member.contacts).toEqual([expect.objectContaining({ kind: "phone", masked: `•••• ${phone.slice(-4)}`, verified: true })]);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.id).toBe(member.id);
    // spent: the same code again finds no open verification
    const again = await t.client().post("/auth/code/login", { phone, code });
    expect(again.status).toBe(410);
    expect(again.error?.code).toBe("login_code_expired");
    const login = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.login").where("actor_id", "=", member.id).execute();
    expect(login.at(-1)?.details).toEqual({ method: "code", door: "phone" });
    const verified = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.phone_verified").where("target_id", "=", member.id).orderBy("id", "desc").execute();
    expect(verified[0]?.details).toMatchObject({ via: "login" });
  });

  it("the right code for a number nobody has is no session: a proof for the sign-up, ten minutes, once", async () => {
    const phone = freshPhone();
    const { code, browser } = await ask(phone);
    const res = await browser.post<LoginWithCodeResponse>("/auth/code/login", { phone, code, country: "CO" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ outcome: "new_phone", phone: e164(phone), phoneProof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), expiresAt: expect.any(String) });
    if (res.body.outcome !== "new_phone") throw new Error("unreachable");
    expect(Math.abs(Date.parse(res.body.expiresAt) - (t.clock.now().getTime() + LOGIN_CODE_MINUTES * 60_000))).toBeLessThan(5_000);
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect((await browser.get("/me")).status).toBe(401);
    // the row holds the proof's hash, for this number, unused
    const proofs = await t.db.selectFrom("phone_proofs").selectAll().where("phone_hmac", "=", phoneHmac(t.env.cedulaHmacKey, e164(phone))).execute();
    expect(proofs).toHaveLength(1);
    expect(proofs[0]).toMatchObject({ used_at: null, member_id: null });
    expect(proofs[0]!.token_hash.toString("base64url")).not.toBe(res.body.phoneProof);
    expect(t.logText()).not.toContain(res.body.phoneProof);
    expect(t.logText()).not.toContain(phone);
  });

  it("a wrong code is 400 login_code_invalid: no session, no proof, and the refusal is on file", async () => {
    const { phone } = await signUpByPhone(t, otp);
    t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
    const { code } = await ask(phone);
    const wrong = code === "000000" ? "111111" : "000000";
    const browser = t.client();
    const res = await browser.post("/auth/code/login", { phone, code: wrong });
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe("login_code_invalid");
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect((await browser.get("/me")).status).toBe(401);
    expect(await t.db.selectFrom("phone_proofs").select("id").where("phone_hmac", "=", phoneHmac(t.env.cedulaHmacKey, e164(phone))).where("used_at", "is", null).execute()).toHaveLength(0);
    const failed = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.login_failed").orderBy("id", "desc").limit(1).execute();
    expect(failed[0]?.details).toEqual({ method: "code", door: "phone" });
    expect(JSON.stringify(failed)).not.toContain(phone);
    // the right one still opens: a wrong guess does not spend the code
    expect((await browser.post<LoginWithCodeResponse>("/auth/code/login", { phone, code })).body.outcome).toBe("signed_in");
  });

  it("a code that expired, or was already used, is 410 login_code_expired", async () => {
    const phone = freshPhone();
    const { code } = await ask(phone);
    // the sender forgot it: Verify answers 404 when nothing is open for the number
    otp.open.delete(e164(phone));
    const res = await t.client().post("/auth/code/login", { phone, code });
    expect(res.status).toBe(410);
    expect(res.error?.code).toBe("login_code_expired");
    // a number that never asked
    const never = await t.client().post("/auth/code/login", { phone: freshPhone(), code: "123456" });
    expect(never.status).toBe(410);
    expect(never.error?.code).toBe("login_code_expired");
  });

  it("when the sender stops taking guesses (60202) the answer is 429 rate_limited { otpLimit: \"sender\" }", async () => {
    const phone = freshPhone();
    const { code } = await ask(phone);
    otp.forceCheck = "too_many";
    const res = await t.client().post("/auth/code/login", { phone, code });
    expect(res.status).toBe(429);
    expect(res.error).toMatchObject({ code: "rate_limited", details: { otpLimit: "sender" } });
    expect(res.error?.retryAfter).toBe(300);
  });

  it("a sender that fails approves nothing: 503 otp_failed, no session, no proof", async () => {
    const { phone } = await signUpByPhone(t, otp);
    t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
    const { code } = await ask(phone);
    otp.forceCheck = "throw";
    const browser = t.client();
    const res = await browser.post("/auth/code/login", { phone, code });
    expect(res.status).toBe(503);
    expect(res.error?.code).toBe("otp_failed");
    expect((await browser.get("/me")).status).toBe(401);
    expect(await t.db.selectFrom("phone_proofs").select("id").where("phone_hmac", "=", phoneHmac(t.env.cedulaHmacKey, e164(phone))).where("used_at", "is", null).execute()).toHaveLength(0);
  });

  it("slows the guesses at a number like the guesses at a password", async () => {
    const phone = freshPhone();
    const { code } = await ask(phone);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let index = 0; index < THROTTLE_FREE_FAILURES; index += 1) {
      expect((await t.client().post("/auth/code/login", { phone, code: wrong }, { ip: "203.0.113.60" })).status, `guess ${index + 1}`).toBe(400);
    }
    // one more wrong guess is still judged, and the next must wait
    expect((await t.client().post("/auth/code/login", { phone, code: wrong }, { ip: "203.0.113.60" })).status).toBe(400);
    const slowed = await t.client().post("/auth/code/login", { phone, code, country: "CO" }, { ip: "203.0.113.60" });
    expect(slowed.status).toBe(429);
    expect(slowed.error?.code).toBe("rate_limited");
    // the sender was not even asked: the gate is before it
    expect(otp.open.get(e164(phone))?.attempts).toBe(THROTTLE_FREE_FAILURES + 1);
    t.clock.advance(60_000);
    expect((await t.client().post<LoginWithCodeResponse>("/auth/code/login", { phone, code }, { ip: "203.0.113.60" })).body.outcome).toBe("new_phone");
  });

  it("a suspended account is told so only after the code: no session", async () => {
    const { phone, member } = await signUpByPhone(t, otp);
    await t.db.updateTable("members").set({ status: "suspended" }).where("id", "=", member.id).execute();
    t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
    const { code } = await ask(phone);
    const wrong = code === "000000" ? "111111" : "000000";
    expect((await t.client().post("/auth/code/login", { phone, code: wrong })).error?.code).toBe("login_code_invalid");
    const browser = t.client();
    const res = await browser.post("/auth/code/login", { phone, code });
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("account_suspended");
    expect((await browser.get("/me")).status).toBe(401);
  });

  it("the number of a deleted account is free: the code earns a proof, and the old account stays gone", async () => {
    const { phone, member } = await signUpByPhone(t, otp);
    await t.db.updateTable("member_contacts").set({ removed_at: t.clock.now() }).where("member_id", "=", member.id).execute();
    await t.db.updateTable("members").set({ status: "deleted", deleted_at: t.clock.now(), name: null }).where("id", "=", member.id).execute();
    t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
    const outcome = await passTheDoor(t, otp, t.client(), phone);
    expect(outcome.outcome).toBe("new_phone");
  });

  it("an account made at the counter with a cedula that later added its phone signs in by code too", async () => {
    const member = await makeMember(t);
    const phone = freshPhone();
    await makeContact(t, member.row.id, { kind: "phone", value: e164(phone) });
    const outcome = await passTheDoor(t, otp, t.client(), phone);
    expect(outcome.outcome).toBe("signed_in");
    if (outcome.outcome === "signed_in") expect(outcome.member.id).toBe(member.row.id);
  });

  it("refuses a malformed request before asking anybody", async () => {
    expect((await t.client().post("/auth/code/login", { phone: freshPhone() })).error).toMatchObject({ code: "validation_failed", fields: { code: "required" } });
    expect((await t.client().post("/auth/code/login", { phone: "12", code: "123456" })).error).toMatchObject({ code: "validation_failed", fields: { phone: "invalid" } });
    expect((await t.client().post("/auth/code/login", { phone: freshPhone(), code: "1".repeat(17) })).error).toMatchObject({ code: "validation_failed", fields: { code: expect.any(String) } });
    expect((await t.client().post("/auth/code/login", { phone: freshPhone(), code: "123456", cerezas: 1 })).error).toMatchObject({ code: "validation_failed", fields: { cerezas: "unknown" } });
  });
});

describe("the doors that are closed (29-Dec)", () => {
  it("a password sign-in, a reset code and a sign-up without the door are not routes any more", async () => {
    const member = await makeMember(t);
    const login = await t.client().post("/auth/login", { cedula: member.cedula, password: member.password });
    expect(login.status).toBe(404);
    expect(login.error?.code).toBe("not_found");
    const reset = await t.client().post("/auth/password-reset/consume", { cedula: member.cedula, code: "AAAAAAAA", newPassword: "una clave nueva y larga 88" });
    expect(reset.status).toBe(404);
    // the sign-up form of the old door, with a cedula and a password, is refused before anything is read
    const old = await t.client().post("/auth/signup", {
      name: "Laura Gómez",
      cedula: member.cedula,
      password: member.password,
      policyVersion: "test-1",
      consents: { adult: true, data_treatment: true, terms: true },
    });
    expect(old.status).toBe(400);
    expect(old.error).toMatchObject({ code: "validation_failed", fields: { phone: "required", phoneProof: "required", cedula: "unknown", password: "unknown" } });
    // the member of the old door still exists and still has no way in but a phone
    expect(await t.db.selectFrom("sessions").select("id").where("member_id", "=", member.row.id).execute()).toEqual([]);
  });
});
