import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createTestApp, type TestApp } from "../helpers/app";
import { makePilotStore, makeStaff, staffClient, TEST_PASSWORD } from "../helpers/factories";
import { audits, liveSessionsOf, login, MINUTE, sessionsOf, whoAmI } from "./helpers";

/** Staff sign-in, sign-out, who-am-I and the store a session works at. */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
});

afterEach(() => {
  t.clock.reset();
  t.ctx.ipLimiter.reset();
});
afterAll(() => t.close());

describe("signing in", () => {
  it("a cashier with one store: signed in, working at that store, with the cookie set", async () => {
    const person = await makeStaff(t, { role: "cashier", username: "ana.cajera", name: "Ana Cajera" });
    const client = t.client();
    const res = await login(client, { username: "ana.cajera", password: TEST_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.staff).toEqual({
      id: person.row.id,
      username: "ana.cajera",
      name: "Ana Cajera",
      role: "cashier",
      storeId: "calle-93",
      stores: [{ id: "calle-93", name: "Calle 93", city: "Bogotá", pilot: true }],
      mustChangePassword: false,
    });
    const cookie = String([res.headers["set-cookie"]].flat().join(";"));
    expect(cookie).toMatch(/lbt_staff=[\w-]{43}; Path=\/; .*HttpOnly; SameSite=Lax/);
    expect(res.text).not.toContain(TEST_PASSWORD);

    // the session is real: the counter answers
    expect((await client.get("/counter/today")).status).toBe(200);
    expect((await whoAmI(client)).body.staff).toEqual(res.body.staff);

    const [session] = await liveSessionsOf(t, person.row.id);
    expect(session).toMatchObject({ subject_type: "staff", store_id: "calle-93" });
    const [row] = await audits(t, "staff.login", { actorId: person.row.id });
    expect(row).toMatchObject({ actor_type: "staff", actor_role: "cashier", target_type: "session", target_id: session?.id, store_id: "calle-93" });
    const fresh = await t.db.selectFrom("staff_users").select("last_login_at").where("id", "=", person.row.id).executeTakeFirstOrThrow();
    expect(fresh.last_login_at).not.toBeNull();
  });

  it("the username is not case sensitive and forgives the spaces around it", async () => {
    await makeStaff(t, { username: "beto" });
    for (const username of ["BETO", " Beto "]) {
      expect((await login(t.client(), { username, password: TEST_PASSWORD })).status, username).toBe(200);
    }
  });

  it("somebody with several stores starts with none, sees them in display order, and may ask for one at sign-in", async () => {
    await makeStaff(t, { role: "store_lead", username: "lider.dos", storeIds: ["usaquen", "calle-93"] });
    const unchosen = await login(t.client(), { username: "lider.dos", password: TEST_PASSWORD });
    expect(unchosen.body.staff.storeId).toBeNull();
    expect(unchosen.body.staff.stores.map((store) => store.id)).toEqual(["calle-93", "usaquen"]);

    const chosen = await login(t.client(), { username: "lider.dos", password: TEST_PASSWORD, storeId: "usaquen" });
    expect(chosen.status).toBe(200);
    expect(chosen.body.staff.storeId).toBe("usaquen");
  });

  it("an admin gets every active store and no store of their own until they choose", async () => {
    await makeStaff(t, { role: "admin", username: "admin.uno" });
    const res = await login(t.client(), { username: "admin.uno", password: TEST_PASSWORD });
    expect(res.body.staff.role).toBe("admin");
    expect(res.body.staff.storeId).toBeNull();
    const ids = res.body.staff.stores.map((store) => store.id);
    expect(ids.slice(0, 4)).toEqual(["zona-g", "calle-93", "calle-85", "usaquen"]);
    expect(ids).toContain("provenza");
    // Cartagena is closed until it launches
    expect(ids).not.toContain("getsemani");
    const anywhere = await login(t.client(), { username: "admin.uno", password: TEST_PASSWORD, storeId: "calle-85" });
    expect(anywhere.body.staff.storeId).toBe("calle-85");
  });

  it("403 store_scope when the store asked for is not one of theirs, and no session is opened", async () => {
    const person = await makeStaff(t, { username: "carla" });
    const client = t.client();
    for (const storeId of ["zona-g", "no-existe"]) {
      const res = await login(client, { username: "carla", password: TEST_PASSWORD, storeId });
      expect(res.status, storeId).toBe(403);
      expect(res.error?.code).toBe("store_scope");
    }
    expect(client.cookies.size).toBe(0);
    expect(await sessionsOf(t, person.row.id)).toHaveLength(0);
    // said only to somebody who knows the password
    const guess = await login(client, { username: "carla", password: "otra clave cualquiera", storeId: "zona-g" });
    expect(guess.error?.code).toBe("invalid_credentials");
  });

  it("signing in again from the same browser closes the session it had", async () => {
    const person = await makeStaff(t, { username: "dora" });
    const client = t.client();
    await login(client, { username: "dora", password: TEST_PASSWORD });
    await login(client, { username: "dora", password: TEST_PASSWORD });
    const sessions = await sessionsOf(t, person.row.id);
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((session) => session.revoked_at === null)).toHaveLength(1);
    expect(sessions.find((session) => session.revoked_at !== null)?.revoked_reason).toBe("replaced");
    expect((await whoAmI(client)).status).toBe(200);
  });
});

