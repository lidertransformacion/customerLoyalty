import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { MemberSessionResponse } from "@/src/contract/api";

import { cedulaHmac } from "../../src/lib/cedula";
import { ipPrefix } from "../../src/lib/ip";
import { THROTTLE_FREE_FAILURES, throttleSubject } from "../../src/lib/ratelimit";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeHeldRedemption, makeMember, memberClient, randomCedula } from "../helpers/factories";
import { dotted } from "./helpers";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

beforeEach(() => t.clock.reset());
afterEach(() => vi.restoreAllMocks());

const HOME = "198.51.100.7";
const ELSEWHERE = "203.0.113.99";

async function auditOf(action: string, targetId: string) {
  return t.db.selectFrom("audit_log").selectAll().where("action", "=", action).where("target_id", "=", targetId).execute();
}

describe("POST /auth/login", () => {
  it("signs the member in with cedula and password and returns their view", async () => {
    const member = await makeMember(t, { name: "Camila Restrepo", verificationLevel: 1 });
    const browser = t.client();
    const res = await browser.post<MemberSessionResponse>("/auth/login", { cedula: member.cedula, password: member.password });
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({ id: member.row.id, name: "Camila Restrepo", cerezas: 100, verificationLevel: 1, cedulaMasked: `•••• ${member.cedula.slice(-4)}` });

    const cookie = ([] as string[]).concat((res.headers["set-cookie"] as string | string[] | undefined) ?? []);
    expect(cookie).toHaveLength(1);
    expect(cookie[0]).toMatch(/^lbt_session=[A-Za-z0-9_-]{43}; Path=\/; /);
    expect(cookie[0]).toContain("HttpOnly; SameSite=Lax");
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.id).toBe(member.row.id);

    const session = await t.db.selectFrom("sessions").selectAll().where("member_id", "=", member.row.id).executeTakeFirstOrThrow();
    const audit = await auditOf("member.login", session.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_type: "member", actor_id: member.row.id, target_type: "session" });
  });

  it("reads the cedula however it is written", async () => {
    const member = await makeMember(t);
    for (const cedula of [dotted(member.cedula), ` ${member.cedula.slice(0, 4)} ${member.cedula.slice(4)} `, `000${member.cedula}`]) {
      const res = await t.client().post("/auth/login", { cedula, password: member.password });
      expect(res.status, cedula).toBe(200);
    }
  });

  it("gives an unknown cedula and a wrong password the same answer, after the same work", async () => {
    const member = await makeMember(t);
    const verify = vi.spyOn(t.ctx.hasher, "verify");
    const dummy = vi.spyOn(t.ctx.hasher, "verifyDummy");

    const wrong = await t.client().post("/auth/login", { cedula: member.cedula, password: "no es esta clave" });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(dummy).not.toHaveBeenCalled();

    const unknown = await t.client().post("/auth/login", { cedula: randomCedula(), password: "no es esta clave" });
    // nobody behind the number: a verification is still paid for, so the time taken tells nothing
    expect(dummy).toHaveBeenCalledTimes(1);

    for (const res of [wrong, unknown]) {
      expect(res.status).toBe(401);
      expect(res.headers["set-cookie"]).toBeUndefined();
    }
    const { requestId: _a, ...wrongError } = wrong.error ?? {};
    const { requestId: _b, ...unknownError } = unknown.error ?? {};
    expect(wrongError).toEqual({ code: "invalid_credentials", message: expect.any(String) });
    expect(unknownError).toEqual(wrongError);

    // the failed attempt on a real account is on record, by id only
    const failed = await auditOf("member.login_failed", member.row.id);
    expect(failed).toHaveLength(1);
    expect(failed[0]?.actor_id).toBeNull();
    // and so is the guess at a cedula nobody has (as the staff sign-in does): no target, and never the number
    const all = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.login_failed").where("target_id", "is", null).execute();
    expect(all.length).toBeGreaterThanOrEqual(1);
    for (const row of all) expect(row).toMatchObject({ actor_id: null, target_type: null, details: {} });
    expect(await t.db.selectFrom("sessions").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(0);
  });

  it("refuses what cannot be a cedula as 400, without spending a verification", async () => {
    const verify = vi.spyOn(t.ctx.hasher, "verify");
    const dummy = vi.spyOn(t.ctx.hasher, "verifyDummy");
    const res = await t.client().post("/auth/login", { cedula: "11111111", password: "x" });
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed", fields: { cedula: "invalid" } });
    const empty = await t.client().post("/auth/login", {});
    expect(empty.error).toMatchObject({ code: "validation_failed", fields: { cedula: "required", password: "required" } });
    expect(verify).not.toHaveBeenCalled();
    expect(dummy).not.toHaveBeenCalled();
  });

  it("tells a suspended member so, but only after the right password", async () => {
    const member = await makeMember(t, { status: "suspended" });
    const wrong = await t.client().post("/auth/login", { cedula: member.cedula, password: "no es esta clave" });
    expect(wrong.status).toBe(401);
    expect(wrong.error?.code).toBe("invalid_credentials");

    const right = await t.client().post("/auth/login", { cedula: member.cedula, password: member.password });
    expect(right.status).toBe(403);
    expect(right.error?.code).toBe("account_suspended");
    expect(right.headers["set-cookie"]).toBeUndefined();
    expect(await t.db.selectFrom("sessions").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(0);
  });

  it("a deleted account is nobody: the same 401 as a cedula nobody has", async () => {
    const member = await makeMember(t);
    await t.db.updateTable("members").set({ status: "deleted", deleted_at: t.clock.now(), name: null }).where("id", "=", member.row.id).execute();
    const res = await t.client().post("/auth/login", { cedula: member.cedula, password: member.password });
    expect(res.status).toBe(401);
    expect(res.error?.code).toBe("invalid_credentials");
  });

  it("signing in on a phone that was signed in closes the session it had", async () => {
    const first = await makeMember(t);
    const second = await makeMember(t);
    const browser = await memberClient(t, first.row.id);
    const res = await browser.post<MemberSessionResponse>("/auth/login", { cedula: second.cedula, password: second.password });
    expect(res.status).toBe(200);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.id).toBe(second.row.id);
    const old = await t.db.selectFrom("sessions").select(["revoked_at", "revoked_reason"]).where("member_id", "=", first.row.id).executeTakeFirstOrThrow();
    expect(old).toMatchObject({ revoked_reason: "replaced" });
    expect(old.revoked_at).not.toBeNull();
  });

  it("a failed sign-in leaves the session the phone had alone", async () => {
    const first = await makeMember(t);
    const browser = await memberClient(t, first.row.id);
    expect((await browser.post("/auth/login", { cedula: first.cedula, password: "no es esta clave" })).status).toBe(401);
    expect((await browser.get("/me")).status).toBe(200);
  });

  it("gives back the cerezas of a hold that ran out while the member was away", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    t.clock.advance(11 * 60_000);
    const res = await t.client().post<MemberSessionResponse>("/auth/login", { cedula: member.cedula, password: member.password });
    expect(res.body.member).toMatchObject({ cerezas: 300, activeRedemptionId: null });
  });

  describe("guessing is slowed, never locked out", () => {
    it(`lets ${THROTTLE_FREE_FAILURES} wrong guesses through freely, then makes each next one wait longer`, async () => {
      const member = await makeMember(t);
      const guess = (password: string) => t.client().post("/auth/login", { cedula: member.cedula, password }, { ip: HOME });

      // three free, and the fourth is let through but starts the clock
      for (let attempt = 1; attempt <= THROTTLE_FREE_FAILURES + 1; attempt += 1) {
        expect((await guess("no es esta clave")).status, `attempt ${attempt}`).toBe(401);
      }
      const verify = vi.spyOn(t.ctx.hasher, "verify");
      const paused = await guess(member.password);
      // even the right password waits, and no hash is spent on a paused subject
      expect(paused.status).toBe(429);
      expect(paused.error).toMatchObject({ code: "rate_limited", retryAfter: 1 });
      expect(paused.headers["retry-after"]).toBe("1");
      expect(verify).not.toHaveBeenCalled();

      t.clock.advance(1100);
      expect((await guess("no es esta clave")).status).toBe(401);
      const longer = await guess("no es esta clave");
      expect(longer.status).toBe(429);
      expect(longer.error?.retryAfter).toBe(2);
    });

    it("never locks the account: after any number of wrong guesses the right password still opens it once the pause has passed", async () => {
      const member = await makeMember(t);
      const guess = (password: string) => t.client().post<MemberSessionResponse>("/auth/login", { cedula: member.cedula, password }, { ip: HOME });
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const res = await guess("no es esta clave");
        if (res.status === 429) t.clock.advance((res.error?.retryAfter ?? 1) * 1000 + 100);
        else expect(res.status).toBe(401);
      }
      let res = await guess(member.password);
      if (res.status === 429) {
        t.clock.advance((res.error?.retryAfter ?? 1) * 1000 + 100);
        res = await guess(member.password);
      }
      expect(res.status).toBe(200);
      expect(res.body.member.id).toBe(member.row.id);
      const row = await t.db.selectFrom("members").select("status").where("id", "=", member.row.id).executeTakeFirstOrThrow();
      expect(row.status).toBe("active");
    });

    it("the right password wipes the slate: the next mistakes are free again", async () => {
      const member = await makeMember(t);
      const guess = (password: string) => t.client().post("/auth/login", { cedula: member.cedula, password }, { ip: HOME });
      for (let attempt = 0; attempt < THROTTLE_FREE_FAILURES; attempt += 1) expect((await guess("no es esta clave")).status).toBe(401);
      expect((await guess(member.password)).status).toBe(200);
      const subject = throttleSubject(t.env.cedulaHmacKey, "member_login", cedulaHmac(t.env.cedulaHmacKey, member.cedula).toString("hex"), ipPrefix(HOME));
      expect(await t.db.selectFrom("auth_throttle").select("failures").where("subject_hash", "=", subject).execute()).toEqual([]);
      for (let attempt = 0; attempt < THROTTLE_FREE_FAILURES; attempt += 1) expect((await guess("no es esta clave")).status).toBe(401);
      expect((await guess(member.password)).status).toBe(200);
    });

    it("a stranger hammering a cedula from another network does not slow its owner at home", async () => {
      const member = await makeMember(t);
      for (let attempt = 0; attempt < THROTTLE_FREE_FAILURES + 2; attempt += 1) {
        await t.client().post("/auth/login", { cedula: member.cedula, password: "no es esta clave" }, { ip: ELSEWHERE });
      }
      expect((await t.client().post("/auth/login", { cedula: member.cedula, password: member.password }, { ip: ELSEWHERE })).status).toBe(429);
      expect((await t.client().post("/auth/login", { cedula: member.cedula, password: member.password }, { ip: HOME })).status).toBe(200);
    });

    it("guesses that arrive together are counted together: no more pass than the pause allows", async () => {
      const member = await makeMember(t);
      const answers = await Promise.all(
        Array.from({ length: 10 }, () => t.client().post("/auth/login", { cedula: member.cedula, password: "no es esta clave" }, { ip: HOME })),
      );
      const let_through = answers.filter((answer) => answer.status === 401).length;
      const paused = answers.filter((answer) => answer.status === 429).length;
      expect(let_through).toBe(THROTTLE_FREE_FAILURES + 1);
      expect(paused).toBe(10 - let_through);
    });
  });

  it("leaves no cedula or password in the logs", async () => {
    const member = await makeMember(t, { cedula: "1087654321", password: "una clave muy privada 9" });
    await t.client().post("/auth/login", { cedula: member.cedula, password: member.password });
    await t.client().post("/auth/login", { cedula: member.cedula, password: "otra clave privada 8" });
    const logs = t.logText();
    for (const secret of ["1087654321", "una clave muy privada 9", "otra clave privada 8"]) expect(logs.includes(secret)).toBe(false);
  });
});

