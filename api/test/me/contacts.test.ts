import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AddContactResponse, LoginCodeResponse, MemberSessionResponse } from "@/src/contract/api";
import { OTP_RESEND_SECONDS, PHONE_CHANGE_FRESH_MINUTES } from "@/src/data/rules";

import { normaliseContact } from "../../src/modules/me/contacts";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeMember, makePolicy, memberClient, setFlag } from "../helpers/factories";
import { e164, fakeOtp, freshPhone, signUpByPhone, type FakeOtp } from "../helpers/otp";

/**
 * The member's contacts. Since 29-Dec a phone is the door of every account, so it changes hands
 * only with the code the NEW number just received: `POST /me/contacts/phone/code`, then
 * `POST /me/contacts { kind: "phone", value, code }`, and only from a FRESH session: opened, or
 * re-confirmed with a code to the number on file (`POST /me/reauth/code`, `POST /me/reauth`),
 * less than `PHONE_CHANGE_FRESH_MINUTES` ago. An email (29-Dec, the second door) joins the same
 * way: `POST /me/contacts/email/code`, then `POST /me/contacts { kind: "email", value, code }`.
 */

let t: TestApp;
let otp: FakeOtp;

beforeAll(async () => {
  otp = fakeOtp();
  t = await createTestApp({ otp, env: { LOGIN_CODE_EMAIL: "on" } });
});

afterAll(() => t.close());

beforeEach(() => {
  t.clock.reset();
  otp.reset();
});

async function liveContacts(memberId: string) {
  return t.db.selectFrom("member_contacts").selectAll().where("member_id", "=", memberId).where("removed_at", "is", null).orderBy("kind", "desc").execute();
}

/** A code to the new number, from the member's own browser; returns what the sender received. */
async function codeFor(browser: TestClient, phone: string, extra: Record<string, unknown> = {}) {
  const res = await browser.post<LoginCodeResponse>("/me/contacts/phone/code", { phone, ...extra });
  expect(res.status, `code for ${phone}: ${res.error?.code ?? ""}`).toBe(200);
  return { res, code: otp.codeFor(res.body.phone!) };
}

/** The whole change of number: code asked, code typed. */
async function addPhone(browser: TestClient, phone: string) {
  const { code } = await codeFor(browser, phone);
  return browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: phone, code });
}

/** 29-Dec: a code to an email, from the member's own browser; returns what the sender received. */
async function emailCodeFor(browser: TestClient, email: string) {
  const res = await browser.post<LoginCodeResponse>("/me/contacts/email/code", { email });
  expect(res.status, `code for ${email}: ${res.error?.code ?? ""}`).toBe(200);
  return { res, code: otp.codeFor(res.body.email!) };
}

/** The whole addition of an email: code asked, code typed. */
async function addEmail(browser: TestClient, email: string) {
  const { code } = await emailCodeFor(browser, email);
  return browser.post<AddContactResponse>("/me/contacts", { kind: "email", value: email, code });
}

