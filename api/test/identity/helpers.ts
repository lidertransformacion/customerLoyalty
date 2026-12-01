import { createHmac, randomUUID } from "node:crypto";

import type { IdentityResponse, IdentitySessionResponse, StartIdentityResponse } from "@/src/contract/api";
import { IDENTITY_CONSENT_VERSION } from "@/src/data/rules";

import type { IdentityDecision, IdentityProvider } from "../../src/identity/types";
import type { TestApp, TestClient } from "../helpers/app";
import { makeMember, makePolicy, memberClient, setFlag, type MemberOptions, type TestMember } from "../helpers/factories";

/**
 * An identity provider of the tests' own, plugged in through the same seam as Didit
 * (`createTestApp({ identity })`). It signs its webhooks with an HMAC of `timestamp.body` in
 * `x-fake-signature` (refusing a timestamp more than 300 s away), answers `fetchDecision` from a
 * map the test controls, and counts what it was asked. The notice's own body carries a status the
 * module must NOT trust: only `fetchDecision` decides.
 */
export const FAKE_SECRET = "fake-identity-secret-for-tests-only";

export type FakeIdentityProvider = IdentityProvider & {
  decisions: Map<string, IdentityDecision>;
  fetches: number;
  created: string[];
  failNextCreate: boolean;
  failFetch: boolean;
  notice: (body: { session_id: string | null; vendor_data?: string; status?: string }, options?: { secret?: string; at?: Date }) => { payload: string; headers: Record<string, string> };
};

export function createFakeIdentityProvider(): FakeIdentityProvider {
  const fake: FakeIdentityProvider = {
    name: "fakeid",
    decisions: new Map(),
    fetches: 0,
    created: [],
    failNextCreate: false,
    failFetch: false,
    createSession: async ({ sessionId }) => {
      if (fake.failNextCreate) {
        fake.failNextCreate = false;
        throw new Error("the fake provider is down");
      }
      const providerSessionId = `fid_${sessionId}`;
      fake.created.push(providerSessionId);
      return { providerSessionId, redirectUrl: `https://verify.example/s/${providerSessionId}` };
    },
    fetchDecision: async (providerSessionId) => {
      fake.fetches += 1;
      if (fake.failFetch) throw new Error("the fake provider is unreachable");
      return fake.decisions.get(providerSessionId) ?? { status: "pending" };
    },
    verifyWebhook: (headers, rawBody, now) => {
      const timestamp = Number(headers["x-fake-timestamp"]);
      if (!Number.isFinite(timestamp) || Math.abs(Math.floor(now.getTime() / 1000) - timestamp) > 300) return null;
      const expected = createHmac("sha256", FAKE_SECRET).update(`${timestamp}.${rawBody}`).digest("hex");
      if (headers["x-fake-signature"] !== expected) return null;
      const body = JSON.parse(rawBody) as { session_id: string | null; vendor_data?: string; status?: string };
      const status = (["pending", "approved", "declined", "resubmission", "expired", "error"] as const).find((item) => item === body.status) ?? null;
      return { providerSessionId: body.session_id, sessionId: body.vendor_data ?? null, status, summary: { status: body.status ?? null } };
    },
    notice: (body, options = {}) => {
      const payload = JSON.stringify(body);
      const timestamp = Math.floor((options.at ?? new Date()).getTime() / 1000);
      const signature = createHmac("sha256", options.secret ?? FAKE_SECRET).update(`${timestamp}.${payload}`).digest("hex");
      return { payload, headers: { "content-type": "application/json", "x-fake-timestamp": String(timestamp), "x-fake-signature": signature } };
    },
  };
  return fake;
}

/** A provider's server calling: no Origin, no CSRF header, no cookie. */
export function postNotice(t: TestApp, provider: string, notice: { payload: string; headers: Record<string, string> }) {
  return t.app.inject({ method: "POST", url: `/api/v1/identity/webhook/${provider}`, payload: notice.payload, headers: { ...notice.headers, "x-forwarded-for": "198.51.100.9" } });
}

export type IdentityMember = TestMember & { id: string; client: TestClient };

export async function identityMember(t: TestApp, options: MemberOptions = {}): Promise<IdentityMember> {
  const member = await makeMember(t, options);
  return { ...member, id: member.row.id, client: await memberClient(t, member.row.id) };
}

/** The flag on and a published policy (the consent row names it). */
export async function identityOn(t: TestApp): Promise<void> {
  await setFlag(t, "identity_verification", true);
  await makePolicy(t);
}

export const CONSENT = { acceptBiometrics: true, consentVersion: IDENTITY_CONSENT_VERSION } as const;

export function start(client: TestClient, body: unknown = CONSENT, key: string = randomUUID()) {
  return client.post<StartIdentityResponse>("/me/identity/sessions", body, { idempotencyKey: key });
}

export function readSession(client: TestClient, id: string) {
  return client.get<IdentitySessionResponse>(`/me/identity/sessions/${id}`);
}

export function readIdentity(client: TestClient) {
  return client.get<IdentityResponse>("/me/identity");
}

export async function levelOf(t: TestApp, memberId: string): Promise<number> {
  return (await t.db.selectFrom("members").select("verification_level").where("id", "=", memberId).executeTakeFirstOrThrow()).verification_level;
}

export async function sessionRow(t: TestApp, id: string) {
  return t.db.selectFrom("identity_sessions").selectAll().where("id", "=", id).executeTakeFirstOrThrow();
}

export async function eventsOf(t: TestApp, sessionId: string | null) {
  const query = t.db.selectFrom("identity_events").selectAll().orderBy("id");
  return (sessionId ? query.where("session_id", "=", sessionId) : query.where("session_id", "is", null)).execute();
}
