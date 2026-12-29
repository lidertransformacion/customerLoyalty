import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { API_PREFIX, CSRF_HEADER, ROUTES, type RouteId } from "@/src/contract/api";

import { AUTH_LIMITED } from "../src/http/route";
import {
  IP_LIMITS,
  IpRateLimiter,
  beginAttempt,
  checkThrottle,
  clearThrottle,
  sweepThrottle,
  throttleDelaySeconds,
  throttleSubject,
} from "../src/lib/ratelimit";
import { createTestApp, type TestApp } from "./helpers/app";
import { TEST_ORIGIN } from "./helpers/env";
import { expectPastTheDoor } from "./helpers/expect";
import { makeMember, memberClient } from "./helpers/factories";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

beforeEach(() => {
  t.ctx.ipLimiter.reset();
  t.clock.reset();
});

describe("per-IP limit on the routes that hash a password", () => {
  // An empty body never reaches a password hash or the per-account throttle, whether the route is
  // still a stub (501) or written (400): what is counted here is the address and nothing else.
  it(`lets ${IP_LIMITS.auth.max} attempts through in five minutes and answers 429 to the next`, async () => {
    const client = t.client();
    for (let index = 0; index < IP_LIMITS.auth.max; index += 1) {
      expectPastTheDoor(await client.post("/auth/code/login", {}, { ip: "203.0.113.10" }), `attempt ${index + 1}`);
    }
    const refused = await client.post("/auth/code/login", {}, { ip: "203.0.113.10" });
    expect(refused.status).toBe(429);
    expect(refused.error?.code).toBe("rate_limited");
    expect(refused.error?.retryAfter).toBeGreaterThan(0);
    expect(refused.error?.retryAfter).toBeLessThanOrEqual(300);
    expect(refused.headers["retry-after"]).toBe(String(refused.error?.retryAfter));
  });

  it("counts every route that hashes together, per address", async () => {
    const client = t.client();
    const member = await memberClient(t, (await makeMember(t)).row.id);
    const paths = ["/auth/signup", "/auth/code", "/auth/code/login", "/staff/auth/login", "/staff/auth/password"];
    for (let index = 0; index < IP_LIMITS.auth.max; index += 1) {
      await client.post(paths[index % paths.length] ?? "/auth/code/login", {}, { ip: "203.0.113.11" });
    }
    for (const path of paths) {
      expect((await client.post(path, {}, { ip: "203.0.113.11" })).status, path).toBe(429);
    }
    // a signed-in route that guesses at a code is in the same bucket: a stolen session gets no more guesses than a stranger
    expect((await member.post("/me/reauth", {}, { ip: "203.0.113.11" })).status).toBe(429);
    // another address, and routes that do not hash, are untouched
    expectPastTheDoor(await client.post("/auth/code/login", {}, { ip: "203.0.113.12" }));
    expectPastTheDoor(await member.post("/me/reauth", {}, { ip: "203.0.113.12" }));
    expect((await client.get("/config", { ip: "203.0.113.11" })).status).toBe(200);
    expectPastTheDoor(await client.post("/auth/logout", undefined, { ip: "203.0.113.11" }));
  });

  it("every route whose request carries a password, or asks for or carries a sign-in code, is in the bucket", () => {
    // If a track adds a route that takes a password or a code, it goes in AUTH_LIMITED (http/route.ts)
    // and in this list. The names are the contract's request types that hold one.
    const hashing: RouteId[] = ["auth.signup", "auth.codeRequest", "auth.codeLogin", "me.phoneCodeRequest", "me.reauthCodeRequest", "me.reauth", "staff.login", "staff.password"];
    expect([...AUTH_LIMITED].sort()).toEqual([...hashing].sort());
    for (const id of hashing) expect(ROUTES[id].method, id).toBe("POST");
  });

  it("runs before the body is read: a flood costs no parsing and no hashing", async () => {
    const send = () =>
      t.app.inject({
        method: "POST",
        url: `${API_PREFIX}/auth/code/login`,
        payload: "{this is not json",
        headers: { origin: TEST_ORIGIN, [CSRF_HEADER]: "1", "content-type": "application/json", "x-forwarded-for": "203.0.113.13" },
      });
    for (let index = 0; index < IP_LIMITS.auth.max; index += 1) expect((await send()).statusCode).toBe(400);
    // the body is still broken, but the limiter answers first
    expect((await send()).statusCode).toBe(429);
  });

  it("opens again when the window ends: a pause, never a lockout", async () => {
    const client = t.client();
    for (let index = 0; index <= IP_LIMITS.auth.max; index += 1) await client.post("/auth/code/login", {}, { ip: "203.0.113.14" });
    expect((await client.post("/auth/code/login", {}, { ip: "203.0.113.14" })).status).toBe(429);
    t.clock.advance(IP_LIMITS.auth.windowMs + 1000);
    expectPastTheDoor(await client.post("/auth/code/login", {}, { ip: "203.0.113.14" }));
  });

  it("takes the client address from the load balancer's hop, not from what the client claims", async () => {
    // "X-Forwarded-For: <claimed>, <real>": with one trusted proxy the real client is the last entry
    const client = t.client();
    for (let index = 0; index <= IP_LIMITS.auth.max; index += 1) {
      await client.post("/auth/code/login", {}, { ip: `10.0.0.${index}, 203.0.113.15` });
    }
    const refused = await client.post("/auth/code/login", {}, { ip: "10.9.9.9, 203.0.113.15" });
    expect(refused.status).toBe(429);
  });

  it("an address flood forgets the oldest window instead of refusing everybody new", () => {
    const limiter = new IpRateLimiter({ auth: { windowMs: 60_000, max: 2 } }, 3);
    for (const address of ["a", "b", "c"]) expect(limiter.hit("auth", address, 1_000).allowed).toBe(true);
    // the fourth address is served, at the price of the oldest counter
    expect(limiter.hit("auth", "d", 1_000).allowed).toBe(true);
    expect(limiter.size).toBe(3);
    // the ones still tracked keep their count
    limiter.hit("auth", "d", 1_000);
    expect(limiter.hit("auth", "d", 1_000).allowed).toBe(false);
  });
});

