import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AddContactResponse, ConfigResponse, LoginCodeResponse, LoginWithCodeResponse, MemberSessionResponse } from "@/src/contract/api";
import { OTP_RESEND_SECONDS } from "@/src/data/rules";

import { emailHmac } from "../../src/lib/phone";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeMember, makePolicy, memberClient, setFlag } from "../helpers/factories";
import { fakeOtp, signUpByPhone, type FakeOtp } from "../helpers/otp";

/**
 * The second door (29-Dec, Santiago): a code to an email the account VERIFIED signs the member in,
 * while `LOGIN_CODE_EMAIL=on`. Accounts are still made with the mobile; an email joins one only with
 * its code (`test/me/contacts.test.ts` covers the joining). The sender is the same fake as at the door.
 */

let t: TestApp;
let otp: FakeOtp;
let emailCounter = 0;

beforeAll(async () => {
  otp = fakeOtp();
  t = await createTestApp({ otp, env: { LOGIN_CODE_EMAIL: "on" } });
  await makePolicy(t, "test-1");
  await setFlag(t, "invite_required", false);
});

afterAll(() => t.close());

beforeEach(() => {
  t.clock.reset();
  otp.reset();
  t.ctx.ipLimiter.reset();
});

function freshEmail(): string {
  emailCounter += 1;
  return `puerta${emailCounter}@example.com`;
}

/** An account made through the door, with this email verified on it. */
async function memberWithEmail(email = freshEmail()) {
  const { phone, member, browser } = await signUpByPhone(t, otp);
  const asked = await browser.post<LoginCodeResponse>("/me/contacts/email/code", { email });
  expect(asked.status, asked.error?.code).toBe(200);
  const added = await browser.post<AddContactResponse>("/me/contacts", { kind: "email", value: email, code: otp.codeFor(email) });
  expect(added.status, added.error?.code).toBe(201);
  // the pause between two codes to the same address has passed
  t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
  return { phone, member, browser, email };
}

async function askByEmail(email: string, browser: TestClient = t.client()) {
  const res = await browser.post<LoginCodeResponse>("/auth/code", { email });
  return { res, browser };
}

describe("POST /auth/code with an email", () => {
  it("sends a code to the email, lower case, counts it as an email request, and says so without naming the address", async () => {
    const { email } = await memberWithEmail();
    const { res } = await askByEmail(`  ${email.toUpperCase()} `);
    expect(res.status, res.error?.code).toBe(200);
    expect(res.body).toEqual({ kind: "email", email, sentTo: `${email[0]}•••${email.slice(email.indexOf("@"))}`, channel: "email", expiresAt: expect.any(String), resendAfter: OTP_RESEND_SECONDS });
    expect(res.body).not.toHaveProperty("phone");
    expect(otp.sent.at(-1)).toEqual({ to: email, kind: "email", locale: "es", code: expect.stringMatching(/^\d{6}$/) });

    const rows = await t.db.selectFrom("otp_requests").selectAll().where("contact_hmac", "=", emailHmac(t.env.cedulaHmacKey, email)).orderBy("created_at").execute();
    expect(rows.at(-1)).toMatchObject({ kind: "email", contact_last4: null, country: null, purpose: "login", channel: "email", status: "sent" });
    expect(rows.at(-1)?.member_id).not.toBeNull();
    // neither the address nor the code reaches the logs or the audit log
    const logs = t.logText();
    expect(logs).not.toContain(email);
    expect(logs).not.toContain(otp.sent.at(-1)!.code);
    expect(JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute())).not.toContain(email);
  });

  it("answers the same whether or not the email has an account: nothing to learn from an address", async () => {
    const { email } = await memberWithEmail();
    const known = await askByEmail(email);
    const stranger = await askByEmail(freshEmail());
    expect(known.res.status).toBe(200);
    expect(stranger.res.status).toBe(200);
    expect(Object.keys(known.res.body).sort()).toEqual(Object.keys(stranger.res.body).sort());
    expect(known.res.body.channel).toBe(stranger.res.body.channel);
  });

  it("refuses what is not an email, and a request with both a phone and an email, or neither", async () => {
    for (const email of ["laura", "laura@", "@example.com", "a@b", "dos @example.com", "+573001234567"]) {
      const res = await t.client().post("/auth/code", { email });
      expect(res.status, email).toBe(400);
      expect(res.error, email).toMatchObject({ code: "validation_failed", fields: { email: "invalid" } });
    }
    expect((await t.client().post("/auth/code", { phone: "3001234567", email: "laura@example.com" })).error).toMatchObject({ code: "validation_failed", fields: { phone: "invalid" } });
    expect((await t.client().post("/auth/code", {})).error).toMatchObject({ code: "validation_failed", fields: { phone: "invalid" } });
    expect((await t.client().post("/auth/code/login", { code: "123456" })).error).toMatchObject({ code: "validation_failed", fields: { phone: "invalid" } });
    expect(otp.sent).toHaveLength(0);
  });

  it("counts the email like a number: a second code within the pause is 429 resend", async () => {
    const email = freshEmail();
    expect((await askByEmail(email)).res.status).toBe(200);
    const again = await askByEmail(email);
    expect(again.res.status).toBe(429);
    expect(again.res.error).toMatchObject({ code: "rate_limited", details: { otpLimit: "resend" } });
  });
});

