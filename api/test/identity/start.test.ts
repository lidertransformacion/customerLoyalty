import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { IDENTITY_ATTEMPTS_PER_DAY, IDENTITY_CONSENT_VERSION, IDENTITY_SESSION_EXPIRY_MINUTES } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { setFlag } from "../helpers/factories";
import { audits, standAtNoon } from "../counter/helpers";
import { CONSENT, createFakeIdentityProvider, eventsOf, identityMember, identityOn, levelOf, readIdentity, readSession, sessionRow, start, type FakeIdentityProvider } from "./helpers";

/**
 * `GET /me/identity`, `POST /me/identity/sessions` and `GET /me/identity/sessions/:id` with a fake
 * provider plugged in at the same seam Didit uses: consent, idempotency, one open session, the
 * attempts of the day, expiry, polling and whose session is whose.
 */

let t: TestApp;
let fake: FakeIdentityProvider;

beforeAll(async () => {
  fake = createFakeIdentityProvider();
  t = await createTestApp({ identity: fake });
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  standAtNoon(t);
  fake.decisions.clear();
  fake.failFetch = false;
  fake.failNextCreate = false;
  await identityOn(t);
});

const MINUTE = 60_000;

describe("GET /me/identity", () => {
  it("says the level, that it is enabled, the provider, no attempt yet, three left and the consent version", async () => {
    const member = await identityMember(t);
    const res = await readIdentity(member.client);
    expect(res.status).toBe(200);
    expect(res.body.identity).toEqual({
      verificationLevel: 0,
      enabled: true,
      provider: "fakeid",
      latest: null,
      attemptsLeftToday: IDENTITY_ATTEMPTS_PER_DAY,
      consentVersion: IDENTITY_CONSENT_VERSION,
    });
  });

  it("with the flag off every identity route of the member is 403 feature_off", async () => {
    const member = await identityMember(t);
    await setFlag(t, "identity_verification", false);
    for (const res of [await readIdentity(member.client), await start(member.client), await readSession(member.client, randomUUID())]) {
      expect(res.status).toBe(403);
      expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "identity_verification" } });
    }
  });
});