describe("POST /me/contacts/phone/code", () => {
  it("sends a code to the new number for the signed-in member, counted like one at the door", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const phone = freshPhone();
    const { res } = await codeFor(browser, `${phone.slice(0, 3)} ${phone.slice(3)}`);
    expect(res.body).toMatchObject({ phone: e164(phone), sentTo: `•••• ${phone.slice(-4)}`, channel: "sms", resendAfter: OTP_RESEND_SECONDS });
    expect(otp.sent).toEqual([{ to: e164(phone), kind: "phone", locale: "es", code: expect.stringMatching(/^\d{6}$/) }]);
    const row = await t.db.selectFrom("otp_requests").selectAll().where("contact_last4", "=", phone.slice(-4)).orderBy("created_at", "desc").executeTakeFirstOrThrow();
    expect(row).toMatchObject({ purpose: "contact", member_id: member.row.id, status: "sent" });
    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.login_code_sent").where("target_id", "=", member.row.id).execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_id: member.row.id });
    expect(audit[0]?.details).toEqual({ otpRequestId: row.id, channel: "sms", purpose: "contact" });
    // the pause between two codes holds here too
    const again = await browser.post("/me/contacts/phone/code", { phone });
    expect(again.status).toBe(429);
    expect(again.error?.details).toEqual({ otpLimit: "resend" });
    expect(t.logText()).not.toContain(phone);
    expect(t.logText()).not.toContain(otp.sent[0]!.code);
  });

  it("speaks the member's language unless the request says otherwise", async () => {
    const member = await makeMember(t);
    await t.db.updateTable("members").set({ locale: "en" }).where("id", "=", member.row.id).execute();
    const browser = await memberClient(t, member.row.id);
    await codeFor(browser, freshPhone());
    expect(otp.sent.at(-1)?.locale).toBe("en");
    await codeFor(browser, freshPhone(), { locale: "es" });
    expect(otp.sent.at(-1)?.locale).toBe("es");
  });

  it("refuses what cannot be a mobile, a country the house does not send to, and a stranger", async () => {
    const browser = await memberClient(t, (await makeMember(t)).row.id);
    expect((await browser.post("/me/contacts/phone/code", { phone: "12345" })).error).toMatchObject({ code: "validation_failed", fields: { phone: "invalid" } });
    expect((await browser.post("/me/contacts/phone/code", { phone: "+52 55 1234 5678" })).error).toMatchObject({ code: "otp_country_not_allowed", details: { country: "MX" } });
    expect((await browser.post("/me/contacts/phone/code", { phone: freshPhone(), turnstileToken: "x" })).error?.code).toBe("validation_failed");
    expect((await t.client().post("/me/contacts/phone/code", { phone: freshPhone() })).status).toBe(401);
    expect(otp.sent).toHaveLength(0);
  });
});

