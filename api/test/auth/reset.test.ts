import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MemberSessionResponse } from "@/src/contract/api";
import { RESET_CODE_ATTEMPTS, RESET_CODE_MINUTES, RESET_FREEZE_HOURS } from "@/src/data/rules";

import { createTestApp, type TestApp, type TestResponse } from "../helpers/app";
import { makeMember, memberClient, randomCedula } from "../helpers/factories";
import { GOOD_PASSWORD, dotted, issueReset } from "./helpers";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

beforeEach(() => t.clock.reset());

const HOUR = 3_600_000;
const NEW_PASSWORD = "otra clave distinta 2027";

let network = 0;
/** A network of its own for each test, so one test's wrong guesses never pause another's. */
function freshNetwork(): string {
  network += 1;
  return `198.51.${network}.20`;
}

function consume(body: { cedula: string; code: string; newPassword?: string }, ip: string, browser = t.client()) {
  return browser.post<MemberSessionResponse>("/auth/password-reset/consume", { newPassword: NEW_PASSWORD, ...body }, { ip });
}

/** A wrong guess, waiting out the pause when the throttle asks for one. */
async function guessUntilAnswered(body: { cedula: string; code: string }, ip: string): Promise<TestResponse<MemberSessionResponse>> {
  for (;;) {
    const res = await consume(body, ip);
    if (res.status !== 429) return res;
    t.clock.advance((res.error?.retryAfter ?? 1) * 1000 + 50);
  }
}

