import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { WALLET_LIMITS, type PseBanksResponse, type TopupResponse } from "@/src/contract/api";
import { TOPUP_PENDING_EXPIRY_MINUTES } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { setFlag } from "../helpers/factories";
import { balanceCop, PSE_PAYER, readTopup, readWallet, startTopup, walletMember, walletOn, walletRows } from "./helpers";

/**
 * The wallet with the development provider (`PAYMENTS_PROVIDER=sandbox`): the whole member path,
 * the limits, idempotency and the one-credit rule, against a real database.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({ env: { PAYMENTS_PROVIDER: "sandbox" } });
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  await walletOn(t);
});

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function decide(client: Awaited<ReturnType<typeof walletMember>>["client"], id: string, outcome: "approved" | "declined") {
  return client.post<TopupResponse>(`/me/wallet/topups/${id}/sandbox`, { outcome });
}

async function topUp(member: Awaited<ReturnType<typeof walletMember>>, amountCop: number): Promise<void> {
  const res = await startTopup(member.client, { amountCop, method: "card" });
  expect(res.status, JSON.stringify(res.error)).toBe(201);
  expect((await decide(member.client, res.body.topup.id, "approved")).body.topup.status).toBe("approved");
}

describe("the wallet", () => {
  it("answers feature_off while the wallet flag is off, and shows the sandbox when it is on", async () => {
    const member = await walletMember(t);
    await setFlag(t, "wallet", false);
    expect((await readWallet(member.client)).error?.code).toBe("feature_off");
    await setFlag(t, "wallet", true);
    const res = await readWallet(member.client);
    expect(res.status).toBe(200);
    expect(res.body.wallet).toEqual({
      balanceCop: 0,
      topupsEnabled: true,
      provider: "sandbox",
      methods: ["pse", "card"],
      limits: WALLET_LIMITS,
      remainingTodayCop: WALLET_LIMITS.maxDailyCop,
      pendingTopup: null,
      movements: [],
    });
    await setFlag(t, "payments", false);
    expect((await readWallet(member.client)).body.wallet.topupsEnabled).toBe(false);
    expect((await startTopup(member.client, { amountCop: 50_000, method: "card" })).error?.code).toBe("feature_off");
  });

  it("lists the sandbox's banks", async () => {
    const member = await walletMember(t);
    const res = await member.client.get<PseBanksResponse>("/me/wallet/pse-banks");
    expect(res.status).toBe(200);
    expect(res.body.banks.map((bank) => bank.name)).toContain("Bancolombia");
  });
});

describe("a top-up through the sandbox", () => {
  it("goes to the sandbox page, stays pending, and credits once when approved, however often it is decided", async () => {
    const member = await walletMember(t);
    const res = await startTopup(member.client, { amountCop: 50_000, method: "card" });
    expect(res.status, JSON.stringify(res.error)).toBe(201);
    const { topup, next } = res.body;
    expect(topup).toMatchObject({ amountCop: 50_000, method: "card", status: "pending", settledAt: null, bankName: null });
    expect(topup.reference).toMatch(/^R-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/);
    expect(next).toEqual({ kind: "redirect", url: `/home/recargar/sandbox?topup=${topup.id}` });
    expect((await readWallet(member.client)).body.wallet).toMatchObject({ pendingTopup: { id: topup.id }, remainingTodayCop: WALLET_LIMITS.maxDailyCop - 50_000 });
    expect((await readTopup(member.client, topup.id)).body).toMatchObject({ topup: { status: "pending" }, balanceCop: 0 });

    const approved = await decide(member.client, topup.id, "approved");
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ topup: { status: "approved" }, balanceCop: 50_000 });
    expect(approved.body.topup.settledAt).not.toBeNull();

    // the same decision again, and the other one: nothing moves
    expect((await decide(member.client, topup.id, "approved")).body.balanceCop).toBe(50_000);
    expect((await decide(member.client, topup.id, "declined")).body).toMatchObject({ topup: { status: "approved" }, balanceCop: 50_000 });
    const rows = await walletRows(t, member.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "topup", delta_cop: 50_000, balance_after_cop: 50_000, source_type: "topup", source_id: topup.id, topup_id: topup.id });

    const wallet = (await readWallet(member.client)).body.wallet;
    expect(wallet).toMatchObject({ balanceCop: 50_000, pendingTopup: null });
    expect(wallet.movements).toEqual([{ id: rows[0]!.id, kind: "topup", deltaCop: 50_000, balanceAfterCop: 50_000, at: expect.any(String), storeId: null, reference: topup.reference }]);

    const audit = await t.db.selectFrom("audit_log").select(["action", "details"]).where("target_id", "=", topup.id).orderBy("id").execute();
    expect(audit.map((row) => row.action)).toEqual(["wallet.topup_created", "wallet.topup_settled"]);
    expect(audit[1]?.details).toMatchObject({ status: "approved", credited: true, via: "sandbox" });
  });

  it("asks for verification level 2: below it, 403 verification_required and no top-up is created", async () => {
    await walletOn(t);
    for (const level of [0, 1] as const) {
      const who = await walletMember(t, { verificationLevel: level });
      const res = await who.client.post("/me/wallet/topups", { amountCop: 50_000, method: "card" }, { idempotencyKey: true });
      expect(res.status, `level ${level}`).toBe(403);
      expect(res.error?.code).toBe("verification_required");
      expect(await t.db.selectFrom("topups").select("id").where("member_id", "=", who.id).execute()).toEqual([]);
    }
  });

  it("declined: no money, and the member may start another", async () => {
    const member = await walletMember(t);
    const { body } = await startTopup(member.client, { amountCop: 20_000, method: "card" });
    expect((await decide(member.client, body.topup.id, "declined")).body).toMatchObject({ topup: { status: "declined" }, balanceCop: 0 });
    expect(await walletRows(t, member.id)).toEqual([]);
    expect((await startTopup(member.client, { amountCop: 20_000, method: "card" })).status).toBe(201);
  });

  it("the same Idempotency-Key gives the first top-up back; another body with it is refused", async () => {
    const member = await walletMember(t);
    const key = crypto.randomUUID();
    const first = await startTopup(member.client, { amountCop: 30_000, method: "card" }, key);
    const again = await startTopup(member.client, { amountCop: 30_000, method: "card" }, key);
    expect(again.status).toBe(201);
    expect(again.body).toEqual(first.body);
    expect((await startTopup(member.client, { amountCop: 40_000, method: "card" }, key)).error?.code).toBe("idempotency_key_reused");
    expect(await t.db.selectFrom("topups").select("id").where("member_id", "=", member.id).execute()).toHaveLength(1);
  });

  it("one top-up in flight at a time", async () => {
    const member = await walletMember(t);
    expect((await startTopup(member.client, { amountCop: 30_000, method: "card" })).status).toBe(201);
    const second = await startTopup(member.client, { amountCop: 30_000, method: "card" });
    expect(second.status).toBe(409);
    expect(second.error?.code).toBe("conflict");
  });

  it("a top-up nobody finishes expires after the window, credits nothing, and frees the way", async () => {
    const member = await walletMember(t);
    const { body } = await startTopup(member.client, { amountCop: 30_000, method: "card" });
    t.clock.advance((TOPUP_PENDING_EXPIRY_MINUTES - 1) * MINUTE);
    expect((await readTopup(member.client, body.topup.id)).body.topup.status).toBe("pending");
    t.clock.advance(2 * MINUTE);
    expect((await readTopup(member.client, body.topup.id)).body).toMatchObject({ topup: { status: "expired" }, balanceCop: 0 });
    // too late to approve it from the sandbox page
    expect((await decide(member.client, body.topup.id, "approved")).body).toMatchObject({ topup: { status: "expired" }, balanceCop: 0 });
    expect(await walletRows(t, member.id)).toEqual([]);
    expect((await startTopup(member.client, { amountCop: 30_000, method: "card" })).status).toBe(201);
  });

  it("another member's top-up does not exist", async () => {
    const owner = await walletMember(t);
    const stranger = await walletMember(t);
    const { body } = await startTopup(owner.client, { amountCop: 30_000, method: "card" });
    expect((await readTopup(stranger.client, body.topup.id)).status).toBe(404);
    expect((await decide(stranger.client, body.topup.id, "approved")).status).toBe(404);
    expect(await balanceCop(t, stranger.id)).toBe(0);
    expect(await balanceCop(t, owner.id)).toBe(0);
  });
});

describe("the limits", () => {
  it("each top-up between the minimum and the maximum", async () => {
    const member = await walletMember(t);
    for (const amountCop of [WALLET_LIMITS.minTopupCop - 1, WALLET_LIMITS.maxTopupCop + 1, 0]) {
      const res = await startTopup(member.client, { amountCop, method: "card" });
      expect(res.status, String(amountCop)).toBe(422);
      expect(res.error).toMatchObject({ code: "amount_out_of_range", fields: { amountCop: "out_of_range" } });
    }
    expect((await startTopup(member.client, { amountCop: 1.5, method: "card" })).error?.code).toBe("validation_failed");
    expect((await startTopup(member.client, { amountCop: WALLET_LIMITS.minTopupCop, method: "card" })).status).toBe(201);
  });

  it("at most the daily amount per Bogotá day, counting the one still pending", async () => {
    const member = await walletMember(t);
    await topUp(member, WALLET_LIMITS.maxTopupCop);
    const pending = await startTopup(member.client, { amountCop: WALLET_LIMITS.maxDailyCop - WALLET_LIMITS.maxTopupCop, method: "card" });
    expect(pending.status).toBe(201);
    await decide(member.client, pending.body.topup.id, "declined");
    // declined frees its share of the day
    await topUp(member, WALLET_LIMITS.maxDailyCop - WALLET_LIMITS.maxTopupCop);
    expect((await readWallet(member.client)).body.wallet.remainingTodayCop).toBe(0);
    const over = await startTopup(member.client, { amountCop: WALLET_LIMITS.minTopupCop, method: "card" });
    expect(over.error).toMatchObject({ code: "amount_out_of_range", fields: { amountCop: "daily_limit" } });
    t.clock.advance(DAY);
    expect((await startTopup(member.client, { amountCop: WALLET_LIMITS.minTopupCop, method: "card" })).status).toBe(201);
  });

  it("never above the most a balance may hold", async () => {
    const member = await walletMember(t);
    for (let day = 0; day < WALLET_LIMITS.maxBalanceCop / WALLET_LIMITS.maxDailyCop; day += 1) {
      for (let n = 0; n < WALLET_LIMITS.maxDailyCop / WALLET_LIMITS.maxTopupCop; n += 1) await topUp(member, WALLET_LIMITS.maxTopupCop);
      t.clock.advance(DAY);
    }
    expect(await balanceCop(t, member.id)).toBe(WALLET_LIMITS.maxBalanceCop);
    const over = await startTopup(member.client, { amountCop: WALLET_LIMITS.minTopupCop, method: "card" });
    expect(over.error).toMatchObject({ code: "amount_out_of_range", fields: { amountCop: "balance_limit" } });
  });
});

describe("PSE", () => {
  it("needs the payer, a known bank and a document of the right shape", async () => {
    const member = await walletMember(t);
    expect((await startTopup(member.client, { amountCop: 50_000, method: "pse" })).error).toMatchObject({ code: "validation_failed", fields: { pse: "required" } });
    expect((await startTopup(member.client, { amountCop: 50_000, method: "pse", pse: { ...PSE_PAYER, bankCode: "9999" } })).error).toMatchObject({
      code: "validation_failed",
      fields: { "pse.bankCode": "unknown" },
    });
    for (const documentNumber of ["1234", "10998887771234567", "10.998.887"]) {
      const res = await startTopup(member.client, { amountCop: 50_000, method: "pse", pse: { ...PSE_PAYER, documentNumber } });
      expect(res.status, documentNumber).toBe(400);
    }
    expect((await startTopup(member.client, { amountCop: 50_000, method: "pse", pse: { ...PSE_PAYER, email: "no-es-un-correo" } })).status).toBe(400);
    // a passport may carry letters
    expect((await startTopup(member.client, { amountCop: 50_000, method: "pse", pse: { ...PSE_PAYER, documentType: "PP", documentNumber: "AB123456" } })).status).toBe(201);
  });

  it("keeps the bank and the document's last four, and never the document or the email", async () => {
    const member = await walletMember(t);
    const res = await startTopup(member.client, { amountCop: 50_000, method: "pse", pse: PSE_PAYER });
    expect(res.status).toBe(201);
    expect(res.body.topup.bankName).toBe("Bancolombia");
    await member.client.post(`/me/wallet/topups/${res.body.topup.id}/sandbox`, { outcome: "approved" });
    const row = await t.db.selectFrom("topups").selectAll().where("id", "=", res.body.topup.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ bank_code: "1007", bank_name: "Bancolombia", payer_document_type: "CC", payer_document_last4: "8777", status: "approved" });
    for (const table of ["topups", "payment_events", "audit_log", "wallet_ledger"]) {
      const dump = JSON.stringify((await t.db.selectFrom(table as "topups").selectAll().execute()) as unknown[]);
      expect(dump, table).not.toContain(PSE_PAYER.documentNumber);
      expect(dump, table).not.toContain(PSE_PAYER.email);
    }
    expect(t.logText()).not.toContain(PSE_PAYER.documentNumber);
    expect(t.logText()).not.toContain(PSE_PAYER.email);
  });
});