describe("what a sign-in is refused for", () => {
  it("401 invalid_credentials, the same answer, for a wrong password, an unknown username, a deactivated account and one with no password yet", async () => {
    const real = await makeStaff(t, { username: "elena" });
    await makeStaff(t, { username: "inactiva", active: false });
    await makeStaff(t, { username: "sin.clave", password: null, mustChangePassword: true });

    const wrong = await login(t.client(), { username: "elena", password: "no es esta clave" });
    expect(wrong.status).toBe(401);
    expect(wrong.error?.code).toBe("invalid_credentials");
    expect(wrong.headers["set-cookie"]).toBeUndefined();
    for (const body of [
      { username: "nadie.aqui", password: TEST_PASSWORD },
      { username: "inactiva", password: TEST_PASSWORD },
      { username: "sin.clave", password: TEST_PASSWORD },
      { username: "sin.clave", password: "" + "x" },
      { username: "esto no es un usuario!!", password: TEST_PASSWORD },
    ]) {
      const res = await login(t.client(), body);
      expect(res.status, body.username).toBe(401);
      expect({ ...res.error, requestId: null }).toEqual({ ...wrong.error, requestId: null });
    }

    const failed = await audits(t, "staff.login_failed", { targetId: real.row.id });
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ actor_type: "staff", actor_id: null });
    // an unknown account is on record too, with nobody to name and nothing that was typed
    const all = JSON.stringify(await audits(t, "staff.login_failed"));
    expect(all).not.toContain("nadie.aqui");
    expect(all).not.toContain(TEST_PASSWORD);
  });

  it("400 validation_failed for a body without its fields: nothing is hashed and nothing is counted", async () => {
    const client = t.client();
    const counted = (await t.db.selectFrom("auth_throttle").select("kind").execute()).length;
    const empty = await login(client, {});
    expect(empty.status).toBe(400);
    expect(empty.error).toMatchObject({ code: "validation_failed", fields: { username: "required", password: "required" } });
    const extra = await login(client, { username: "elena", password: TEST_PASSWORD, role: "admin" });
    expect(extra.error).toMatchObject({ code: "validation_failed", fields: { role: "unknown" } });
    expect(await t.db.selectFrom("auth_throttle").select("kind").execute()).toHaveLength(counted);
  });

  it("wrong passwords slow that username down from that network: 429 with the seconds to wait, even for the right password", async () => {
    await makeStaff(t, { username: "fabio" });
    const network = { ip: "203.0.113.50" };
    // Three free guesses, then each failure doubles the pause. Ten failures in a row, waiting
    // out whatever pause is met on the way, leave a pause of about a minute behind them.
    let failures = 0;
    for (let attempt = 0; failures < 10 && attempt < 40; attempt += 1) {
      const res = await login(t.client(), { username: "fabio", password: `mala clave ${attempt}` }, network);
      if (res.status === 429) {
        expect(res.error?.code).toBe("rate_limited");
        t.clock.advance((res.error?.retryAfter ?? 1) * 1000 + 100);
      } else {
        expect(res.status).toBe(401);
        failures += 1;
      }
    }
    expect(failures).toBe(10);

    // the pause is not a wall around the right password: it holds for it too, from that network
    const right = await login(t.client(), { username: "fabio", password: TEST_PASSWORD }, { ip: "203.0.113.51" });
    expect(right.status).toBe(429);
    expect(right.error?.code).toBe("rate_limited");
    expect(right.error?.retryAfter).toBeGreaterThan(30);
    expect(right.error?.retryAfter).toBeLessThanOrEqual(64);
    expect(right.headers["retry-after"]).toBe(String(right.error?.retryAfter));

    // somebody else's guesses slow down nobody on another network: there is no way to lock a colleague out
    expect((await login(t.client(), { username: "fabio", password: TEST_PASSWORD }, { ip: "198.51.100.7" })).status).toBe(200);

    // and it passes: a quarter of an hour is the longest pause there is
    t.clock.advance(16 * MINUTE);
    expect((await login(t.client(), { username: "fabio", password: TEST_PASSWORD }, network)).status).toBe(200);
    // the right password wiped the slate
    expect((await login(t.client(), { username: "fabio", password: "mala otra vez" }, network)).status).toBe(401);
    expect((await login(t.client(), { username: "fabio", password: TEST_PASSWORD }, network)).status).toBe(200);
  });

  it("403 csrf_failed for a sign-in a foreign page sends", async () => {
    await makeStaff(t, { username: "gloria" });
    const res = await login(t.client(), { username: "gloria", password: TEST_PASSWORD }, { bare: true });
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("csrf_failed");
  });
});