describe("POST /me/contacts", () => {
  it("stores a phone that proved itself with the code: verified, and only ever shown masked", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.nudges).toContain("add_contact");
    const phone = freshPhone();
    const { code } = await codeFor(browser, phone);

    const res = await browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: `+57 ${phone.slice(0, 3)} ${phone.slice(3, 6)}-${phone.slice(6)}`, code: `${code.slice(0, 3)} ${code.slice(3)}` });
    expect(res.status).toBe(201);
    expect(res.body.contact).toMatchObject({ kind: "phone", masked: `•••• ${phone.slice(-4)}`, verified: true });
    expect(res.body.contact.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.member.contacts).toEqual([res.body.contact]);
    expect(res.body.member.nudges).not.toContain("add_contact");
    expect(res.text).not.toContain(phone);

    const rows = await liveContacts(member.row.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "phone", value: e164(phone) });
    expect(rows[0]?.verified_at).not.toBeNull();

    const added = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.contact_added").where("target_id", "=", member.row.id).execute();
    expect(added).toHaveLength(1);
    expect(added[0]?.details).toEqual({ kind: "phone", contactId: res.body.contact.id, replacedContactId: null, verified: true });
    const verified = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.phone_verified").where("target_id", "=", member.row.id).execute();
    expect(verified).toHaveLength(1);
    expect(verified[0]?.details).toEqual({ contactId: res.body.contact.id, via: "contact" });
    // the code is spent: the same number and code again is 410
    expect((await browser.post("/me/contacts", { kind: "phone", value: phone, code })).error?.code).toBe("login_code_expired");
  });

  it("a wrong code stores nothing (400 login_code_invalid); the sender failing stores nothing (503)", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const phone = freshPhone();
    const { code } = await codeFor(browser, phone);
    const wrong = await browser.post("/me/contacts", { kind: "phone", value: phone, code: code === "000000" ? "111111" : "000000" });
    expect(wrong.status).toBe(400);
    expect(wrong.error?.code).toBe("login_code_invalid");
    otp.forceCheck = "throw";
    const down = await browser.post("/me/contacts", { kind: "phone", value: phone, code });
    expect(down.status).toBe(503);
    expect(down.error?.code).toBe("otp_failed");
    otp.forceCheck = null;
    expect(await liveContacts(member.row.id)).toHaveLength(0);
    // a phone without a code is not a request the contract has
    const noCode = await browser.post("/me/contacts", { kind: "phone", value: phone });
    expect(noCode.error).toMatchObject({ code: "validation_failed", fields: { code: "required" } });
    // the right one, then
    expect((await browser.post("/me/contacts", { kind: "phone", value: phone, code })).status).toBe(201);
  });

  it("the code must be for the number sent: a code for another number is refused", async () => {
    const browser = await memberClient(t, (await makeMember(t)).row.id);
    const first = freshPhone();
    const second = freshPhone();
    const { code } = await codeFor(browser, first);
    const res = await browser.post("/me/contacts", { kind: "phone", value: second, code });
    // the sender has nothing open for the second number
    expect(res.status).toBe(410);
    expect(res.error?.code).toBe("login_code_expired");
  });

  it("29-Dec: stores an email in lower case, verified by the code sent to it, and masks it", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const asked = await browser.post<LoginCodeResponse>("/me/contacts/email/code", { email: "  Santiago.Privado@Gmail.com " });
    expect(asked.status, asked.error?.code).toBe(200);
    expect(asked.body).toEqual({ kind: "email", email: "santiago.privado@gmail.com", sentTo: "s•••@gmail.com", channel: "email", expiresAt: expect.any(String), resendAfter: OTP_RESEND_SECONDS });
    expect(otp.sent).toEqual([{ to: "santiago.privado@gmail.com", kind: "email", locale: "es", code: expect.stringMatching(/^\d{6}$/) }]);
    const row = await t.db.selectFrom("otp_requests").selectAll().where("member_id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ kind: "email", contact_last4: null, country: null, purpose: "contact", channel: "email", status: "sent" });

    // without the code nothing is stored
    expect((await browser.post("/me/contacts", { kind: "email", value: "santiago.privado@gmail.com" })).error).toMatchObject({ code: "validation_failed", fields: { code: "required" } });
    expect(await liveContacts(member.row.id)).toHaveLength(0);

    const res = await browser.post<AddContactResponse>("/me/contacts", { kind: "email", value: "Santiago.Privado@gmail.com", code: otp.codeFor("santiago.privado@gmail.com") });
    expect(res.status, res.error?.code).toBe(201);
    expect(res.body.contact).toMatchObject({ kind: "email", masked: "s•••@gmail.com", verified: true });
    expect((await liveContacts(member.row.id))[0]?.value).toBe("santiago.privado@gmail.com");
    expect(res.text.toLowerCase()).not.toContain("santiago.privado");
    const verified = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.email_verified").where("target_id", "=", member.row.id).execute();
    expect(verified.map((entry) => entry.details)).toEqual([{ contactId: res.body.contact.id, via: "contact" }]);
    expect(t.logText().toLowerCase()).not.toContain("santiago.privado");
  });

  it("29-Dec: an email saved unverified before becomes verified with its code and stays the same contact; another account's verified email is 409 email_taken", async () => {
    const member = await makeMember(t);
    const old = await t.db.insertInto("member_contacts").values({ member_id: member.row.id, kind: "email", value: "vieja@example.com" }).returningAll().executeTakeFirstOrThrow();
    const browser = await memberClient(t, member.row.id);
    const res = await addEmail(browser, "Vieja@example.com");
    expect(res.status, res.error?.code).toBe(201);
    expect(res.body.contact).toMatchObject({ id: old.id, verified: true });

    const other = await makeMember(t);
    const otherBrowser = await memberClient(t, other.row.id);
    t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
    const taken = await addEmail(otherBrowser, "vieja@example.com");
    expect(taken.status).toBe(409);
    expect(taken.error?.code).toBe("email_taken");
    expect(await liveContacts(other.row.id)).toHaveLength(0);
    // an unverified copy on another account never blocks the owner: only verified emails are counted
    await t.db.insertInto("member_contacts").values({ member_id: other.row.id, kind: "email", value: "vieja@example.com" }).execute();
    t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
    expect((await addEmail(otherBrowser, "vieja@example.com")).error?.code).toBe("email_taken");
  });

  it("keeps one of each kind: a new phone replaces the previous, which stays on file as removed", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const one = freshPhone();
    const two = freshPhone();
    const first = await addPhone(browser, one);
    expect((await addEmail(browser, "uno@example.com")).status).toBe(201);
    const second = await addPhone(browser, two);
    expect(second.status).toBe(201);
    expect(second.body.contact.id).not.toBe(first.body.contact.id);
    // phone first, then email
    expect(second.body.member.contacts.map((contact) => contact.masked)).toEqual([`•••• ${two.slice(-4)}`, "u•••@example.com"]);

    const all = await t.db.selectFrom("member_contacts").selectAll().where("member_id", "=", member.row.id).execute();
    expect(all).toHaveLength(3);
    expect(all.find((row) => row.id === first.body.contact.id)?.removed_at).not.toBeNull();
    expect((await liveContacts(member.row.id)).map((row) => row.value)).toEqual([e164(two), "uno@example.com"]);

    const audit = await t.db.selectFrom("audit_log").select("details").where("action", "=", "member.contact_added").where("target_id", "=", member.row.id).orderBy("id").execute();
    expect(audit.at(-1)?.details).toMatchObject({ kind: "phone", replacedContactId: first.body.contact.id, verified: true });
  });

  it("the same number again, with a new code, is the same contact: nothing is replaced", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const phone = freshPhone();
    const first = await addPhone(browser, phone);
    t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
    const { code } = await codeFor(browser, phone);
    const again = await browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: `${phone.slice(0, 3)} ${phone.slice(3, 6)} ${phone.slice(6)}`, code });
    expect(again.status).toBe(201);
    expect(again.body.contact.id).toBe(first.body.contact.id);
    expect(await t.db.selectFrom("member_contacts").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(1);
  });

  it("a number on file unverified (before 29-Dec) becomes verified with its code, and stays the same contact", async () => {
    const member = await makeMember(t);
    const phone = freshPhone();
    const old = await t.db.insertInto("member_contacts").values({ member_id: member.row.id, kind: "phone", value: e164(phone) }).returningAll().executeTakeFirstOrThrow();
    const browser = await memberClient(t, member.row.id);
    const res = await addPhone(browser, phone);
    expect(res.status).toBe(201);
    expect(res.body.contact).toMatchObject({ id: old.id, verified: true });
    const row = await t.db.selectFrom("member_contacts").selectAll().where("id", "=", old.id).executeTakeFirstOrThrow();
    expect(row.verified_at).not.toBeNull();
    const verified = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.phone_verified").where("target_id", "=", member.row.id).execute();
    expect(verified.map((entry) => entry.details)).toEqual([{ contactId: old.id, via: "contact" }]);
  });

  it("refuses what is not a phone or an email", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const bad: [string, string][] = [
      ["phone", "12345"],
      ["phone", "+0573001234567"],
      ["phone", "tres cero cero"],
      ["phone", "laura@example.com"],
      ["email", "sin-arroba.example.com"],
      ["email", "a@b"],
      ["email", "dos @example.com"],
      ["email", "+573001234567"],
    ];
    for (const [kind, value] of bad) {
      const res = await browser.post("/me/contacts", { kind, value, code: "123456" });
      expect(res.status, value).toBe(400);
      expect(res.error, value).toMatchObject({ code: "validation_failed", fields: { value: "invalid" } });
    }
    expect((await browser.post("/me/contacts/email/code", { email: "a@b" })).error).toMatchObject({ code: "validation_failed", fields: { email: "invalid" } });
    expect((await browser.post("/me/contacts", { kind: "fax", value: "+573001234567" })).error).toMatchObject({ code: "validation_failed", fields: { kind: "invalid" } });
    expect((await browser.post("/me/contacts", { kind: "phone" })).error).toMatchObject({ code: "validation_failed", fields: { value: "required" } });
    expect(await liveContacts(member.row.id)).toHaveLength(0);
    expect(otp.sent).toHaveLength(0);
  });

  it("0016: a phone that is another account's live contact is 409 phone_taken, and the previous one stays", async () => {
    const owner = await makeMember(t);
    const taken = freshPhone();
    expect((await addPhone(await memberClient(t, owner.row.id), taken)).status).toBe(201);
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const mine = freshPhone();
    expect((await addPhone(browser, mine)).status).toBe(201);
    // the pause between two codes to the taken number has passed
    t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
    const res = await addPhone(browser, `${taken.slice(0, 3)} ${taken.slice(3, 6)} ${taken.slice(6)}`);
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("phone_taken");
    expect((await liveContacts(member.row.id)).map((row) => row.value)).toEqual([e164(mine)]);
    expect((await liveContacts(owner.row.id)).map((row) => row.value)).toEqual([e164(taken)]);
  });

  it("several at once for one member leave exactly one live contact of that kind", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const phones = [freshPhone(), freshPhone(), freshPhone(), freshPhone()];
    const codes: string[] = [];
    for (const phone of phones) codes.push((await codeFor(browser, phone)).code);
    const answers = await Promise.all(phones.map((phone, index) => browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: phone, code: codes[index] })));
    for (const answer of answers) expect(answer.status).toBe(201);
    expect(await liveContacts(member.row.id)).toHaveLength(1);
    expect(await t.db.selectFrom("member_contacts").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(4);
  });

  it("never lets the value or the code reach the logs or the audit log", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const phone = freshPhone();
    const { code } = await codeFor(browser, phone);
    await browser.post("/me/contacts", { kind: "phone", value: phone, code });
    const email = await addEmail(browser, "muy.privado@example.org");
    expect(email.status).toBe(201);
    await browser.post("/me/contacts", { kind: "email", value: "no es un correo privado", code: "123456" });
    await browser.post("/me/contacts/email/code", { email: "no es un correo privado" });
    const logs = t.logText();
    const audit = JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute());
    for (const secret of [phone, code, otp.codeFor("muy.privado@example.org"), "muy.privado", "no es un correo privado"]) {
      expect(logs.includes(secret), secret).toBe(false);
      expect(audit.includes(secret), secret).toBe(false);
    }
  });
});

