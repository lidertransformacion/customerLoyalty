import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestApp, type TestApp } from "../helpers/app";
import { randomCedula } from "../helpers/factories";
import { audits, standAtNoon } from "../counter/helpers";
import { createFakeIdentityProvider, eventsOf, identityMember, identityOn, levelOf, postNotice, readSession, sessionRow, start, type FakeIdentityProvider } from "./helpers";

/**
 * The provider's side: signed notices that only say "look again", the decision read back from the
 * provider's API, and what it does to the member's level. A fake provider plugged in at the seam
 * Didit uses signs its notices with an HMAC of `timestamp.body` and refuses a stale timestamp, as
 * Didit's own does (`src/identity/didit.test.ts` covers Didit's exact headers).
 */

let t: TestApp;
let fake: FakeIdentityProvider;

/** A valid cédula that is not this one. */
function randomCedulaOther(mine: string): string {
  let other = randomCedula();
  while (other === mine) other = randomCedula();
  return other;
}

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
  await identityOn(t);
});

async function pendingSession(member: Awaited<ReturnType<typeof identityMember>>) {
  const res = await start(member.client);
  expect(res.status, JSON.stringify(res.error)).toBe(201);
  return { id: res.body.session.id, ref: `fid_${res.body.session.id}` };
}

describe("POST /identity/webhook/:provider", () => {
  it("a signed notice makes the server read the decision; an approval with the member's own number is level 2", async () => {
    const member = await identityMember(t);
    const session = await pendingSession(member);
    fake.decisions.set(session.ref, { status: "approved", documentNumber: `${member.cedula.slice(0, 1)}.${member.cedula.slice(1, 4)}.${member.cedula.slice(4, 7)}.${member.cedula.slice(7)}`, documentType: "CC", registryMatch: "full_match" });
    const before = fake.fetches;
    const res = await postNotice(t, "fakeid", fake.notice({ session_id: session.ref, status: "approved" }, { at: t.clock.now() }));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ received: true });
    expect(fake.fetches).toBe(before + 1);
    expect(await sessionRow(t, session.id)).toMatchObject({ status: "approved", cedula_match: true, document_last4: member.cedula.slice(-4) });
    expect(await levelOf(t, member.id)).toBe(2);
    const logged = await eventsOf(t, session.id);
    expect(logged.at(-1)).toMatchObject({ source: "webhook", signature_ok: true, status: "approved" });
    // nothing personal in the event log, the audit log or the process log
    const everything = JSON.stringify(logged) + JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute()) + t.logText();
    expect(everything).not.toContain(member.cedula);
  });

  it("the notice's own body is never the decision: it says approved, the provider's API says pending, nothing moves", async () => {
    const member = await identityMember(t);
    const session = await pendingSession(member);
    const res = await postNotice(t, "fakeid", fake.notice({ session_id: session.ref, status: "approved" }, { at: t.clock.now() }));
    expect(res.statusCode).toBe(200);
    expect((await sessionRow(t, session.id)).status).toBe("pending");
    expect(await levelOf(t, member.id)).toBe(0);
  });

  it("an approval whose document number is not the member's cédula is declined cedula_mismatch; the level stays", async () => {
    const member = await identityMember(t, { verificationLevel: 1 });
    const session = await pendingSession(member);
    fake.decisions.set(session.ref, { status: "approved", documentNumber: randomCedulaOther(member.cedula), documentType: "CC" });
    expect((await postNotice(t, "fakeid", fake.notice({ session_id: session.ref, status: "approved" }, { at: t.clock.now() }))).statusCode).toBe(200);
    expect(await sessionRow(t, session.id)).toMatchObject({ status: "declined", reason: "cedula_mismatch", cedula_match: false });
    expect(await levelOf(t, member.id)).toBe(1);
    expect((await readSession(member.client, session.id)).body).toMatchObject({ session: { status: "declined", reason: "cedula_mismatch" }, verificationLevel: 1 });
  });

  it("an approval with no number read is declined document_unreadable; a partial Registraduría match is registry_invalid", async () => {
    const one = await identityMember(t);
    const first = await pendingSession(one);
    fake.decisions.set(first.ref, { status: "approved" });
    await postNotice(t, "fakeid", fake.notice({ session_id: first.ref, status: "approved" }, { at: t.clock.now() }));
    expect(await sessionRow(t, first.id)).toMatchObject({ status: "declined", reason: "document_unreadable", cedula_match: null });

    const two = await identityMember(t);
    const second = await pendingSession(two);
    fake.decisions.set(second.ref, { status: "approved", personalNumber: two.cedula, registryMatch: "partial_match" });
    await postNotice(t, "fakeid", fake.notice({ session_id: second.ref, status: "approved" }, { at: t.clock.now() }));
    expect(await sessionRow(t, second.id)).toMatchObject({ status: "declined", reason: "registry_invalid", cedula_match: true, registry_match: "partial_match" });
    expect(await levelOf(t, two.id)).toBe(0);
  });

  it("a replayed notice, or several at once, settle once: one raise, one audit line", async () => {
    const member = await identityMember(t);
    const session = await pendingSession(member);
    fake.decisions.set(session.ref, { status: "approved", documentNumber: member.cedula });
    const notice = fake.notice({ session_id: session.ref, status: "approved" }, { at: t.clock.now() });
    const all = await Promise.all([postNotice(t, "fakeid", notice), postNotice(t, "fakeid", notice), postNotice(t, "fakeid", notice)]);
    expect(all.map((res) => res.statusCode)).toEqual([200, 200, 200]);
    expect((await postNotice(t, "fakeid", notice)).statusCode).toBe(200);
    expect(await audits(t, "member.identity_verified", { targetId: member.id })).toHaveLength(1);
    expect(await audits(t, "identity.session_settled", { targetId: session.id })).toHaveLength(1);
    expect((await eventsOf(t, session.id)).filter((event) => event.source === "webhook")).toHaveLength(4);
    // a later decline from the provider does not undo an approval
    fake.decisions.set(session.ref, { status: "declined", reason: "face_mismatch" });
    await postNotice(t, "fakeid", fake.notice({ session_id: session.ref, status: "declined" }, { at: t.clock.now() }));
    expect((await sessionRow(t, session.id)).status).toBe("approved");
    expect(await levelOf(t, member.id)).toBe(2);
  });

  it("a bad signature is 401, logged with signature_ok false, and moves nothing", async () => {
    const member = await identityMember(t);
    const session = await pendingSession(member);
    fake.decisions.set(session.ref, { status: "approved", documentNumber: member.cedula });
    const before = (await eventsOf(t, null)).length;
    const forged = await postNotice(t, "fakeid", fake.notice({ session_id: session.ref, status: "approved" }, { secret: "somebody-else", at: t.clock.now() }));
    expect(forged.statusCode).toBe(401);
    expect(forged.json().error.code).toBe("unauthenticated");
    const good = fake.notice({ session_id: session.ref, status: "approved" }, { at: t.clock.now() });
    const unsigned = await postNotice(t, "fakeid", { payload: good.payload, headers: { "content-type": "application/json", "x-fake-timestamp": good.headers["x-fake-timestamp"]! } });
    expect(unsigned.statusCode).toBe(401);
    const logged = await eventsOf(t, null);
    expect(logged.length - before).toBe(2);
    expect(logged.at(-1)).toMatchObject({ provider: "fakeid", source: "webhook", signature_ok: false, status: null });
    expect((await sessionRow(t, session.id)).status).toBe("pending");
    expect(await levelOf(t, member.id)).toBe(0);
  });

  it("a stale signature (more than 300 s old) is 401 even though it was once good", async () => {
    const member = await identityMember(t);
    const session = await pendingSession(member);
    fake.decisions.set(session.ref, { status: "approved", documentNumber: member.cedula });
    const old = fake.notice({ session_id: session.ref, status: "approved" }, { at: new Date(t.clock.now().getTime() - 301_000) });
    expect((await postNotice(t, "fakeid", old)).statusCode).toBe(401);
    expect(await levelOf(t, member.id)).toBe(0);
  });

  it("needs no Origin, CSRF header or session; another provider's name is 404; an unknown session is 200 and logged", async () => {
    const member = await identityMember(t);
    const session = await pendingSession(member);
    const notice = fake.notice({ session_id: session.ref, status: "approved" }, { at: t.clock.now() });
    expect((await postNotice(t, "didit", notice)).statusCode).toBe(404);
    const unknown = await postNotice(t, "fakeid", fake.notice({ session_id: "fid_nobody", status: "approved" }, { at: t.clock.now() }));
    expect(unknown.statusCode).toBe(200);
    expect((await eventsOf(t, null)).at(-1)).toMatchObject({ provider_session_id: "fid_nobody", signature_ok: true });
  });

  it("works during maintenance; and while the provider's API is down it is 503 so the provider retries", async () => {
    const member = await identityMember(t);
    const session = await pendingSession(member);
    fake.failFetch = true;
    const down = await postNotice(t, "fakeid", fake.notice({ session_id: session.ref, status: "approved" }, { at: t.clock.now() }));
    expect(down.statusCode).toBe(503);
    expect(down.json().error.code).toBe("unavailable");
    fake.failFetch = false;
    fake.decisions.set(session.ref, { status: "approved", documentNumber: member.cedula });
    await t.ctx.flags.set("maintenance", true, null);
    try {
      expect((await postNotice(t, "fakeid", fake.notice({ session_id: session.ref, status: "approved" }, { at: t.clock.now() }))).statusCode).toBe(200);
    } finally {
      await t.ctx.flags.set("maintenance", false, null);
    }
    expect(await levelOf(t, member.id)).toBe(2);
  });

  it("a notice that beats the hand-over names the session by our id and settles it; a late approval after the server's expiry still counts", async () => {
    const member = await identityMember(t);
    const session = await pendingSession(member);
    // the server gave up waiting
    t.clock.advance(61 * 60_000);
    expect((await readSession(member.client, session.id)).body.session.status).toBe("expired");
    fake.decisions.set(session.ref, { status: "approved", documentNumber: member.cedula });
    const late = await postNotice(t, "fakeid", fake.notice({ session_id: null, vendor_data: session.id, status: "approved" }, { at: t.clock.now() }));
    expect(late.statusCode).toBe(200);
    expect((await sessionRow(t, session.id)).status).toBe("approved");
    expect(await levelOf(t, member.id)).toBe(2);
  });
});