describe("who am I", () => {
  it("401 without a session; with one, the person, their role and their stores", async () => {
    expect((await whoAmI(t.client())).status).toBe(401);
    const person = await makeStaff(t, { role: "store_lead", storeIds: ["calle-93", "zona-g"] });
    const res = await whoAmI(await staffClient(t, person.row.id, "zona-g"));
    expect(res.status).toBe(200);
    expect(res.body.staff).toMatchObject({ id: person.row.id, role: "store_lead", storeId: "zona-g", mustChangePassword: false });
    expect(res.body.staff.stores.map((store) => store.id)).toEqual(["zona-g", "calle-93"]);
  });

  it("a store that was closed, or taken from the person, is no longer offered and no longer the session's", async () => {
    const person = await makeStaff(t, { role: "store_lead", storeIds: ["calle-93", "calle-85"] });
    const client = await staffClient(t, person.row.id, "calle-85");
    await t.db.deleteFrom("staff_stores").where("staff_id", "=", person.row.id).where("store_id", "=", "calle-85").execute();
    const res = await whoAmI(client);
    expect(res.body.staff.storeId).toBeNull();
    expect(res.body.staff.stores.map((store) => store.id)).toEqual(["calle-93"]);
  });
});

describe("choosing the store", () => {
  it("a lead with two stores chooses one, and the counter then works there", async () => {
    const person = await makeStaff(t, { role: "store_lead", username: "hugo", storeIds: ["calle-93", "zona-g"] });
    const client = t.client();
    await login(client, { username: "hugo", password: TEST_PASSWORD });
    const before = await client.get("/counter/today");
    expect(before.status).toBe(409);
    expect(before.error?.code).toBe("store_required");

    const res = await client.put<{ staff: { storeId: string } }>("/staff/me/store", { storeId: "zona-g" });
    expect(res.status).toBe(200);
    expect(res.body.staff.storeId).toBe("zona-g");
    expect((await client.get<{ storeId: string }>("/counter/today")).body.storeId).toBe("zona-g");
    expect((await whoAmI(client)).body.staff.storeId).toBe("zona-g");

    const rows = await audits(t, "staff.store_selected", { actorId: person.row.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target_type: "store", target_id: "zona-g", store_id: "zona-g", actor_role: "store_lead" });
    expect(rows[0]?.details).toEqual({ previousStoreId: null });

    // the same store again changes nothing; another one is a second line
    await client.put("/staff/me/store", { storeId: "zona-g" });
    expect(await audits(t, "staff.store_selected", { actorId: person.row.id })).toHaveLength(1);
    expect((await client.put("/staff/me/store", { storeId: "calle-93" })).status).toBe(200);
    const moved = await audits(t, "staff.store_selected", { actorId: person.row.id });
    expect(moved[1]?.details).toEqual({ previousStoreId: "zona-g" });
  });

  it("only this session moves: the same person at another till stays where they were", async () => {
    const person = await makeStaff(t, { role: "store_lead", storeIds: ["calle-93", "zona-g"] });
    const here = await staffClient(t, person.row.id, "calle-93");
    const there = await staffClient(t, person.row.id, "calle-93");
    await here.put("/staff/me/store", { storeId: "zona-g" });
    expect((await whoAmI(there)).body.staff.storeId).toBe("calle-93");
  });

  it("403 store_scope for a store that is not theirs, does not exist or was closed: one answer", async () => {
    const person = await makeStaff(t, { role: "cashier", storeIds: ["calle-93", "usaquen"] });
    const client = await staffClient(t, person.row.id, "calle-93");
    await t.db.updateTable("stores").set({ active: false }).where("id", "=", "usaquen").execute();
    try {
      const answers = [];
      for (const storeId of ["zona-g", "no-existe", "usaquen"]) {
        const res = await client.put("/staff/me/store", { storeId });
        expect(res.status, storeId).toBe(403);
        expect(res.error?.code).toBe("store_scope");
        answers.push({ ...res.error, requestId: null });
      }
      expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
      expect((await whoAmI(client)).body.staff.storeId).toBe("calle-93");

      // an admin may work at any store that is open, and at none that is closed
      const admin = await staffClient(t, (await makeStaff(t, { role: "admin" })).row.id, null);
      expect((await admin.put("/staff/me/store", { storeId: "calle-85" })).status).toBe(200);
      expect((await admin.put("/staff/me/store", { storeId: "usaquen" })).error?.code).toBe("store_scope");
    } finally {
      await t.db.updateTable("stores").set({ active: true }).where("id", "=", "usaquen").execute();
    }
  });

  it("400 for a body that is not a store id, 401 without a session", async () => {
    const client = await staffClient(t, (await makeStaff(t)).row.id, "calle-93");
    const res = await client.put("/staff/me/store", { storeId: "Calle 93" });
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed", fields: { storeId: "invalid" } });
    expect((await client.put("/staff/me/store", {})).error).toMatchObject({ fields: { storeId: "required" } });
    expect((await t.client().put("/staff/me/store", { storeId: "calle-93" })).status).toBe(401);
  });
});

