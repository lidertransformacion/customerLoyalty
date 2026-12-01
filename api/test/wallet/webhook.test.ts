import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { WALLET_LIMITS } from "@/src/contract/api";
import { TOPUP_PENDING_EXPIRY_MINUTES } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { balanceCop, createFakeProvider, postNotice, PSE_PAYER, readTopup, readWallet, startTopup, walletMember, walletOn, walletRows, type FakeProvider } from "./helpers";

/**
 * The provider's side: signed notices, polls and the money they move, through a fake provider
 * plugged in at the same seam a real gateway uses. And the server with no provider at all.
 */

let t: TestApp;
let fake: FakeProvider;

beforeAll(async () => {
  fake = createFakeProvider();
  t = await createTestApp({ payments: fake });
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  fake.statuses.clear();
  await walletOn(t);
});

async function pendingPse(member: Awaited<ReturnType<typeof walletMember>>, amountCop = 50_000) {
  const res = await startTopup(member.client, { amountCop, method: "pse", pse: PSE_PAYER });
  expect(res.status, JSON.stringify(res.error)).toBe(201);
  expect(res.body.next).toEqual({ kind: "redirect", url: `https://pay.example/pse/${res.body.topup.reference}` });
  return { ...res.body.topup, ref: `fp_${res.body.topup.id}` };
}

async function events(topupId: string | null) {
  const query = t.db.selectFrom("payment_events").selectAll().orderBy("id");
  return (topupId ? query.where("topup_id", "=", topupId) : query.where("topup_id", "is", null)).execute();
}

describe("POST /payments/webhook/:provider", () => {
  it("a signed APPROVED credits once; the same notice again, or many at once, credits nothing more", async () => {
    const member = await walletMember(t);
    const topup = await pendingPse(member);
    const notice = fake.notice({ ref: topup.ref, status: "approved", amountCop: 50_000 });

    const res = await postNotice(t, "fakepay", notice);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ received: true });
    expect(await balanceCop(t, member.id)).toBe(50_000);

    const again = await Promise.all([postNotice(t, "fakepay", notice), postNotice(t, "fakepay", notice), postNotice(t, "fakepay", notice)]);
    expect(again.map((item) => item.statusCode)).toEqual([200, 200, 200]);
    expect(await balanceCop(t, member.id)).toBe(50_000);
    expect(await walletRows(t, member.id)).toHaveLength(1);
    const logged = await events(topup.id);
    expect(logged.filter((row) => row.source === "webhook")).toHaveLength(4);
    expect(logged.every((row) => row.source !== "webhook" || row.signature_ok === true)).toBe(true);
    expect((await readTopup(member.client, topup.id)).body).toMatchObject({ topup: { status: "approved" }, balanceCop: 50_000 });
  });

  it("a bad signature is 401, logged with signature_ok false, and moves nothing", async () => {
    const member = await walletMember(t);
    const topup = await pendingPse(member);
    const forged = fake.notice({ ref: topup.ref, status: "approved", amountCop: 50_000 }, "somebody-else's-secret");
    const before = (await events(null)).length;
    const res = await postNotice(t, "fakepay", forged);
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("unauthenticated");
    const unsigned = await postNotice(t, "fakepay", { payload: forged.payload, headers: { "content-type": "application/json" } });
    expect(unsigned.statusCode).toBe(401);
    const logged = await events(null);
    expect(logged.length - before).toBe(2);
    expect(logged.at(-1)).toMatchObject({ provider: "fakepay", source: "webhook", signature_ok: false, status: null });
    expect(await balanceCop(t, member.id)).toBe(0);
    expect((await readTopup(member.client, topup.id)).body.topup.status).toBe("pending");
  });

  it("needs no Origin, CSRF header or session; another provider's name is 404", async () => {
    const member = await walletMember(t);
    const topup = await pendingPse(member);
    const notice = fake.notice({ ref: topup.ref, status: "declined" });
    expect((await postNotice(t, "wompi", notice)).statusCode).toBe(404);
    expect((await postNotice(t, "sandbox", notice)).statusCode).toBe(404);
    expect((await postNotice(t, "fakepay", notice)).statusCode).toBe(200);
    expect((await readTopup(member.client, topup.id)).body.topup.status).toBe("declined");
    expect(await walletRows(t, member.id)).toEqual([]);
  });

  it("a notice about a top-up nobody knows, or an event without a status, is logged and answered 200", async () => {
    const res = await postNotice(t, "fakepay", fake.notice({ ref: "fp_nobody", status: "approved", amountCop: 50_000 }));
    expect(res.statusCode).toBe(200);
    expect((await events(null)).at(-1)).toMatchObject({ provider_ref: "fp_nobody", status: "approved", signature_ok: true });
    const member = await walletMember(t);
    const topup = await pendingPse(member);
    expect((await postNotice(t, "fakepay", fake.notice({ ref: topup.ref, status: "something_else" }))).statusCode).toBe(200);
    expect((await readTopup(member.client, topup.id)).body.topup.status).toBe("pending");
  });

  it("an APPROVED for another amount credits nothing and marks the top-up error", async () => {
    const member = await walletMember(t);
    const topup = await pendingPse(member);
    expect((await postNotice(t, "fakepay", fake.notice({ ref: topup.ref, status: "approved", amountCop: 5_000 }))).statusCode).toBe(200);
    expect((await readTopup(member.client, topup.id)).body).toMatchObject({ topup: { status: "error" }, balanceCop: 0 });
    const audit = await t.db.selectFrom("audit_log").select("details").where("target_id", "=", topup.id).where("action", "=", "wallet.topup_settled").executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({ credited: false, reason: "amount_mismatch" });
  });

  it("a card checkout is found by our reference, and learns the provider's id from the notice", async () => {
    const member = await walletMember(t);
    const res = await startTopup(member.client, { amountCop: 40_000, method: "card" });
    expect(res.body.next).toEqual({ kind: "redirect", url: `https://pay.example/card/${res.body.topup.reference}` });
    await postNotice(t, "fakepay", fake.notice({ ref: "fp_card_1", reference: res.body.topup.reference, status: "approved", amountCop: 40_000 }));
    const row = await t.db.selectFrom("topups").select(["status", "provider_ref", "credited_at"]).where("id", "=", res.body.topup.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "approved", provider_ref: "fp_card_1" });
    expect(row.credited_at).not.toBeNull();
    expect(await balanceCop(t, member.id)).toBe(40_000);
  });

  it("a late APPROVED for a top-up the server had expired still credits it: the money moved", async () => {
    const member = await walletMember(t);
    const topup = await pendingPse(member, 30_000);
    t.clock.advance((TOPUP_PENDING_EXPIRY_MINUTES + 1) * 60_000);
    expect((await readTopup(member.client, topup.id)).body.topup.status).toBe("expired");
    // a late decline changes nothing
    await postNotice(t, "fakepay", fake.notice({ ref: topup.ref, status: "declined" }));
    expect((await readTopup(member.client, topup.id)).body.topup.status).toBe("expired");
    await postNotice(t, "fakepay", fake.notice({ ref: topup.ref, status: "approved", amountCop: 30_000 }));
    expect((await readTopup(member.client, topup.id)).body).toMatchObject({ topup: { status: "approved" }, balanceCop: 30_000 });
  });
});

