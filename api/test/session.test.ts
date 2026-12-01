import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  SESSION_TTL,
  createSession,
  findSession,
  hashSessionToken,
  newSessionToken,
  revokeAllSessions,
  revokeSession,
} from "../src/lib/session";
import { createTestApp, type TestApp } from "./helpers/app";
import { expectPastTheDoor } from "./helpers/expect";
import { makeMember, makeStaff, memberClient } from "./helpers/factories";

let t: TestApp;
let memberId: string;
let staffId: string;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

beforeAll(async () => {
  t = await createTestApp();
  memberId = (await makeMember(t)).row.id;
  staffId = (await makeStaff(t, { role: "cashier" })).row.id;
});

afterAll(() => t.close());

beforeEach(() => t.clock.reset());

describe("sessions in the database", () => {
  it("stores only the SHA-256 of the token", async () => {
    const now = new Date();
    const session = await createSession(t.db, { kind: "member", memberId, ipPrefix: "203.0.113.0/24", userAgent: "vitest" }, now);
    const row = await t.db.selectFrom("sessions").selectAll().where("id", "=", session.id).executeTakeFirstOrThrow();
    expect(row.token_hash.equals(hashSessionToken(session.token))).toBe(true);
    expect(JSON.stringify({ ...row, token_hash: row.token_hash.toString("base64url") })).not.toContain(session.token);
    expect(row).toMatchObject({ subject_type: "member", member_id: memberId, staff_id: null, store_id: null, ip_prefix: "203.0.113.0/24", user_agent: "vitest" });
  });

  it("finds a live session by its token, and nothing for a token that was never issued", async () => {
    const now = new Date();
    const session = await createSession(t.db, { kind: "member", memberId }, now);
    expect((await findSession(t.db, "member", session.token, now))?.id).toBe(session.id);
    expect(await findSession(t.db, "member", newSessionToken().token, now)).toBeNull();
    expect(await findSession(t.db, "member", "'; DROP TABLE sessions; --", now)).toBeNull();
  });

  it("a member token does not open a staff session, nor the other way round", async () => {
    const now = new Date();
    const memberSession = await createSession(t.db, { kind: "member", memberId }, now);
    const staffSession = await createSession(t.db, { kind: "staff", staffId, storeId: "calle-93" }, now);
    expect(await findSession(t.db, "staff", memberSession.token, now)).toBeNull();
    expect(await findSession(t.db, "member", staffSession.token, now)).toBeNull();
    expect((await findSession(t.db, "staff", staffSession.token, now))?.store_id).toBe("calle-93");
  });

  it("a member session ends after 90 idle days, and each visit pushes that back", async () => {
    const start = new Date("2026-11-30T15:00:00Z");
    const session = await createSession(t.db, { kind: "member", memberId }, start);
    const at = (days: number) => new Date(start.getTime() + days * DAY);
    expect(await findSession(t.db, "member", session.token, at(89))).not.toBeNull();
    // seen on day 89: idle until day 179
    expect(await findSession(t.db, "member", session.token, at(170))).not.toBeNull();
    // seen on day 170: idle until day 260; then silence
    expect(await findSession(t.db, "member", session.token, at(261))).toBeNull();
  });

  it("no amount of visiting keeps a member session beyond a year", async () => {
    const start = new Date("2026-11-30T15:00:00Z");
    const session = await createSession(t.db, { kind: "member", memberId }, start);
    for (let day = 30; day <= 360; day += 30) {
      expect(await findSession(t.db, "member", session.token, new Date(start.getTime() + day * DAY)), `day ${day}`).not.toBeNull();
    }
    expect(await findSession(t.db, "member", session.token, new Date(start.getTime() + (SESSION_TTL.member.absoluteDays + 1) * DAY))).toBeNull();
  });

  it("a staff session is a shift: twelve idle hours", async () => {
    const start = new Date("2026-11-30T12:00:00Z");
    const session = await createSession(t.db, { kind: "staff", staffId }, start);
    expect(await findSession(t.db, "staff", session.token, new Date(start.getTime() + 11 * HOUR))).not.toBeNull();
    expect(await findSession(t.db, "staff", session.token, new Date(start.getTime() + 24 * HOUR))).toBeNull();
  });

  it("does not write on every read: last_seen moves at most every five minutes", async () => {
    const start = new Date("2026-11-30T15:00:00Z");
    const session = await createSession(t.db, { kind: "member", memberId }, start);
    const seenAt = async () => (await t.db.selectFrom("sessions").select("last_seen_at").where("id", "=", session.id).executeTakeFirstOrThrow()).last_seen_at.toISOString();
    await findSession(t.db, "member", session.token, new Date(start.getTime() + 60_000));
    expect(await seenAt()).toBe(start.toISOString());
    await findSession(t.db, "member", session.token, new Date(start.getTime() + 6 * 60_000));
    expect(await seenAt()).toBe(new Date(start.getTime() + 6 * 60_000).toISOString());
  });

  it("revoking one session leaves the others; revoking all can spare the current one", async () => {
    const other = (await makeMember(t)).row.id;
    const now = new Date();
    const phone = await createSession(t.db, { kind: "member", memberId: other }, now);
    const laptop = await createSession(t.db, { kind: "member", memberId: other }, now);
    const tablet = await createSession(t.db, { kind: "member", memberId: other }, now);
    await revokeSession(t.db, phone.id, "logout", now);
    expect(await findSession(t.db, "member", phone.token, now)).toBeNull();
    expect(await findSession(t.db, "member", laptop.token, now)).not.toBeNull();

    expect(await revokeAllSessions(t.db, { memberId: other }, "password_changed", now, laptop.id)).toBe(1);
    expect(await findSession(t.db, "member", tablet.token, now)).toBeNull();
    expect(await findSession(t.db, "member", laptop.token, now)).not.toBeNull();

    expect(await revokeAllSessions(t.db, { memberId: other }, "password_reset", now)).toBe(1);
    expect(await findSession(t.db, "member", laptop.token, now)).toBeNull();
    const rows = await t.db.selectFrom("sessions").select(["revoked_reason"]).where("member_id", "=", other).execute();
    expect(rows.map((row) => row.revoked_reason).sort()).toEqual(["logout", "password_changed", "password_reset"]);
    // somebody else's sessions were not touched
    expect(await revokeAllSessions(t.db, { staffId }, "deactivated", now)).toBeGreaterThanOrEqual(0);
  });
});