describe("POST /auth/logout", () => {
  it("closes the session, clears the cookie and answers 204", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const other = await memberClient(t, member.row.id);
    const res = await browser.post("/auth/logout");
    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    expect(browser.cookies.size).toBe(0);
    expect((await browser.get("/me")).status).toBe(401);
    // only this phone: the member's other session lives on
    expect((await other.get("/me")).status).toBe(200);

    const sessions = await t.db.selectFrom("sessions").select(["revoked_at", "revoked_reason"]).where("member_id", "=", member.row.id).execute();
    expect(sessions.filter((session) => session.revoked_at !== null)).toHaveLength(1);
    expect(sessions.find((session) => session.revoked_at !== null)?.revoked_reason).toBe("logout");
    expect(await auditOf("member.logout", member.row.id)).toHaveLength(1);
  });

  it("is 204 for somebody who was not signed in, and for a cookie that is no longer good", async () => {
    expect((await t.client().post("/auth/logout")).status).toBe(204);
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    expect((await browser.post("/auth/logout")).status).toBe(204);
    const stale = t.client();
    stale.cookies.set("lbt_session", "a".repeat(43));
    expect((await stale.post("/auth/logout")).status).toBe(204);
    expect(await auditOf("member.logout", member.row.id)).toHaveLength(1);
  });

  it("the stolen copy of a cookie stops working once its owner signs out", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const thief = t.client();
    for (const [name, value] of browser.cookies) thief.cookies.set(name, value);
    expect((await thief.get("/me")).status).toBe(200);
    await browser.post("/auth/logout");
    expect((await thief.get("/me")).status).toBe(401);
  });
});
