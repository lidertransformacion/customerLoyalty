import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ENFORCED_STAFF_ROLES } from "@/src/contract/api";

import { revokeAllSessions } from "../../src/lib/session";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeMember, makePilotStore, makeStaff, memberClient, setFlag, staffClient } from "../helpers/factories";
import { deviceRow, expoToken } from "./helpers";

/**
 * `PUT /me/push-devices` and `POST /me/push-devices/unregister` (schema 15): who may call them,
 * the upsert by token, a token that moves to another member, unregistering, and the sessions that
 * take their devices with them.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
});

afterAll(() => t.close());

beforeEach(async () => {
  await setFlag(t, "push_notifications", true);
});

async function signedIn(): Promise<{ id: string; client: TestClient }> {
  const member = await makeMember(t);
  return { id: member.row.id, client: await memberClient(t, member.row.id) };
}

function register(client: TestClient, token: string, extra: Record<string, unknown> = {}) {
  return client.put<{ registered: true }>("/me/push-devices", { token, platform: "ios", ...extra });
}

function unregister(client: TestClient, token: string) {
  return client.post<{ unregistered: boolean }>("/me/push-devices/unregister", { token });
}

describe("who may call them", () => {
  it("without a session: 401 for both", async () => {
    const anonymous = t.client();
    expect((await register(anonymous, expoToken())).status).toBe(401);
    expect((await unregister(anonymous, expoToken())).error?.code).toBe("unauthenticated");
  });

  it.each(ENFORCED_STAFF_ROLES)("as %s: 401, staff are nobody on a member route", async (role) => {
    const person = await makeStaff(t, { role });
    const client = await staffClient(t, person.row.id, "calle-93");
    const res = await register(client, expoToken());
    expect(res.status).toBe(401);
    expect(res.error?.code).toBe("unauthenticated");
    expect((await unregister(client, expoToken())).status).toBe(401);
  });

  it("a signed-in member: 200 for both", async () => {
    const ana = await signedIn();
    const token = expoToken();
    expect(await register(ana.client, token)).toMatchObject({ status: 200, body: { registered: true } });
    expect(await unregister(ana.client, token)).toMatchObject({ status: 200, body: { unregistered: true } });
  });

  it("with the flag off: 403 feature_off for both", async () => {
    const ana = await signedIn();
    await setFlag(t, "push_notifications", false);
    const res = await register(ana.client, expoToken());
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("feature_off");
    expect((await unregister(ana.client, expoToken())).error?.code).toBe("feature_off");
  });
});

describe("registering", () => {
  it("keeps the token under the member and the session; again is an upsert", async () => {
    const ana = await signedIn();
    const token = expoToken();
    expect((await register(ana.client, token, { appVersion: "1.0.0+3" })).status).toBe(200);
    const first = await deviceRow(t, token);
    expect(first).toMatchObject({ member_id: ana.id, platform: "ios", app_version: "1.0.0+3", revoked_at: null });
    const session = await t.db.selectFrom("sessions").select("id").where("member_id", "=", ana.id).executeTakeFirstOrThrow();
    expect(first?.session_id).toBe(session.id);

    t.clock.advance(60_000);
    expect((await register(ana.client, token, { platform: "android" })).status).toBe(200);
    const rows = await t.db.selectFrom("push_devices").selectAll().where("member_id", "=", ana.id).execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: first?.id, platform: "android", app_version: null });
    expect(rows[0]!.last_seen_at.getTime()).toBeGreaterThan(first!.last_seen_at.getTime());
    t.clock.reset();
  });

  it("brings a revoked token back", async () => {
    const ana = await signedIn();
    const token = expoToken();
    await register(ana.client, token);
    await unregister(ana.client, token);
    expect((await deviceRow(t, token))?.revoked_reason).toBe("unregistered");
    await register(ana.client, token);
    expect(await deviceRow(t, token)).toMatchObject({ revoked_at: null, revoked_reason: null });
  });

  it("moves a token another member held to the caller", async () => {
    const ana = await signedIn();
    const beto = await signedIn();
    const token = expoToken();
    await register(ana.client, token);
    await register(beto.client, token);
    const row = await deviceRow(t, token);
    expect(row?.member_id).toBe(beto.id);
    expect(await t.db.selectFrom("push_devices").select("id").where("member_id", "=", ana.id).execute()).toHaveLength(0);
  });

  it.each([
    ["not an Expo token", { token: "fcm:abcdefghijklmnopqrstuvwxyz" }],
    ["too long", { token: `ExponentPushToken[${"a".repeat(250)}]` }],
    ["too short", { token: "ExpoPushToken[a]" }],
    ["a platform that is not a phone", { platform: "web" }],
    ["a version with spaces", { appVersion: "1.0 beta" }],
    ["an unknown field", { cedula: "1020304050" }],
  ])("refuses %s (400)", async (_name, change) => {
    const ana = await signedIn();
    const res = await ana.client.put("/me/push-devices", { token: expoToken(), platform: "ios", ...change });
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe("validation_failed");
  });

  it("accepts the newer ExpoPushToken spelling", async () => {
    const ana = await signedIn();
    const token = `ExpoPushToken[${crypto.randomUUID()}]`;
    expect((await register(ana.client, token)).status).toBe(200);
  });
});

describe("unregistering", () => {
  it("revokes the caller's own token, never another member's", async () => {
    const ana = await signedIn();
    const beto = await signedIn();
    const token = expoToken();
    await register(ana.client, token);

    expect((await unregister(beto.client, token)).body).toEqual({ unregistered: false });
    expect((await deviceRow(t, token))?.revoked_at).toBeNull();

    expect((await unregister(ana.client, token)).body).toEqual({ unregistered: true });
    expect(await deviceRow(t, token)).toMatchObject({ revoked_reason: "unregistered" });
    // again: still theirs, nothing changes
    expect((await unregister(ana.client, token)).body).toEqual({ unregistered: true });
    expect((await unregister(ana.client, expoToken())).body).toEqual({ unregistered: false });
  });
});

describe("sessions take their devices with them", () => {
  it("signing out revokes the devices of that session only", async () => {
    const member = await makeMember(t);
    const phone = await memberClient(t, member.row.id);
    const tablet = await memberClient(t, member.row.id);
    const phoneToken = expoToken();
    const tabletToken = expoToken();
    await register(phone, phoneToken);
    await register(tablet, tabletToken);

    expect((await phone.post("/auth/logout")).status).toBe(204);
    expect(await deviceRow(t, phoneToken)).toMatchObject({ revoked_reason: "logout" });
    expect((await deviceRow(t, tabletToken))?.revoked_at).toBeNull();
  });

  it("a suspension closes every session and revokes every device", async () => {
    const member = await makeMember(t);
    const one = expoToken();
    const two = expoToken();
    await register(await memberClient(t, member.row.id), one);
    await register(await memberClient(t, member.row.id), two);
    const admin = await makeStaff(t, { role: "admin", storeIds: [] });
    const panel = await staffClient(t, admin.row.id, "calle-93");
    const res = await panel.post(`/admin/members/${member.row.id}/status`, { status: "suspended", reason: "Prueba de suspensión" });
    expect(res.status).toBe(200);
    expect(await deviceRow(t, one)).toMatchObject({ revoked_reason: "member_suspended" });
    expect(await deviceRow(t, two)).toMatchObject({ revoked_reason: "member_suspended" });
  });

  it("closing all but the current session (a password change) keeps that session's device", async () => {
    const member = await makeMember(t);
    const here = await memberClient(t, member.row.id);
    const elsewhere = await memberClient(t, member.row.id);
    const hereToken = expoToken();
    const elsewhereToken = expoToken();
    await register(here, hereToken);
    await register(elsewhere, elsewhereToken);
    const kept = (await deviceRow(t, hereToken))!.session_id!;

    await revokeAllSessions(t.db, { memberId: member.row.id }, "password_changed", t.clock.now(), kept);
    expect((await deviceRow(t, hereToken))?.revoked_at).toBeNull();
    expect(await deviceRow(t, elsewhereToken)).toMatchObject({ revoked_reason: "password_changed" });

    await revokeAllSessions(t.db, { memberId: member.row.id }, "password_reset", t.clock.now());
    expect(await deviceRow(t, hereToken)).toMatchObject({ revoked_reason: "password_reset" });
  });
});
