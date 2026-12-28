import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { LoginCodeResponse, MemberSessionResponse } from "@/src/contract/api";
import { LOGIN_CODE_ATTEMPTS, LOGIN_CODE_MINUTES } from "@/src/data/rules";

import type { LoginCodeSender } from "../../src/login-codes";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeContact, makeMember, makePolicy, setFlag } from "../helpers/factories";
import { signupForm } from "./helpers";

/** A sender that keeps what it would have sent, so the test can type the code. */
function fakeSender(): LoginCodeSender & { sent: { to: string; code: string; expiresAt: Date }[]; fail: boolean } {
  const sender = {
    channel: "sms" as const,
    sent: [] as { to: string; code: string; expiresAt: Date }[],
    fail: false,
    send: async (input: { to: string; code: string; expiresAt: Date }) => {
      if (sender.fail) throw new Error("the network is down");
      sender.sent.push(input);
    },
  };
  return sender;
}

let t: TestApp;
let sender: ReturnType<typeof fakeSender>;

beforeAll(async () => {
  sender = fakeSender();
  t = await createTestApp({ loginCodes: sender });
  await makePolicy(t, "test-1");
  // the pilot's invite is its own test; the doors are what this file is about
  await setFlag(t, "invite_required", false);
});

afterAll(() => t.close());

beforeEach(() => {
  t.clock.reset();
  sender.sent.length = 0;
  sender.fail = false;
});

let phoneCounter = 0;
/** A fresh Colombian mobile, so the unique index never trips between tests. */
function freshPhone(): string {
  phoneCounter += 1;
  return `3${String(100_000_000 + phoneCounter).slice(-9)}`;
}

/** An account whose door is its phone: name and mobile, nothing else (0016). */
async function phoneMember(phone = freshPhone()) {
  const res = await t.client().post<MemberSessionResponse>("/auth/signup", { name: "Laura Gómez", phone, policyVersion: "test-1", consents: signupForm().consents });
  expect(res.status).toBe(201);
  return { phone, member: res.body.member };
}

async function openCodes(memberId: string) {
  return t.db.selectFrom("login_codes").selectAll().where("member_id", "=", memberId).orderBy("created_at").execute();
}

describe("POST /auth/signup with a phone (0016)", () => {
  it("creates the account with a name and a mobile: no cedula, no password, the phone as its live contact", async () => {
    const { phone, member } = await phoneMember();
    expect(member).toMatchObject({ cedulaMasked: "••••", hasCedula: false, hasPassword: false, verificationLevel: 0 });
    expect(member.contacts).toEqual([expect.objectContaining({ kind: "phone", masked: `•••• ${phone.slice(-4)}`, verified: false })]);
    // nothing to show at the counter: the nudge about the cedula is not there
    expect(member.nudges).not.toContain("show_cedula_at_counter");
    expect(member.nudges).not.toContain("add_contact");
    const row = await t.db.selectFrom("members").selectAll().where("id", "=", member.id).executeTakeFirstOrThrow();
    expect(row.cedula_hmac).toBeNull();
    expect(row.password_hash).toBeNull();
  });

  it("is 409 phone_taken for a number that already has an account, however it is written", async () => {
    const { phone } = await phoneMember();
    const res = await t.client().post("/auth/signup", { name: "Otra Persona", phone: `+57 ${phone.slice(0, 3)} ${phone.slice(3)}`, policyVersion: "test-1", consents: signupForm().consents });
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("phone_taken");
  });

  it("without a phone it is the old door: a cedula and a password are both required", async () => {
    const res = await t.client().post("/auth/signup", { name: "Laura Gómez", policyVersion: "test-1", consents: signupForm().consents });
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed" });
    const withCedula = await t.client().post("/auth/signup", { ...signupForm(), password: undefined });
    expect(withCedula.status).toBe(400);
    expect(withCedula.error).toMatchObject({ code: "validation_failed", fields: { password: "required" } });
    const old = await t.client().post<MemberSessionResponse>("/auth/signup", signupForm());
    expect(old.status).toBe(201);
    expect(old.body.member).toMatchObject({ hasCedula: true, hasPassword: true });
  });

  it("a phone with a cedula keeps both doors; the password is still not required", async () => {
    const phone = freshPhone();
    const res = await t.client().post<MemberSessionResponse>("/auth/signup", { ...signupForm(), phone, password: undefined });
    expect(res.status).toBe(201);
    expect(res.body.member).toMatchObject({ hasCedula: true, hasPassword: false });
    expect(res.body.member.contacts).toHaveLength(1);
  });

  it("the password of a phone-only account cannot be changed: there is none", async () => {
    const { phone, member } = await phoneMember();
    const browser = t.client();
    const code = await requestCode(member.id, phone);
    expect((await browser.post("/auth/code/login", { phone, code })).status).toBe(200);
    const res = await browser.post("/me/password", { currentPassword: "whatever it was", newPassword: "cafetal de la sierra 78" });
    expect(res.status).toBe(401);
    expect(res.error?.code).toBe("invalid_credentials");
  });
});