describe("signing out", () => {
  it("closes the session, clears the cookie and leaves a line; the session is dead even if the cookie was kept", async () => {
    const person = await makeStaff(t, { username: "irene" });
    const client = t.client();
    await login(client, { username: "irene", password: TEST_PASSWORD });
    const kept = [...client.cookies.entries()][0]!;

    const res = await client.post("/staff/auth/logout");
    expect(res.status).toBe(204);
    expect(res.text).toBe("");
    expect(String([res.headers["set-cookie"]].flat().join(";"))).toMatch(/lbt_staff=; Path=\/; Max-Age=0/);
    expect(client.cookies.size).toBe(0);
    expect((await whoAmI(client)).status).toBe(401);

    const [session] = await sessionsOf(t, person.row.id);
    expect(session?.revoked_reason).toBe("logout");
    const copy = t.client();
    copy.cookies.set(kept[0], kept[1]);
    expect((await whoAmI(copy)).status).toBe(401);

    const rows = await audits(t, "staff.logout", { actorId: person.row.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_role: "cashier", target_type: "session", target_id: session?.id, store_id: "calle-93" });
  });

  it("is 204 for somebody who was not signed in, and writes nothing", async () => {
    const before = (await audits(t, "staff.logout")).length;
    const res = await t.client().post("/staff/auth/logout");
    expect(res.status).toBe(204);
    expect((await audits(t, "staff.logout")).length).toBe(before);
  });

  it("closes only the session of this browser", async () => {
    const person = await makeStaff(t);
    const here = await staffClient(t, person.row.id);
    const there = await staffClient(t, person.row.id);
    await here.post("/staff/auth/logout");
    expect((await whoAmI(there)).status).toBe(200);
  });
});
