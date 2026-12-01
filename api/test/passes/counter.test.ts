import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { RegisterPurchaseResponse, ResolveMemberResponse } from "@/src/contract/api";

import { ensureWalletPass, revokeCardCode } from "../../src/passes/store";
import { audits, memberRow, standAtNoon, till, type Till } from "../counter/helpers";
import type { TestApp } from "../helpers/app";
import { makeHeldRedemption, makeMember, randomReceipt, setFlag } from "../helpers/factories";
import { walletApp } from "./helpers";

/**
 * The Wallet card at the counter (schema 10): its static code (`BRJ1.`) finds the member and lets a
 * purchase earn, like the app's QR; it never mints a presenceRef, so it never pays for a reward.
 */

let t: TestApp;

beforeAll(async () => {
  ({ t } = await walletApp());
});

afterEach(() => t.clock.reset());
afterAll(() => t.close());

async function cardCodeOf(memberId: string): Promise<string> {
  const pass = await ensureWalletPass(t.db, memberId, "apple", t.clock.now());
  return t.ctx.passes.cardCodeOf({ serial: pass.serial, codeVersion: pass.code_version });
}

function resolve(who: Till, body: Record<string, unknown>) {
  return who.client.post<ResolveMemberResponse>("/counter/members/resolve", body);
}

describe("the card code at the counter", () => {
  it("identifies the member like the app's QR, and a purchase on that reference earns", async () => {
    standAtNoon(t);
    const cashier = await till(t);
    const member = await makeMember(t, { name: "Camila Torres", cerezas: 0 });
    const code = await cardCodeOf(member.row.id);
    const res = await resolve(cashier, { token: code, input: "keyboard" });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(res.body.identifiedBy).toBe("qr");
    expect(res.body.member.firstName).toBe("Camila");
    expect(res.body.presenceRef).toBeUndefined();
    const [line] = await audits(t, "counter.member_resolved", { targetId: member.row.id });
    expect(line?.details).toMatchObject({ identifiedBy: "qr", found: true, purpose: "identify", card: true, input: "keyboard" });

    const purchase = await cashier.client.post<RegisterPurchaseResponse>(
      "/counter/purchases",
      { memberRef: res.body.memberRef, receiptRef: randomReceipt(), amountCop: 30_000 },
      { idempotencyKey: true },
    );
    expect(purchase.status, JSON.stringify(purchase.error)).toBe(201);
    expect((await memberRow(t, member.row.id)).cerezas).toBeGreaterThan(0);
  });

  it("with purpose redeem it is 403 card_code_not_for_redeem, and no presenceRef is ever minted", async () => {
    const cashier = await till(t);
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 2_000 });
    const code = await cardCodeOf(member.row.id);
    const res = await resolve(cashier, { token: code, purpose: "redeem" });
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("card_code_not_for_redeem");
    expect(res.body).not.toHaveProperty("presenceRef");
    // nor with the member already on screen
    const identified = await resolve(cashier, { token: code });
    const again = await resolve(cashier, { token: code, purpose: "redeem", expect: identified.body.memberRef });
    expect(again.error?.code).toBe("card_code_not_for_redeem");
  });

  it("a reward held in the app is claimed with the app's QR: a member found through the card is refused", async () => {
    standAtNoon(t);
    const cashier = await till(t);
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 2_000 });
    const held = await makeHeldRedemption(t, member.row.id);

    const byCard = await resolve(cashier, { token: await cardCodeOf(member.row.id) });
    expect(byCard.status, JSON.stringify(byCard.error)).toBe(200);
    const refused = await cashier.client.post("/counter/redemptions/consume", { memberRef: byCard.body.memberRef, redemptionId: held.id });
    expect(refused.status).toBe(403);
    expect(refused.error?.code).toBe("card_code_not_for_redeem");
    // nothing was handed over: the hold still waits
    expect((await t.db.selectFrom("redemptions").select("status").where("id", "=", held.id).executeTakeFirstOrThrow()).status).toBe("held");

    // the same member with the app's rotating QR claims it
    const byApp = await resolve(cashier, { token: t.ctx.tokens.issueCounterToken(member.row.id, t.clock.now()).token });
    expect(byApp.status, JSON.stringify(byApp.error)).toBe(200);
    const handed = await cashier.client.post("/counter/redemptions/consume", { memberRef: byApp.body.memberRef, redemptionId: held.id });
    expect(handed.status, JSON.stringify(handed.error)).toBe(200);
  });

  it("an altered code, or a well-signed one for a card that does not exist, is 400 token_invalid", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const code = await cardCodeOf(member.row.id);
    const altered = `${code.slice(0, -1)}${code.endsWith("A") ? "B" : "A"}`;
    expect((await resolve(cashier, { token: altered })).error?.code).toBe("token_invalid");
    const ghost = t.ctx.passes.cardCodes?.issue("AAAAAAAAAAAAAAAA", 1) ?? "";
    expect((await resolve(cashier, { token: ghost })).error?.code).toBe("token_invalid");
  });

  it("a revoked code (its version bumped) is 400 token_invalid; the new one works", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const old = await cardCodeOf(member.row.id);
    expect(await revokeCardCode(t.db, member.row.id)).toBe(true);
    const fresh = await cardCodeOf(member.row.id);
    expect(fresh).not.toBe(old);
    expect(fresh).toMatch(/\.2\.[A-Z2-7]{16}$/);
    expect((await resolve(cashier, { token: old })).error?.code).toBe("token_invalid");
    expect((await resolve(cashier, { token: fresh })).status).toBe(200);
  });

  it("a counter password reset revokes the card code (a lost phone takes its pass with it)", async () => {
    const lead = await till(t, "store_lead");
    const cashier = await till(t);
    const member = await makeMember(t);
    const old = await cardCodeOf(member.row.id);
    const reset = await lead.client.post("/counter/password-resets", { cedula: member.cedula, checks: { originalDocument: true, photoMatches: true, nameMatches: true } });
    expect(reset.status, JSON.stringify(reset.error)).toBeLessThan(300);
    expect((await resolve(cashier, { token: old })).error?.code).toBe("token_invalid");
    const [line] = await audits(t, "member.password_reset_issued", { targetId: member.row.id });
    expect(line?.details).toMatchObject({ cardCodeRevoked: true });
  });

  it("while the wallet_passes flag is off the card code is 403 feature_off; the app's QR is not affected", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const code = await cardCodeOf(member.row.id);
    await setFlag(t, "wallet_passes", false);
    try {
      const res = await resolve(cashier, { token: code });
      expect(res.status).toBe(403);
      expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "wallet_passes" } });
      const qr = t.ctx.tokens.issueCounterToken(member.row.id, t.clock.now()).token;
      expect((await resolve(cashier, { token: qr })).status).toBe(200);
    } finally {
      await setFlag(t, "wallet_passes", true);
    }
  });

  it("the app's rotating QR (LBT1.) works as before: it identifies, and with purpose redeem it mints the presenceRef", async () => {
    const cashier = await till(t);
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 2_000 });
    await cardCodeOf(member.row.id);
    const qr = () => t.ctx.tokens.issueCounterToken(member.row.id, t.clock.now()).token;
    const identify = await resolve(cashier, { token: qr() });
    expect(identify.status).toBe(200);
    expect(identify.body.presenceRef).toBeUndefined();
    const redeem = await resolve(cashier, { token: qr(), purpose: "redeem" });
    expect(redeem.status, JSON.stringify(redeem.error)).toBe(200);
    expect(redeem.body.presenceRef).toMatch(/^LBP1\./);
  });
});