describe("general per-IP limit under /api/v1", () => {
  it(`allows ${IP_LIMITS.api.max} requests a minute per address`, async () => {
    const client = t.client();
    for (let index = 0; index < IP_LIMITS.api.max; index += 1) await client.get("/config", { ip: "203.0.113.20" });
    const refused = await client.get("/config", { ip: "203.0.113.20" });
    expect(refused.status).toBe(429);
    expect(refused.error?.code).toBe("rate_limited");
    expect((await client.get("/config", { ip: "203.0.113.21" })).status).toBe(200);
    // the probes keep answering
    expect((await client.get("/api/health/live", { ip: "203.0.113.20" })).status).toBe(200);
    expect((await client.get("/api/health/ready", { ip: "203.0.113.20" })).status).toBe(200);
  });
});

describe("progressive delay per account (auth_throttle)", () => {
  const subjectFor = (name: string, network = "203.0.113.0/24") => throttleSubject(t.env.cedulaHmacKey, "member_login", name, network);
  const at = (seconds: number) => new Date(Date.parse("2026-11-30T15:00:00Z") + seconds * 1000);
  /** Attempts as fast as the gate lets them through: each waits out exactly the pause it was given. */
  const attemptPatiently = async (subject: Buffer, count: number) => {
    let seconds = 0;
    const pauses: number[] = [];
    let last = { failures: 0, retryAfter: 0 };
    for (let index = 0; index < count; index += 1) {
      last = await beginAttempt(t.db, subject, "member_login", at(seconds));
      pauses.push(last.retryAfter);
      seconds += last.retryAfter;
    }
    return { pauses, last, seconds };
  };

  it("is free for three attempts, then 1, 2, 4 seconds…", async () => {
    const subject = subjectFor("a");
    expect(await checkThrottle(t.db, subject, at(0))).toEqual({ allowed: true });
    const { pauses, seconds } = await attemptPatiently(subject, 7);
    expect(pauses).toEqual([0, 0, 0, 1, 2, 4, 8]);
    // the seventh attempt was at second 7 and set a pause of 8
    expect(seconds).toBe(15);
    expect(await checkThrottle(t.db, subject, at(7))).toEqual({ allowed: false, retryAfter: 8 });
    expect(await checkThrottle(t.db, subject, at(14))).toEqual({ allowed: false, retryAfter: 1 });
    expect(await checkThrottle(t.db, subject, at(15))).toEqual({ allowed: true });
  });

  it("an attempt inside the pause is refused with 429 and the seconds to wait, and is not counted", async () => {
    const subject = subjectFor("b");
    const { last, seconds } = await attemptPatiently(subject, 6);
    expect(last).toEqual({ failures: 6, retryAfter: 4 });
    const early = seconds - 4;
    await expect(beginAttempt(t.db, subject, "member_login", at(early))).rejects.toMatchObject({ code: "rate_limited", status: 429, retryAfter: 4 });
    await expect(beginAttempt(t.db, subject, "member_login", at(early + 3))).rejects.toMatchObject({ code: "rate_limited", retryAfter: 1 });
    const row = await t.db.selectFrom("auth_throttle").select("failures").where("subject_hash", "=", subject).executeTakeFirstOrThrow();
    expect(row.failures).toBe(6);
    await expect(beginAttempt(t.db, subject, "member_login", at(seconds))).resolves.toEqual({ failures: 7, retryAfter: 8 });
  });

  it("THE GATE: of 25 guesses arriving together when a pause ends, exactly one gets to the hash", async () => {
    const subject = subjectFor("gate");
    const { seconds } = await attemptPatiently(subject, 8);
    const results = await Promise.allSettled(Array.from({ length: 25 }, () => beginAttempt(t.db, subject, "member_login", at(seconds))));
    const passed = results.filter((result) => result.status === "fulfilled");
    const refused = results.filter((result) => result.status === "rejected");
    expect(passed).toHaveLength(1);
    expect(refused).toHaveLength(24);
    for (const result of refused) expect((result as PromiseRejectedResult).reason).toMatchObject({ code: "rate_limited" });
    const row = await t.db.selectFrom("auth_throttle").select("failures").where("subject_hash", "=", subject).executeTakeFirstOrThrow();
    // only the one that passed was counted
    expect(row.failures).toBe(9);
  });

  it("from a clean slate, a parallel burst gets the three free attempts and one more, never the whole burst", async () => {
    const subject = subjectFor("burst");
    const results = await Promise.allSettled(Array.from({ length: 25 }, () => beginAttempt(t.db, subject, "member_login", at(0))));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(4);
  });

  it("never becomes a lock: after hundreds of attempts the wait is still fifteen minutes", async () => {
    const subject = subjectFor("c");
    const { last, seconds } = await attemptPatiently(subject, 60);
    expect(last).toEqual({ failures: 60, retryAfter: 900 });
    expect(await checkThrottle(t.db, subject, at(seconds))).toEqual({ allowed: true });
    expect(throttleDelaySeconds(10_000)).toBe(900);
  });

  it("the pause the database computes is the one the code documents", async () => {
    const subject = subjectFor("sql");
    const { pauses } = await attemptPatiently(subject, 18);
    expect(pauses).toEqual(Array.from({ length: 18 }, (_unused, index) => throttleDelaySeconds(index + 1)));
    const row = await t.db.selectFrom("auth_throttle").select(["last_failure_at", "next_allowed_at"]).where("subject_hash", "=", subject).executeTakeFirstOrThrow();
    expect((row.next_allowed_at.getTime() - row.last_failure_at.getTime()) / 1000).toBe(throttleDelaySeconds(18));
  });

  it("a stranger on another network does not slow the owner down", async () => {
    const attacker = subjectFor("d", "198.51.100.0/24");
    const owner = subjectFor("d", "203.0.113.0/24");
    const { seconds } = await attemptPatiently(attacker, 20);
    expect((await checkThrottle(t.db, attacker, at(seconds - 1))).allowed).toBe(false);
    expect(await checkThrottle(t.db, owner, at(seconds - 1))).toEqual({ allowed: true });
    await expect(beginAttempt(t.db, owner, "member_login", at(seconds - 1))).resolves.toEqual({ failures: 1, retryAfter: 0 });
  });

  it("the right password wipes the slate", async () => {
    const subject = subjectFor("e");
    const { seconds } = await attemptPatiently(subject, 8);
    await clearThrottle(t.db, subject);
    expect(await checkThrottle(t.db, subject, at(seconds - 1))).toEqual({ allowed: true });
    expect((await beginAttempt(t.db, subject, "member_login", at(seconds - 1))).failures).toBe(1);
  });

  it("starts from zero after a quiet day, and old rows are swept", async () => {
    const subject = subjectFor("f");
    await attemptPatiently(subject, 9);
    const wednesday = new Date("2026-12-02T15:00:00Z");
    expect(await beginAttempt(t.db, subject, "member_login", wednesday)).toEqual({ failures: 1, retryAfter: 0 });
    const before = await t.db.selectFrom("auth_throttle").select("subject_hash").execute();
    const swept = await sweepThrottle(t.db, new Date("2026-12-10T15:00:00Z"));
    expect(swept).toBe(before.length);
    expect(await t.db.selectFrom("auth_throttle").select("subject_hash").execute()).toHaveLength(0);
  });

  it("stores nothing that can be read back", async () => {
    const subject = subjectFor("1032456789");
    await beginAttempt(t.db, subject, "member_login", new Date());
    const rows = await t.db.selectFrom("auth_throttle").selectAll().execute();
    expect(JSON.stringify(rows.map((row) => ({ ...row, subject_hash: row.subject_hash.toString("hex") })))).not.toContain("1032456789");
    expect(rows.every((row) => row.subject_hash.length === 32)).toBe(true);
  });
});