describe("DELETE /me/contacts/:id", () => {
  it("removes the member's own email", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const added = await addEmail(browser, "laura@example.com");
    expect(added.status).toBe(201);
    const res = await browser.delete(`/me/contacts/${added.body.contact.id}`);
    expect(res.status).toBe(204);
    expect(res.text).toBe("");

    const me = await browser.get<MemberSessionResponse>("/me");
    expect(me.body.member.contacts).toEqual([]);
    expect(me.body.member.nudges).toContain("add_contact");
    const row = await t.db.selectFrom("member_contacts").selectAll().where("id", "=", added.body.contact.id).executeTakeFirstOrThrow();
    expect(row.removed_at).not.toBeNull();
    const audit = await t.db.selectFrom("audit_log").select("details").where("action", "=", "member.contact_removed").where("target_id", "=", member.row.id).execute();
    expect(audit.map((entry) => entry.details)).toEqual([{ kind: "email", contactId: added.body.contact.id }]);

    // gone is gone: a second delete finds nothing, and a new one can be added
    expect((await browser.delete(`/me/contacts/${added.body.contact.id}`)).status).toBe(404);
    t.clock.advance((OTP_RESEND_SECONDS + 1) * 1000);
    expect((await addEmail(browser, "laura@example.com")).status).toBe(201);
  });

  it("29-Dec: the phone is the door of every account: 403 forbidden phone_is_door, and a new phone can replace it", async () => {
    // an account of the old door, with a password on file, is no exception any more
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const phone = freshPhone();
    const added = await addPhone(browser, phone);
    expect(added.status).toBe(201);
    const refused = await browser.delete(`/me/contacts/${added.body.contact.id}`);
    expect(refused.status).toBe(403);
    expect(refused.error).toMatchObject({ code: "forbidden", details: { reason: "phone_is_door" } });
    expect((await liveContacts(member.row.id)).map((row) => row.value)).toEqual([e164(phone)]);
    // an email is not the only door: it goes
    const email = await addEmail(browser, "laura.puerta@example.com");
    expect((await browser.delete(`/me/contacts/${email.body.contact.id}`)).status).toBe(204);
    // a new phone replaces the door, so the account is never left without one
    const other = freshPhone();
    const replaced = await addPhone(browser, other);
    expect(replaced.status).toBe(201);
    expect(replaced.body.member.contacts.map((contact) => contact.masked)).toEqual([`•••• ${other.slice(-4)}`]);
  });

  it("somebody else's contact is not found, exactly like one that never existed", async () => {
    const owner = await makeMember(t);
    const ownerBrowser = await memberClient(t, owner.row.id);
    const added = await addEmail(ownerBrowser, "duena@example.com");
    const other = await memberClient(t, (await makeMember(t)).row.id);

    const theirs = await other.delete(`/me/contacts/${added.body.contact.id}`);
    const nobodys = await other.delete(`/me/contacts/${crypto.randomUUID()}`);
    expect(theirs.status).toBe(404);
    expect(nobodys.status).toBe(404);
    expect(theirs.error?.code).toBe("not_found");
    expect(theirs.error?.message).toBe(nobodys.error?.message);
    expect(await liveContacts(owner.row.id)).toHaveLength(1);

    expect((await other.delete("/me/contacts/not-a-uuid")).error).toMatchObject({ code: "validation_failed", fields: { "params.id": "invalid" } });
  });
});

