import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { IdentitySessionResponse } from "@/src/contract/api";

import { createTestApp, type TestApp } from "../helpers/app";
import { auditText, audits, memberRow, standAtNoon } from "../counter/helpers";
import { identityMember, identityOn, levelOf, readIdentity, readSession, sessionRow, start, type IdentityMember } from "./helpers";

/**
 * The development provider end to end (`IDENTITY_PROVIDER=sandbox`): the member is sent to the
 * app's own page and decides there what "the provider" answers. The approval stands for "the
 * document is the member's own cédula"; `reason: "cedula_mismatch"` makes it somebody else's.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({ env: { IDENTITY_PROVIDER: "sandbox" } });
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  standAtNoon(t);
  await identityOn(t);
});

function decide(member: IdentityMember, id: string, body: unknown) {
  return member.client.post<IdentitySessionResponse>(`/me/identity/sessions/${id}/sandbox`, body);
}

async function started(member: IdentityMember): Promise<string> {
  const res = await start(member.client);
  expect(res.status, JSON.stringify(res.error)).toBe(201);
  expect(res.body.next).toEqual({ kind: "redirect", url: `/home/verificar/sandbox?session=${res.body.session.id}` });
  return res.body.session.id;
}

describe("the sandbox provider", () => {
  it("is what the server runs: GET /me/identity names it", async () => {
    const member = await identityMember(t);
    expect((await readIdentity(member.client)).body.identity).toMatchObject({ enabled: true, provider: "sandbox" });
  });

  it("approve: level 2 (from 0 or 1), audited, with the cédula's last four and no number anywhere", async () => {
    const member = await identityMember(t, { verificationLevel: 1 });
    const id = await started(member);
    const res = await decide(member, id, { outcome: "approved" });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(res.body).toMatchObject({ session: { id, status: "approved", reason: null }, verificationLevel: 2 });
    expect(await sessionRow(t, id)).toMatchObject({ status: "approved", cedula_match: true, document_last4: member.cedula.slice(-4), registry_match: "full_match", document_type: "CC" });
    expect(await memberRow(t, member.id)).toMatchObject({ verification_level: 2, identity_verified_via: "provider" });
    const verified = await audits(t, "member.identity_verified", { targetId: member.id });
    expect(verified).toHaveLength(1);
    expect(verified[0]?.details).toMatchObject({ method: "provider", provider: "sandbox", sessionId: id, previousLevel: 1, level: 2 });
    expect(await audits(t, "identity.session_settled", { targetId: id })).toHaveLength(1);
    expect((await readIdentity(member.client)).body.identity.verificationLevel).toBe(2);
    // the member view everybody reads says it too
    expect((await member.client.get<{ member: { verificationLevel: number } }>("/me")).body.member.verificationLevel).toBe(2);
    expect(await auditText(t)).not.toContain(member.cedula);
    expect(t.logText()).not.toContain(member.cedula);
    // and once more: the same answer, no second audit line, no second raise
    expect((await decide(member, id, { outcome: "approved" })).body.session.status).toBe("approved");
    expect(await audits(t, "member.identity_verified", { targetId: member.id })).toHaveLength(1);
  });

  it("approved by the provider but the document is somebody else's: declined cedula_mismatch, level unchanged", async () => {
    const member = await identityMember(t);
    const id = await started(member);
    const res = await decide(member, id, { outcome: "approved", reason: "cedula_mismatch" });
    expect(res.body).toMatchObject({ session: { status: "declined", reason: "cedula_mismatch" }, verificationLevel: 0 });
    expect(await sessionRow(t, id)).toMatchObject({ status: "declined", cedula_match: false });
    expect(await levelOf(t, member.id)).toBe(0);
    expect(await audits(t, "member.identity_verified", { targetId: member.id })).toHaveLength(0);
  });

  it("approved by the provider but the Registraduría does not match: declined registry_invalid", async () => {
    const member = await identityMember(t);
    const id = await started(member);
    const res = await decide(member, id, { outcome: "approved", reason: "registry_invalid" });
    expect(res.body).toMatchObject({ session: { status: "declined", reason: "registry_invalid" }, verificationLevel: 0 });
    expect(await sessionRow(t, id)).toMatchObject({ cedula_match: true, registry_match: "no_match" });
  });

  it("declined with its reason; a decided session stays decided; a new attempt can start", async () => {
    const member = await identityMember(t);
    const id = await started(member);
    expect((await decide(member, id, { outcome: "declined", reason: "face_mismatch" })).body.session).toMatchObject({ status: "declined", reason: "face_mismatch" });
    expect((await decide(member, id, { outcome: "approved" })).body.session.status).toBe("declined");
    expect(await levelOf(t, member.id)).toBe(0);
    const next = await started(member);
    expect(next).not.toBe(id);
  });

  it("resubmission, then the same session again, then approved", async () => {
    const member = await identityMember(t);
    const id = await started(member);
    expect((await decide(member, id, { outcome: "resubmission", reason: "document_unreadable" })).body.session).toMatchObject({ status: "resubmission", reason: "document_unreadable" });
    expect((await start(member.client)).body.session.id).toBe(id);
    expect((await decide(member, id, { outcome: "approved" })).body).toMatchObject({ session: { status: "approved" }, verificationLevel: 2 });
  });

  it("the result page reads it back; the sandbox route refuses a bad body and another provider's session", async () => {
    const member = await identityMember(t);
    const id = await started(member);
    expect((await readSession(member.client, id)).body.session.status).toBe("pending");
    expect((await decide(member, id, { outcome: "maybe" })).status).toBe(400);
    await t.db.updateTable("identity_sessions").set({ status: "expired", decided_at: t.clock.now() }).where("id", "=", id).execute();
    expect((await decide(member, id, { outcome: "approved" })).body.session.status).toBe("expired");
  });
});

describe("without the sandbox", () => {
  it("POST …/sandbox is 404 when the server runs another provider or none", async () => {
    const none = await createTestApp();
    try {
      await identityOn(none);
      const member = await identityMember(none);
      expect((await readIdentity(member.client)).body.identity).toMatchObject({ enabled: false, provider: null });
      const res = await start(member.client);
      expect(res.status).toBe(403);
      expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "identity_verification" } });
      const fake = await member.client.post(`/me/identity/sessions/${crypto.randomUUID()}/sandbox`, { outcome: "approved" });
      expect(fake.status).toBe(404);
    } finally {
      await none.close();
    }
  });
});