describe("polling the provider", () => {
  it("reading a pending top-up asks the provider at most every few seconds, and settles what it hears", async () => {
    const member = await walletMember(t);
    const topup = await pendingPse(member);
    const polls = fake.polls;
    await readTopup(member.client, topup.id);
    await readTopup(member.client, topup.id);
    // created just now: the hand-over counts as the first ask
    expect(fake.polls).toBe(polls);
    t.clock.advance(6_000);
    await readTopup(member.client, topup.id);
    await readTopup(member.client, topup.id);
    expect(fake.polls).toBe(polls + 1);
    fake.statuses.set(topup.ref, { status: "approved", amountCop: 50_000, raw: { customer_email: "laura@example.com", status: "APPROVED" } });
    t.clock.advance(6_000);
    expect((await readTopup(member.client, topup.id)).body).toMatchObject({ topup: { status: "approved" }, balanceCop: 50_000 });
    const poll = (await events(topup.id)).find((row) => row.source === "poll" && row.status === "approved");
    expect(poll?.payload).toEqual({ status: "APPROVED" });
  });

  it("a provider that fails while starting leaves the top-up in error, with nothing to follow", async () => {
    const member = await walletMember(t);
    fake.failNextCreate = true;
    const res = await startTopup(member.client, { amountCop: 50_000, method: "pse", pse: PSE_PAYER });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ topup: { status: "error" }, next: { kind: "none" } });
    // nothing in flight: the member can try again at once
    expect((await readWallet(member.client)).body.wallet.pendingTopup).toBeNull();
    expect((await startTopup(member.client, { amountCop: 50_000, method: "pse", pse: PSE_PAYER })).status).toBe(201);
  });
});

describe("the sandbox route outside the sandbox", () => {
  it("is 404 when the server runs another provider", async () => {
    const member = await walletMember(t);
    const topup = await pendingPse(member);
    expect((await member.client.post(`/me/wallet/topups/${topup.id}/sandbox`, { outcome: "approved" })).status).toBe(404);
    expect(await balanceCop(t, member.id)).toBe(0);
  });
});

describe("a server with no provider", () => {
  it("shows the wallet with top-ups off, refuses to start one and has no webhook", async () => {
    const bare = await createTestApp({ database: t.database, payments: null });
    try {
      const member = await walletMember(bare);
      const wallet = await readWallet(member.client);
      expect(wallet.body.wallet).toMatchObject({ topupsEnabled: false, provider: null, methods: [], limits: WALLET_LIMITS });
      const res = await startTopup(member.client, { amountCop: 50_000, method: "card" });
      expect(res.status).toBe(403);
      expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "payments" } });
      expect((await member.client.get("/me/wallet/pse-banks")).error?.code).toBe("feature_off");
      expect((await postNotice(bare, "fakepay", fake.notice({ ref: "x", status: "approved" }))).statusCode).toBe(404);
    } finally {
      await bare.app.close();
    }
  });
});