describe("POST /auth/code/login with an email", () => {
  it("the right code to a VERIFIED email signs that account in on this browser", async () => {
    const { email, member } = await memberWithEmail();
    const { browser } = await askByEmail(email);
    const entered = await browser.post<LoginWithCodeResponse>("/auth/code/login", { email: email.toUpperCase(), code: otp.codeFor(email) });
    expect(entered.status, entered.error?.code).toBe(200);
    expect(entered.body.outcome).toBe("signed_in");
    if (entered.body.outcome !== "signed_in") throw new Error("not signed in");
    expect(entered.body.member.id).toBe(member.id);
    const me = await browser.get<MemberSessionResponse>("/me");
    expect(me.status).toBe(200);
    expect(me.body.member.id).toBe(member.id);
    const login = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.login").where("actor_id", "=", member.id).orderBy("id", "desc").limit(1).execute();
    expect(login[0]?.details).toEqual({ method: "code", door: "email" });
    // a second use of the same code is nothing: spent
    expect((await t.client().post("/auth/code/login", { email, code: otp.codeFor(email) })).error?.code).toBe("login_code_expired");
  });

  it("the right code to an email nobody verified opens nothing: unknown_email, no proof, no session", async () => {
    // an email saved unverified before 29-Dec is not a door either
    const member = await makeMember(t);
    const old = "antigua@example.com";
    await t.db.insertInto("member_contacts").values({ member_id: member.row.id, kind: "email", value: old }).execute();
    const proofsBefore = (await t.db.selectFrom("phone_proofs").select("id").execute()).length;
    for (const email of [freshEmail(), old]) {
      const { browser } = await askByEmail(email);
      const entered = await browser.post<LoginWithCodeResponse>("/auth/code/login", { email, code: otp.codeFor(email) });
      expect(entered.status, email).toBe(200);
      expect(entered.body).toEqual({ outcome: "unknown_email", email });
      expect((await browser.get("/me")).status, email).toBe(401);
    }
    expect(await t.db.selectFrom("phone_proofs").select("id").execute()).toHaveLength(proofsBefore);
  });

  it("a wrong code is 400 login_code_invalid and leaves a login_failed line that names the door, never the address", async () => {
    const { email } = await memberWithEmail();
    const { browser } = await askByEmail(email);
    const code = otp.codeFor(email);
    const wrong = await browser.post("/auth/code/login", { email, code: code === "000000" ? "111111" : "000000" });
    expect(wrong.status).toBe(400);
    expect(wrong.error?.code).toBe("login_code_invalid");
    const failed = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.login_failed").orderBy("id", "desc").limit(1).execute();
    expect(failed[0]?.details).toEqual({ method: "code", door: "email" });
    expect(JSON.stringify(failed)).not.toContain(email);
    expect((await browser.get("/me")).status).toBe(401);
  });

  it("the email of a removed contact, or of a suspended account, does not open it", async () => {
    const { email, member, browser } = await memberWithEmail();
    const contact = (await browser.get<MemberSessionResponse>("/me")).body.member.contacts.find((entry) => entry.kind === "email")!;
    expect((await browser.delete(`/me/contacts/${contact.id}`)).status).toBe(204);
    const gone = await askByEmail(email);
    const outcome = await gone.browser.post<LoginWithCodeResponse>("/auth/code/login", { email, code: otp.codeFor(email) });
    expect(outcome.body).toEqual({ outcome: "unknown_email", email });

    const other = await memberWithEmail();
    await t.db.updateTable("members").set({ status: "suspended" }).where("id", "=", other.member.id).execute();
    const asked = await askByEmail(other.email);
    const refused = await asked.browser.post("/auth/code/login", { email: other.email, code: otp.codeFor(other.email) });
    expect(refused.status).toBe(403);
    expect(refused.error?.code).toBe("account_suspended");
    void member;
  });
});

describe("the email door is off (LOGIN_CODE_EMAIL unset)", () => {
  let closed: TestApp;
  let closedOtp: FakeOtp;

  beforeAll(async () => {
    closedOtp = fakeOtp();
    closed = await createTestApp({ otp: closedOtp });
    await makePolicy(closed, "test-1");
  });

  afterAll(() => closed.close());

  it("the config says so, a code to an email is 503 login_code_unavailable, and the mobile still works", async () => {
    const config = await closed.client().get<ConfigResponse>("/config");
    expect(config.body.otp).toMatchObject({ available: true, emailDoor: false });
    expect((await t.client().get<ConfigResponse>("/config")).body.otp.emailDoor).toBe(true);

    const res = await closed.client().post("/auth/code", { email: "laura@example.com" });
    expect(res.status).toBe(503);
    expect(res.error?.code).toBe("login_code_unavailable");
    expect((await closed.client().post("/auth/code/login", { email: "laura@example.com", code: "123456" })).status).toBe(503);
    expect(closedOtp.sent).toHaveLength(0);

    const member = await makeMember(closed);
    const browser = await memberClient(closed, member.row.id);
    expect((await browser.post("/me/contacts/email/code", { email: "laura@example.com" })).status).toBe(503);
    expect((await browser.post("/me/contacts", { kind: "email", value: "laura@example.com", code: "123456" })).status).toBe(503);
    expect((await closed.client().post("/auth/code", { phone: "3001234567", country: "CO" })).status).toBe(200);
  });
});