/** Asks for a code for the member's phone (ten digits, as typed) and returns the one the fake sender received. */
async function requestCode(memberId: string, phone: string): Promise<string> {
  const res = await t.client().post<LoginCodeResponse>("/auth/code", { phone });
  expect(res.status).toBe(200);
  const last = sender.sent.at(-1);
  expect(last?.to).toBe(`+57${phone}`);
  expect(await openCodes(memberId)).not.toHaveLength(0);
  return last!.code;
}

describe("POST /auth/code", () => {
  it("stores the code hashed, sends it after the commit and answers where it went", async () => {
    const { phone, member } = await phoneMember();
    const res = await t.client().post<LoginCodeResponse>("/auth/code", { phone: `${phone.slice(0, 3)} ${phone.slice(3, 6)} ${phone.slice(6)}` });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sentTo: `•••• ${phone.slice(-4)}`, channel: "sms" });
    expect(Math.abs(Date.parse(res.body.expiresAt) - (t.clock.now().getTime() + LOGIN_CODE_MINUTES * 60_000))).toBeLessThan(5_000);
    expect(sender.sent).toHaveLength(1);
    expect(sender.sent[0]).toMatchObject({ to: `+57${phone}` });
    expect(sender.sent[0]?.code).toMatch(/^\d{6}$/);
    const rows = await openCodes(member.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "sms", attempts: 0, used_at: null, cancelled_at: null });
    expect(Buffer.from(rows[0]!.code_hash).toString("hex")).not.toContain(sender.sent[0]!.code);
    // neither the number nor the code reaches the logs or the audit log
    expect(t.logText()).not.toContain(phone);
    expect(t.logText()).not.toContain(sender.sent[0]!.code);
    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.login_code_sent").where("target_id", "=", member.id).execute();
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0]!.details)).not.toContain(sender.sent[0]!.code);
  });

  it("a new request cancels the previous open code", async () => {
    const { phone, member } = await phoneMember();
    const first = await requestCode(member.id, phone);
    const second = await requestCode(member.id, phone);
    expect(second).not.toBe(first);
    const rows = await openCodes(member.id);
    expect(rows.map((row) => row.cancelled_at === null)).toEqual([false, true]);
    const old = await t.client().post("/auth/code/login", { phone, code: first });
    expect(old.status).toBe(400);
    expect(old.error?.code).toBe("login_code_invalid");
  });

  it("answers the same for a number without an account, and sends nothing", async () => {
    const res = await t.client().post<LoginCodeResponse>("/auth/code", { phone: freshPhone() });
    expect(res.status).toBe(200);
    expect(res.body.channel).toBe("sms");
    expect(sender.sent).toHaveLength(0);
  });

  it("refuses what cannot be a phone as 400 validation_failed", async () => {
    const res = await t.client().post("/auth/code", { phone: "12" });
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed", fields: { phone: "invalid" } });
  });

  it("a sender that fails leaves the code stored and the member asks again", async () => {
    const { phone, member } = await phoneMember();
    sender.fail = true;
    const res = await t.client().post("/auth/code", { phone });
    expect(res.status).toBe(200);
    expect(await openCodes(member.id)).toHaveLength(1);
    sender.fail = false;
    const code = await requestCode(member.id, phone);
    expect((await t.client().post("/auth/code/login", { phone, code })).status).toBe(200);
  });

  it("is 503 login_code_unavailable without a sender", async () => {
    const bare = await createTestApp({ database: t.database, loginCodes: null });
    try {
      const res = await bare.client().post("/auth/code", { phone: freshPhone() });
      expect(res.status).toBe(503);
      expect(res.error?.code).toBe("login_code_unavailable");
    } finally {
      await bare.close();
    }
  });
});