describe("POST /me/identity/sessions", () => {
  it("without the consent ticked, or with an older text, is 422 consent_required and creates nothing", async () => {
    const member = await identityMember(t);
    const unticked = await start(member.client, { acceptBiometrics: false, consentVersion: IDENTITY_CONSENT_VERSION });
    expect(unticked.status).toBe(422);
    expect(unticked.error).toMatchObject({ code: "consent_required", fields: { acceptBiometrics: "required" } });
    const old = await start(member.client, { acceptBiometrics: true, consentVersion: "biometria-2020-01-01" });
    expect(old.status).toBe(422);
    expect(old.error).toMatchObject({ code: "consent_required", fields: { consentVersion: "outdated" } });
    const missing = await start(member.client, {});
    expect(missing.status).toBe(400);
    expect(await t.db.selectFrom("identity_sessions").select("id").where("member_id", "=", member.id).execute()).toHaveLength(0);
    expect(await t.db.selectFrom("consents").select("id").where("member_id", "=", member.id).where("purpose", "=", "biometrics").execute()).toHaveLength(0);
  });

  it("with the consent: a pending session, the provider's page, the consent row with its text version, and the audit lines", async () => {
    const member = await identityMember(t);
    const res = await start(member.client);
    expect(res.status, JSON.stringify(res.error)).toBe(201);
    const id = res.body.session.id;
    expect(res.body).toEqual({
      session: { id, status: "pending", createdAt: expect.any(String), decidedAt: null, reason: null },
      next: { kind: "redirect", url: `https://verify.example/s/fid_${id}` },
    });
    const row = await sessionRow(t, id);
    expect(row).toMatchObject({ status: "pending", provider: "fakeid", provider_session_id: `fid_${id}`, consent_version: IDENTITY_CONSENT_VERSION });
    expect(row.expires_at.getTime() - row.created_at.getTime()).toBe(IDENTITY_SESSION_EXPIRY_MINUTES * MINUTE);
    const consent = await t.db.selectFrom("consents").selectAll().where("member_id", "=", member.id).where("purpose", "=", "biometrics").executeTakeFirstOrThrow();
    expect(consent).toMatchObject({ granted: true, text_version: IDENTITY_CONSENT_VERSION, policy_version: "test-1" });
    expect(row.consent_id).toBe(consent.id);
    expect(await audits(t, "identity.session_started", { targetId: id })).toHaveLength(1);
    expect((await eventsOf(t, id)).map((event) => event.source)).toEqual(["create"]);
  });

  it("is idempotent: the same key returns the same session and redirect, and spends one attempt and one consent", async () => {
    const member = await identityMember(t);
    const key = randomUUID();
    const first = await start(member.client, CONSENT, key);
    const again = await start(member.client, CONSENT, key);
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    expect(fake.created.filter((id) => id === `fid_${first.body.session.id}`)).toHaveLength(1);
    expect(await t.db.selectFrom("consents").select("id").where("member_id", "=", member.id).where("purpose", "=", "biometrics").execute()).toHaveLength(1);
    expect((await readIdentity(member.client)).body.identity.attemptsLeftToday).toBe(IDENTITY_ATTEMPTS_PER_DAY - 1);
  });

  it("one open session at a time: a new key while one is pending answers that one, without a second attempt", async () => {
    const member = await identityMember(t);
    const first = await start(member.client);
    const second = await start(member.client);
    expect(second.status).toBe(201);
    expect(second.body.session.id).toBe(first.body.session.id);
    expect(second.body.next).toEqual(first.body.next);
    expect(await t.db.selectFrom("identity_sessions").select("id").where("member_id", "=", member.id).execute()).toHaveLength(1);
    expect((await readIdentity(member.client)).body.identity).toMatchObject({ attemptsLeftToday: IDENTITY_ATTEMPTS_PER_DAY - 1, latest: { id: first.body.session.id, status: "pending" } });
  });

  it("three attempts a Bogotá day, then 429 identity_attempts_exhausted until midnight; the next day there are three again", async () => {
    const member = await identityMember(t);
    for (let attempt = 0; attempt < IDENTITY_ATTEMPTS_PER_DAY; attempt += 1) {
      const res = await start(member.client);
      expect(res.status).toBe(201);
      fake.decisions.set(`fid_${res.body.session.id}`, { status: "declined", reason: "face_mismatch" });
      t.clock.advance(6_000);
      expect((await readSession(member.client, res.body.session.id)).body.session.status).toBe("declined");
    }
    const refused = await start(member.client);
    expect(refused.status).toBe(429);
    expect(refused.error?.code).toBe("identity_attempts_exhausted");
    // standing at noon in Bogotá: twelve hours to midnight (less the moments this test took)
    expect(refused.error?.retryAfter).toBeGreaterThan(12 * 3600 - 60);
    expect(refused.error?.retryAfter).toBeLessThanOrEqual(12 * 3600);
    expect(refused.headers["retry-after"]).toBe(String(refused.error?.retryAfter));
    expect((await readIdentity(member.client)).body.identity.attemptsLeftToday).toBe(0);
    t.clock.advance(24 * 60 * MINUTE);
    expect((await readIdentity(member.client)).body.identity.attemptsLeftToday).toBe(IDENTITY_ATTEMPTS_PER_DAY);
    expect((await start(member.client)).status).toBe(201);
  });

  it("a provider that fails to start leaves the session error (provider_error), answers next none, and costs no attempt", async () => {
    const member = await identityMember(t);
    fake.failNextCreate = true;
    const res = await start(member.client);
    expect(res.status).toBe(201);
    expect(res.body.session).toMatchObject({ status: "error", reason: "provider_error" });
    expect(res.body.next).toEqual({ kind: "none" });
    expect((await readIdentity(member.client)).body.identity.attemptsLeftToday).toBe(IDENTITY_ATTEMPTS_PER_DAY);
    expect((await start(member.client)).body.next.kind).toBe("redirect");
  });

  it("a member already at level 2 is 409 identity_already_verified", async () => {
    const member = await identityMember(t, { verificationLevel: 1 });
    await t.db.updateTable("members").set({ verification_level: 2, identity_verified_at: t.clock.now(), identity_verified_via: "in_person" }).where("id", "=", member.id).execute();
    const res = await start(member.client);
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("identity_already_verified");
  });

  it("without a published policy the consent cannot be recorded: 409 policy_outdated", async () => {
    const own = await createTestApp({ identity: createFakeIdentityProvider() });
    try {
      await setFlag(own, "identity_verification", true);
      const member = await identityMember(own);
      const res = await start(member.client);
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe("policy_outdated");
    } finally {
      await own.close();
    }
  });
});