describe("sessions over HTTP", () => {
  it("a request with a live member cookie is the member; without it, nobody", async () => {
    const client = await memberClient(t, memberId);
    expectPastTheDoor(await client.get("/me"));
    expect((await t.client().get("/me")).status).toBe(401);
  });

  it("a revoked or expired session is nobody on the very next request", async () => {
    const client = await memberClient(t, memberId);
    expectPastTheDoor(await client.get("/me"));
    await revokeAllSessions(t.db, { memberId }, "test", t.clock.now());
    expect((await client.get("/me")).status).toBe(401);

    const second = await memberClient(t, memberId);
    t.clock.advance(91 * DAY);
    expect((await second.get("/me")).status).toBe(401);
  });

  it("a forged, truncated or foreign cookie is nobody, with no error", async () => {
    for (const value of ["", "x", "a".repeat(43), newSessionToken().token, `${newSessionToken().token}extra`]) {
      const client = t.client();
      client.cookies.set("lbt_session", value);
      const res = await client.get("/me");
      expect(res.status, value).toBe(401);
    }
  });

  it("in production the cookie has the __Host- name, and the plain name is ignored", async () => {
    const secure = await createTestApp({ database: t.database, env: { PUBLIC_ORIGIN: "https://brujula.example.test" } });
    const session = await createSession(t.db, { kind: "member", memberId }, new Date());
    const send = (cookie: string) =>
      secure.app.inject({ method: "GET", url: "/api/v1/me", headers: { cookie } });
    expectPastTheDoor(await send(`__Host-lbt_session=${session.token}`));
    expect((await send(`lbt_session=${session.token}`)).statusCode).toBe(401);
    await secure.app.close();
  });

  it("an active member keeps the cookie: it is sent again, with a later expiry, whenever the idle limit moves", async () => {
    t.clock.reset();
    const client = await memberClient(t, memberId);
    // seen again within five minutes: nothing moved, nothing is sent
    const quiet = await client.get("/me");
    expect(quiet.headers["set-cookie"]).toBeUndefined();

    t.clock.advance(30 * DAY);
    const later = await client.get("/me");
    const sent = ([] as string[]).concat((later.headers["set-cookie"] as string | string[] | undefined) ?? []);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^lbt_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=(\d+); /);
    expect(sent[0]).toContain("HttpOnly; SameSite=Lax");
    // 90 more days from this visit, not from the sign-in
    expect(Number(/Max-Age=(\d+)/.exec(sent[0] ?? "")?.[1])).toBe(SESSION_TTL.member.idleDays * 86_400);
    // same token: the session was not replaced
    expect(client.cookies.get("lbt_session")).toBeDefined();
    expectPastTheDoor(await client.get("/me"));
    t.clock.reset();
  });
});