describe("normaliseContact", () => {
  it("gives a phone its one spelling (the web's light check; the server reads phones with libphonenumber)", () => {
    expect(normaliseContact("phone", "+573001234567")).toBe("+573001234567");
    expect(normaliseContact("phone", " +57 (300) 123-45.67 ")).toBe("+573001234567");
    expect(normaliseContact("phone", "3001234567")).toBe("+573001234567");
    expect(normaliseContact("phone", "+14155550100")).toBe("+14155550100");
    for (const bad of ["", "6011234567", "573001234567", "+57300", "+5730012345678901234", "++573001234567"]) {
      expect(normaliseContact("phone", bad), bad).toBeNull();
    }
  });

  it("gives an email its one spelling", () => {
    expect(normaliseContact("email", " Laura.Gomez@Example.COM ")).toBe("laura.gomez@example.com");
    for (const bad of ["", "laura", "laura@", "@example.com", "laura@example", "la ura@example.com", "a@b@c.com", `${"x".repeat(250)}@example.com`]) {
      expect(normaliseContact("email", bad), bad.slice(0, 20)).toBeNull();
    }
  });
});

describe("a fresh session is needed to change the door (29-Dec)", () => {
  const WINDOW = PHONE_CHANGE_FRESH_MINUTES * 60_000;

  beforeAll(async () => {
    await makePolicy(t);
    await setFlag(t, "invite_required", false);
  });

  it("an old session is 403 reauth_required on both steps until a code to the number on file re-confirms it", async () => {
    const { phone, member, browser } = await signUpByPhone(t, otp);
    const next = freshPhone();
    const sentBefore = otp.sent.length;
    t.clock.advance(WINDOW + 1000);

    const stale = await browser.post("/me/contacts/phone/code", { phone: next });
    expect(stale.status).toBe(403);
    expect(stale.error?.code).toBe("reauth_required");
    expect((await browser.post("/me/contacts", { kind: "phone", value: next, code: "123456" })).error?.code).toBe("reauth_required");
    // 29-Dec: the email is a door too, so it waits for the same proof
    expect((await browser.post("/me/contacts/email/code", { email: "nueva@example.com" })).error?.code).toBe("reauth_required");
    expect((await browser.post("/me/contacts", { kind: "email", value: "nueva@example.com", code: "123456" })).error?.code).toBe("reauth_required");
    // nothing was sent and nothing was stored
    expect(otp.sent).toHaveLength(sentBefore);
    expect((await liveContacts(member.id)).map((row) => row.value)).toEqual([phone]);

    // the code goes to the number ON FILE: the request names no number, the answer only its last four digits
    const asked = await browser.post<LoginCodeResponse>("/me/reauth/code", { locale: "es" });
    expect(asked.status, asked.error?.code).toBe(200);
    expect(asked.body).toMatchObject({ phone, sentTo: `•••• ${phone.slice(-4)}`, channel: "sms" });
    expect(otp.sent.at(-1)).toMatchObject({ to: phone, locale: "es" });
    const row = await t.db.selectFrom("otp_requests").selectAll().where("member_id", "=", member.id).orderBy("created_at", "desc").executeTakeFirstOrThrow();
    expect(row).toMatchObject({ purpose: "reauth", status: "sent" });
    expect((await browser.post("/me/reauth/code", {})).status).toBe(429); // the pause between two codes holds

    // a wrong code changes nothing
    const code = otp.codeFor(phone);
    const wrong = await browser.post("/me/reauth", { code: code === "000000" ? "111111" : "000000" });
    expect(wrong.status).toBe(400);
    expect(wrong.error?.code).toBe("login_code_invalid");
    expect((await browser.post("/me/contacts/phone/code", { phone: next })).error?.code).toBe("reauth_required");

    // the right one stamps this session
    const ok = await browser.post("/me/reauth", { code });
    expect(ok.status, ok.error?.code).toBe(204);
    const stamped = await t.db.selectFrom("sessions").select("reauthenticated_at").where("member_id", "=", member.id).where("revoked_at", "is", null).executeTakeFirstOrThrow();
    expect(stamped.reauthenticated_at).not.toBeNull();
    expect(Math.abs((stamped.reauthenticated_at?.getTime() ?? 0) - t.clock.now().getTime())).toBeLessThan(5000);
    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.reauthenticated").where("target_id", "=", member.id).execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]?.details).toEqual({ sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(t.logText()).not.toContain(phone.slice(1));

    // now the new number can be asked for and stored
    const changed = await addPhone(browser, next);
    expect(changed.status, changed.error?.code).toBe(201);
    expect((await liveContacts(member.id)).map((row) => row.value)).toEqual([e164(next)]);

    // and the freshness runs out again
    t.clock.advance(WINDOW + 1000);
    expect((await browser.post("/me/contacts/phone/code", { phone: freshPhone() })).error?.code).toBe("reauth_required");
  });

  it("a session just opened is fresh for the whole window, and a code to the new number typed late still lands", async () => {
    const { browser } = await signUpByPhone(t, otp);
    t.clock.advance(WINDOW - 60_000);
    const next = freshPhone();
    const { code } = await codeFor(browser, next);
    // the request was fresh; the code is typed a little later, inside the window
    t.clock.advance(30_000);
    expect((await browser.post("/me/contacts", { kind: "phone", value: next, code })).status).toBe(201);
  });

  it("an account without a mobile on file cannot re-confirm (404), and a stranger is 401", async () => {
    const browser = await memberClient(t, (await makeMember(t)).row.id);
    expect((await browser.post("/me/reauth/code", {})).status).toBe(404);
    expect((await browser.post("/me/reauth", { code: "123456" })).status).toBe(404);
    expect((await t.client().post("/me/reauth/code", {})).status).toBe(401);
    expect((await t.client().post("/me/reauth", { code: "123456" })).status).toBe(401);
    expect(otp.sent).toHaveLength(0);
  });
});