describe("GET /me/identity/sessions/:id", () => {
  it("asks the provider at most every five seconds while pending, and settles what it says", async () => {
    const member = await identityMember(t);
    const id = (await start(member.client)).body.session.id;
    const before = fake.fetches;
    // created just now: the provider was asked at the hand-over
    expect((await readSession(member.client, id)).body.session.status).toBe("pending");
    expect(fake.fetches).toBe(before);
    t.clock.advance(6_000);
    expect((await readSession(member.client, id)).body.session.status).toBe("pending");
    expect(fake.fetches).toBe(before + 1);
    fake.decisions.set(`fid_${id}`, { status: "approved", documentNumber: member.cedula, documentType: "CC", registryMatch: "full_match" });
    expect((await readSession(member.client, id)).body.session.status).toBe("pending");
    t.clock.advance(6_000);
    const res = await readSession(member.client, id);
    expect(res.body).toMatchObject({ session: { status: "approved", reason: null }, verificationLevel: 2 });
    expect(res.body.session.decidedAt).not.toBeNull();
  });

  it("another member's session, or one that does not exist, is 404", async () => {
    const owner = await identityMember(t);
    const other = await identityMember(t);
    const id = (await start(owner.client)).body.session.id;
    expect((await readSession(other.client, id)).status).toBe(404);
    expect((await readSession(other.client, randomUUID())).status).toBe(404);
    expect((await other.client.post(`/me/identity/sessions/${id}/sandbox`, { outcome: "approved" })).status).toBe(404);
  });

  it("an open session past its hour is expired on the next read, after one last question; a new one may start", async () => {
    const member = await identityMember(t);
    const id = (await start(member.client)).body.session.id;
    const before = fake.fetches;
    t.clock.advance(IDENTITY_SESSION_EXPIRY_MINUTES * MINUTE);
    const res = await readSession(member.client, id);
    expect(res.body.session).toMatchObject({ status: "expired", reason: null });
    expect(fake.fetches).toBe(before + 1);
    expect(await levelOf(t, member.id)).toBe(0);
    const next = await start(member.client);
    expect(next.body.session.id).not.toBe(id);
    expect(next.body.session.status).toBe("pending");
  });

  it("a provider unreachable on a poll leaves the session as it was", async () => {
    const member = await identityMember(t);
    const id = (await start(member.client)).body.session.id;
    fake.failFetch = true;
    t.clock.advance(6_000);
    const res = await readSession(member.client, id);
    expect(res.status).toBe(200);
    expect(res.body.session.status).toBe("pending");
  });

  it("a request to repeat a step: resubmission with its reason, then the same session again on start, and approval later", async () => {
    const member = await identityMember(t);
    const id = (await start(member.client)).body.session.id;
    fake.decisions.set(`fid_${id}`, { status: "resubmission", reason: "document_unreadable" });
    t.clock.advance(6_000);
    expect((await readSession(member.client, id)).body.session).toMatchObject({ status: "resubmission", reason: "document_unreadable", decidedAt: null });
    const again = await start(member.client);
    expect(again.body).toMatchObject({ session: { id, status: "resubmission" }, next: { kind: "redirect", url: `https://verify.example/s/fid_${id}` } });
    fake.decisions.set(`fid_${id}`, { status: "approved", documentNumber: member.cedula });
    t.clock.advance(6_000);
    expect((await readSession(member.client, id)).body).toMatchObject({ session: { status: "approved", reason: null }, verificationLevel: 2 });
  });
});

describe("the biometric consent", () => {
  it("is withdrawn with PUT /me/consents/biometrics (a new row), and cannot be granted there", async () => {
    const member = await identityMember(t);
    await start(member.client);
    const grant = await member.client.put("/me/consents/biometrics", { granted: true });
    expect(grant.status).toBe(422);
    expect(grant.error?.code).toBe("consent_required");
    const withdraw = await member.client.put("/me/consents/biometrics", { granted: false });
    expect(withdraw.status, JSON.stringify(withdraw.error)).toBe(200);
    const rows = await t.db.selectFrom("consents").selectAll().where("member_id", "=", member.id).where("purpose", "=", "biometrics").orderBy("id").execute();
    expect(rows.map((row) => [row.granted, row.text_version])).toEqual([
      [true, IDENTITY_CONSENT_VERSION],
      [false, IDENTITY_CONSENT_VERSION],
    ]);
    // the export shows both, with the text version
    const exported = await member.client.get<{ consents: { purpose: string; granted: boolean; textVersion?: string | null }[] }>("/me/export");
    expect(exported.body.consents.filter((row) => row.purpose === "biometrics").map((row) => [row.granted, row.textVersion])).toEqual(
      expect.arrayContaining([
        [true, IDENTITY_CONSENT_VERSION],
        [false, IDENTITY_CONSENT_VERSION],
      ]),
    );
  });
});
