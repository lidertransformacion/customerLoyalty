import { createHmac, randomUUID } from "node:crypto";

import type { CreateTopupRequest, CreateTopupResponse, TopupResponse, WalletResponse } from "@/src/contract/api";

import type { PaymentProvider, ProviderStatusResult } from "../../src/payments/types";
import type { TestApp, TestClient } from "../helpers/app";
import { makeMember, memberClient, setFlag } from "../helpers/factories";

/**
 * A provider of the tests' own, plugged in through the same seam as a real gateway
 * (`createTestApp({ payments })`). It signs its webhooks with an HMAC of the raw body in
 * `x-fake-signature`, answers polls from a map the test controls, and counts what it was asked.
 */
export const FAKE_SECRET = "fake-webhook-secret-for-tests-only";

export type FakeProvider = PaymentProvider & {
  statuses: Map<string, ProviderStatusResult>;
  polls: number;
  failNextCreate: boolean;
  /** A notice as the fake provider would send it, and its headers. */
  notice: (body: { ref: string | null; reference?: string; status: string; amountCop?: number }, secret?: string) => { payload: string; headers: Record<string, string> };
};

export function createFakeProvider(): FakeProvider {
  const fake: FakeProvider = {
    name: "fakepay",
    methods: ["pse", "card"],
    statuses: new Map(),
    polls: 0,
    failNextCreate: false,
    listPseBanks: async () => [
      { code: "1007", name: "Bancolombia" },
      { code: "1051", name: "Davivienda" },
    ],
    createPse: async ({ topup }) => {
      if (fake.failNextCreate) {
        fake.failNextCreate = false;
        throw new Error("the fake bank is down");
      }
      return { providerRef: `fp_${topup.id}`, redirectUrl: `https://pay.example/pse/${topup.reference}` };
    },
    // a hosted checkout: no id until it is paid
    createCardCheckout: async ({ topup }) => ({ providerRef: null, redirectUrl: `https://pay.example/card/${topup.reference}` }),
    fetchStatus: async ({ providerRef, reference }) => {
      fake.polls += 1;
      return fake.statuses.get(providerRef ?? reference) ?? { status: "pending" };
    },
    verifyWebhook: (headers, rawBody) => {
      const given = headers["x-fake-signature"];
      const expected = createHmac("sha256", FAKE_SECRET).update(rawBody).digest("hex");
      if (given !== expected) return null;
      const body = JSON.parse(rawBody) as { ref: string | null; reference?: string; status: string; amountCop?: number };
      const status = (["pending", "approved", "declined", "expired", "error"] as const).find((item) => item === body.status) ?? null;
      return { providerRef: body.ref, reference: body.reference ?? null, status, ...(body.amountCop !== undefined ? { amountCop: body.amountCop } : {}), raw: body };
    },
    notice: (body, secret = FAKE_SECRET) => {
      const payload = JSON.stringify(body);
      return { payload, headers: { "content-type": "application/json", "x-fake-signature": createHmac("sha256", secret).update(payload).digest("hex") } };
    },
  };
  return fake;
}

/** A provider's server calling: no Origin, no CSRF header, no cookie. */
export function postNotice(t: TestApp, provider: string, notice: { payload: string; headers: Record<string, string> }) {
  return t.app.inject({ method: "POST", url: `/api/v1/payments/webhook/${provider}`, payload: notice.payload, headers: { ...notice.headers, "x-forwarded-for": "198.51.100.7" } });
}

/** A member who can top up: verified (level 2, schema 11). `verificationLevel` lower to test the refusal. */
export async function walletMember(t: TestApp, options: { verificationLevel?: 0 | 1 | 2 } = {}): Promise<{ id: string; client: TestClient }> {
  const member = await makeMember(t, { name: "Laura Gómez", verificationLevel: options.verificationLevel ?? 2 });
  return { id: member.row.id, client: await memberClient(t, member.row.id) };
}

export async function walletOn(t: TestApp): Promise<void> {
  await setFlag(t, "wallet", true);
  await setFlag(t, "payments", true);
}

export const PSE_PAYER = { bankCode: "1007", personType: "natural", documentType: "CC", documentNumber: "1099888777", email: "laura.pagos@example.com" } as const;

export function startTopup(client: TestClient, body: CreateTopupRequest, key: string = randomUUID()) {
  return client.post<CreateTopupResponse>("/me/wallet/topups", body, { idempotencyKey: key });
}

export function readTopup(client: TestClient, id: string) {
  return client.get<TopupResponse>(`/me/wallet/topups/${id}`);
}

export function readWallet(client: TestClient) {
  return client.get<WalletResponse>("/me/wallet");
}

export async function walletRows(t: TestApp, memberId: string) {
  return t.db.selectFrom("wallet_ledger").selectAll().where("member_id", "=", memberId).orderBy("id").execute();
}

export async function balanceCop(t: TestApp, memberId: string): Promise<number> {
  return (await t.db.selectFrom("members").select("wallet_balance_cop").where("id", "=", memberId).executeTakeFirstOrThrow()).wallet_balance_cop;
}