describe("POST /auth/code/login", () => {
  it("the right code signs in on this phone, marks the number verified and spends the code", async () => {
    const { phone, member } = await phoneMember();
    const code = await requestCode(member.id, phone);
    const browser = t.client();
    const res = await browser.post<MemberSessionResponse>("/auth/code/login", { phone: `+57 ${phone}`, code: `${code.slice(0, 3)} ${code.slice(3)}`.replace(/\s/g, "") });
    expect(res.status).toBe(200);
    expect(res.body.member.id).toBe(member.id);
    expect(res.body.member.contacts[0]).toMatchObject({ kind: "phone", verified: true });
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.id).toBe(member.id);
    const rows = await openCodes(member.id);
    expect(rows[0]?.used_at).not.toBeNull();
    // spent: the same code again is refused
    const again = await t.client().post("/auth/code/login", { phone, code });
    expect(again.status).toBe(400);
    expect(again.error?.code).toBe("login_code_invalid");
    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.login").where("actor_id", "=", member.id).execute();
    expect(audit.at(-1)?.details).toMatchObject({ method: "code" });
  });

  it("a wrong code is 400 login_code_invalid, counted on the code; the tries run out", async () => {
    const { phone, member } = await phoneMember();
    const code = await requestCode(member.id, phone);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < LOGIN_CODE_ATTEMPTS; i += 1) {
      // the throttle on the number (progressive delay, as for a password) is its own test; here the clock outruns it
      t.clock.advance(60_000);
      const res = await t.client().post("/auth/code/login", { phone, code: wrong });
      expect(res.status).toBe(400);
      expect(res.error?.code).toBe("login_code_invalid");
    }
    t.clock.advance(60_000);
    expect((await openCodes(member.id))[0]?.attempts).toBe(LOGIN_CODE_ATTEMPTS);
    // the tries are used up: even the right code no longer opens
    const right = await t.client().post("/auth/code/login", { phone, code });
    expect(right.status).toBe(400);
    const failed = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.login_failed").where("target_id", "=", member.id).execute();
    expect(failed.length).toBe(LOGIN_CODE_ATTEMPTS + 1);
    expect(JSON.stringify(failed.map((row) => row.details))).not.toContain(phone);
  });

  it("an expired code is refused", async () => {
    const { phone, member } = await phoneMember();
    const code = await requestCode(member.id, phone);
    t.clock.advance((LOGIN_CODE_MINUTES + 1) * 60_000);
    const res = await t.client().post("/auth/code/login", { phone, code });
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe("login_code_invalid");
  });

  it("an unknown number, or one with no open code, is told exactly the same", async () => {
    const stranger = await t.client().post("/auth/code/login", { phone: freshPhone(), code: "123456" });
    expect(stranger.status).toBe(400);
    expect(stranger.error?.code).toBe("login_code_invalid");
    const { phone } = await phoneMember();
    const noCode = await t.client().post("/auth/code/login", { phone, code: "123456" });
    expect(noCode.status).toBe(400);
    expect(noCode.error?.code).toBe("login_code_invalid");
  });

  it("a cedula account that added its phone also signs in by code", async () => {
    const member = await makeMember(t);
    const phone = freshPhone();
    await makeContact(t, member.row.id, { kind: "phone", value: `+57${phone}` });
    const code = await requestCode(member.row.id, phone);
    const res = await t.client().post<MemberSessionResponse>("/auth/code/login", { phone, code });
    expect(res.status).toBe(200);
    expect(res.body.member.id).toBe(member.row.id);
  });

  it("a suspended account is answered like any number and sent nothing", async () => {
    const { phone, member } = await phoneMember();
    await t.db.updateTable("members").set({ status: "suspended" }).where("id", "=", member.id).execute();
    const asked = await t.client().post("/auth/code", { phone });
    expect(asked.status).toBe(200);
    expect(sender.sent).toHaveLength(0);
    expect((await t.client().post("/auth/code/login", { phone, code: "123456" })).error?.code).toBe("login_code_invalid");
  });
});