describe("POST /auth/password-reset/consume", () => {
  it("sets the new password, closes every session, rests redemptions for a day and signs in", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const oldPhone = await memberClient(t, member.row.id);
    const otherPhone = await memberClient(t, member.row.id);
    const { code, resetId, staffId } = await issueReset(t, member.row.id);

    const browser = t.client();
    const before = t.clock.now().getTime();
    const res = await consume({ cedula: dotted(member.cedula), code: ` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)} ` }, freshNetwork(), browser);
    expect(res.status).toBe(200);
    expect(res.body.member.id).toBe(member.row.id);

    // the freeze: a day from now, and the member cannot redeem although the cedula was seen
    const frozenUntil = new Date(res.body.member.redemptionsFrozenUntil ?? 0).getTime();
    expect(frozenUntil).toBeGreaterThanOrEqual(before + RESET_FREEZE_HOURS * HOUR);
    expect(frozenUntil).toBeLessThanOrEqual(t.clock.now().getTime() + RESET_FREEZE_HOURS * HOUR);
    expect(res.body.member.canRedeem).toBe(false);

    // every session from before is closed; this phone is signed in
    expect((await oldPhone.get("/me")).status).toBe(401);
    expect((await otherPhone.get("/me")).status).toBe(401);
    expect((await browser.get("/me")).status).toBe(200);
    const sessions = await t.db.selectFrom("sessions").select(["revoked_at", "revoked_reason"]).where("member_id", "=", member.row.id).execute();
    expect(sessions).toHaveLength(3);
    expect(sessions.filter((session) => session.revoked_reason === "password_reset")).toHaveLength(2);
    expect(sessions.filter((session) => session.revoked_at === null)).toHaveLength(1);

    // the old password is gone, the new one opens the account
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: member.password })).status).toBe(401);
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: NEW_PASSWORD })).status).toBe(200);

    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.password_reset_consumed").where("target_id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({ resetId, issuedById: staffId, sessionsClosed: 2 });
    expect(JSON.stringify(audit)).not.toContain(code);
  });

  it("freezes redemptions for the hours in the rules, and not a minute longer", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const { code } = await issueReset(t, member.row.id);
    const browser = t.client();
    const reset = await consume({ cedula: member.cedula, code }, freshNetwork(), browser);
    expect(reset.status).toBe(200);

    const frozen = await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    expect(frozen.status).toBe(403);
    expect(frozen.error).toMatchObject({ code: "redemptions_frozen", details: { until: reset.body.member.redemptionsFrozenUntil } });

    t.clock.advance(RESET_FREEZE_HOURS * HOUR - 60_000);
    expect((await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true })).error?.code).toBe("redemptions_frozen");

    t.clock.advance(2 * 60_000);
    const me = await browser.get<MemberSessionResponse>("/me");
    expect(me.body.member).toMatchObject({ canRedeem: true, redemptionsFrozenUntil: null });
    expect((await browser.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true })).status).toBe(201);
  });

  it("a code works once", async () => {
    const member = await makeMember(t);
    const { code } = await issueReset(t, member.row.id);
    const ip = freshNetwork();
    expect((await consume({ cedula: member.cedula, code }, ip)).status).toBe(200);
    const again = await consume({ cedula: member.cedula, code, newPassword: "una tercera clave 2028" }, ip);
    expect(again.status).toBe(400);
    expect(again.error?.code).toBe("reset_code_invalid");
    // the password of the first use stands
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: NEW_PASSWORD })).status).toBe(200);
  });

  it("gives one answer to a wrong code, an unknown cedula, an expired code and no code at all", async () => {
    const withCode = await makeMember(t);
    const { code } = await issueReset(t, withCode.row.id);
    const withoutCode = await makeMember(t);
    const expired = await makeMember(t);
    const stale = await issueReset(t, expired.row.id);

    const wrong = await consume({ cedula: withCode.cedula, code: "ZZZZ9999" }, freshNetwork());
    const unknown = await consume({ cedula: randomCedula(), code }, freshNetwork());
    const none = await consume({ cedula: withoutCode.cedula, code }, freshNetwork());
    t.clock.advance(RESET_CODE_MINUTES * 60_000 + 1000);
    const late = await consume({ cedula: expired.cedula, code: stale.code }, freshNetwork());

    for (const res of [wrong, unknown, none, late]) {
      expect(res.status).toBe(400);
      const { requestId: _id, ...error } = res.error ?? {};
      expect(error).toEqual({ code: "reset_code_invalid", message: expect.any(String) });
      expect(res.headers["set-cookie"]).toBeUndefined();
    }
    // nothing changed for anybody
    for (const member of [withCode, withoutCode, expired]) {
      t.clock.reset();
      expect((await t.client().post("/auth/login", { cedula: member.cedula, password: member.password })).status).toBe(200);
    }
  });

  it(`counts wrong guesses on the code: after ${RESET_CODE_ATTEMPTS} even the right code is refused`, async () => {
    const member = await makeMember(t);
    const { code, resetId } = await issueReset(t, member.row.id);
    const ip = freshNetwork();
    for (let attempt = 1; attempt <= RESET_CODE_ATTEMPTS; attempt += 1) {
      const res = await guessUntilAnswered({ cedula: member.cedula, code: "ZZZZ9999" }, ip);
      expect(res.error?.code, `guess ${attempt}`).toBe("reset_code_invalid");
      const row = await t.db.selectFrom("password_resets").select("attempts").where("id", "=", resetId).executeTakeFirstOrThrow();
      // the count survives the refusal
      expect(row.attempts).toBe(attempt);
    }
    const res = await guessUntilAnswered({ cedula: member.cedula, code }, ip);
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe("reset_code_invalid");
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: member.password })).status).toBe(200);
  });

  it("slows repeated guesses from one network, and a right code clears the pause", async () => {
    const member = await makeMember(t);
    const { code } = await issueReset(t, member.row.id);
    const ip = freshNetwork();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) statuses.push((await consume({ cedula: member.cedula, code: "ZZZZ9999" }, ip)).status);
    // three free, the fourth starts the clock, the fifth waits
    expect(statuses).toEqual([400, 400, 400, 400, 429]);
    const elsewhere = await consume({ cedula: member.cedula, code }, freshNetwork());
    // (the fifth guess never reached the code, so four are counted and the right one still works)
    expect(elsewhere.status).toBe(200);
  });

  it("refuses a weak new password before looking at the code, which stays good", async () => {
    const member = await makeMember(t, { cedula: "1045678912" });
    const { code, resetId } = await issueReset(t, member.row.id);
    const ip = freshNetwork();
    const cases: [string, string][] = [
      ["corta", "too_short"],
      ["password", "common"],
      ["clave 1045678912", "contains_cedula"],
    ];
    for (const [newPassword, reason] of cases) {
      const res = await consume({ cedula: member.cedula, code, newPassword }, ip);
      expect(res.status).toBe(422);
      expect(res.error).toMatchObject({ code: "weak_password", fields: { password: reason } });
    }
    // the same refusal for a cedula nobody has: the password policy says nothing about membership
    const stranger = await consume({ cedula: randomCedula(), code, newPassword: "corta" }, ip);
    expect(stranger.error).toMatchObject({ code: "weak_password", fields: { password: "too_short" } });

    const row = await t.db.selectFrom("password_resets").select(["attempts", "used_at"]).where("id", "=", resetId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ attempts: 0, used_at: null });
    expect((await consume({ cedula: member.cedula, code, newPassword: GOOD_PASSWORD }, ip)).status).toBe(200);
  });

  it("two requests with the right code at once: the code is spent once", async () => {
    const member = await makeMember(t);
    const { code } = await issueReset(t, member.row.id);
    const ip = freshNetwork();
    const answers = await Promise.all([
      consume({ cedula: member.cedula, code, newPassword: "primera clave nueva 31" }, ip),
      consume({ cedula: member.cedula, code, newPassword: "segunda clave nueva 32" }, ip),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 400]);
    const winner = answers[0]?.status === 200 ? "primera clave nueva 31" : "segunda clave nueva 32";
    const loser = winner === "primera clave nueva 31" ? "segunda clave nueva 32" : "primera clave nueva 31";
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: winner })).status).toBe(200);
    expect((await t.client().post("/auth/login", { cedula: member.cedula, password: loser })).status).toBe(401);
    // one live session: the winner's
    const live = await t.db.selectFrom("sessions").select("id").where("member_id", "=", member.row.id).where("revoked_at", "is", null).execute();
    expect(live.length).toBeGreaterThanOrEqual(1);
    expect(await t.db.selectFrom("audit_log").select("id").where("action", "=", "member.password_reset_consumed").where("target_id", "=", member.row.id).execute()).toHaveLength(1);
  });

  it("a suspended member gets the new password but no session, and is told why only with the right code", async () => {
    const member = await makeMember(t);
    const { code } = await issueReset(t, member.row.id);
    await t.db.updateTable("members").set({ status: "suspended" }).where("id", "=", member.row.id).execute();
    const ip = freshNetwork();

    const wrong = await consume({ cedula: member.cedula, code: "ZZZZ9999" }, ip);
    expect(wrong.error?.code).toBe("reset_code_invalid");

    const right = await consume({ cedula: member.cedula, code }, ip);
    expect(right.status).toBe(403);
    expect(right.error?.code).toBe("account_suspended");
    expect(right.headers["set-cookie"]).toBeUndefined();
    expect(await t.db.selectFrom("sessions").select("id").where("member_id", "=", member.row.id).where("revoked_at", "is", null).execute()).toHaveLength(0);
  });

  it("a deleted account is the one answer too", async () => {
    const member = await makeMember(t);
    const { code } = await issueReset(t, member.row.id);
    await t.db.updateTable("members").set({ status: "deleted", deleted_at: t.clock.now(), name: null }).where("id", "=", member.row.id).execute();
    const res = await consume({ cedula: member.cedula, code }, freshNetwork());
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe("reset_code_invalid");
  });

  it("refuses a malformed form as 400, and leaves no cedula, code or password in the logs", async () => {
    const empty = await t.client().post("/auth/password-reset/consume", {});
    expect(empty.error).toMatchObject({ code: "validation_failed", fields: { cedula: "required", code: "required", newPassword: "required" } });
    const notCedula = await consume({ cedula: "11111111", code: "ABCD2345" }, freshNetwork());
    expect(notCedula.error).toMatchObject({ code: "validation_failed", fields: { cedula: "invalid" } });

    const member = await makeMember(t, { cedula: "1076543210" });
    const { code } = await issueReset(t, member.row.id);
    await consume({ cedula: member.cedula, code: "ZZZZ9999" }, freshNetwork());
    await consume({ cedula: member.cedula, code, newPassword: "clave que no se registra 5" }, freshNetwork());
    const logs = t.logText();
    for (const secret of ["1076543210", code, "ZZZZ9999", "clave que no se registra 5"]) expect(logs.includes(secret)).toBe(false);
  });
});
