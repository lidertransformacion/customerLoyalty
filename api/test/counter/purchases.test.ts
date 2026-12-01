import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ResolveMemberResponse } from "@/src/contract/api";
import { MEMBER_DAILY_PURCHASES, MEMBER_REF_MINUTES, STAMP_BONUS, TICKET_MAX_COP, TICKET_MIN_COP, WELCOME_BONUS } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { makeMember, makeMemberRef, makePilotStore, makePurchase, randomCedula, randomReceipt, setFlag } from "../helpers/factories";
import { auditText, audits, ledgerRows, memberRow, MINUTE, refFor, register, standAtNoon, till } from "./helpers";

/**
 * `POST /counter/purchases`: the receipt, the amount, and what the server makes of them.
 * Reversals and the list of today are in `reversals.test.ts` and `today.test.ts`.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  standAtNoon(t);
});

afterAll(() => t.close());

describe("registering a purchase", () => {
  it("COP 50.000 on a first visit: 50 cerezas, the place stamp and its 20, on top of the welcome", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const receipt = randomReceipt();
    const res = await register(t, cashier, member.row.id, { receiptRef: receipt });

    expect(res.status).toBe(201);
    expect(res.body.earned).toEqual({ base: 50, grainBonus: 0, prepaidBonus: 0, stampBonus: STAMP_BONUS, total: 50 + STAMP_BONUS, debtPaid: 0 });
    expect(res.body.stamps).toHaveLength(1);
    expect(res.body.stamps[0]).toMatchObject({ family: "place", key: "place:calle-93", storeId: "calle-93" });
    expect(res.body.level).toEqual({ before: "rumbo", after: "rumbo" });
    expect(res.body.purchase).toMatchObject({
      storeId: "calle-93",
      receiptRef: receipt.replace(/\D/g, "").replace(/^0+/, ""),
      amountCop: 50_000,
      grainAmountCop: 0,
      cerezasEarned: 50,
      stampBonus: STAMP_BONUS,
      stampsEarned: 1,
      status: "posted",
      identifiedBy: "qr",
      staff: { id: cashier.id, name: cashier.staff.row.name },
      memberFirstName: "Laura",
      memberLastInitial: "G.",
      memberCedulaLast4: member.cedula.slice(-4),
      reversible: true,
      reversal: null,
    });
    expect(res.body.member).toMatchObject({ cerezas: WELCOME_BONUS + 70, isNew: false, firstTimeAtStore: false, purchasesToday: 1 });

    const row = await memberRow(t, member.row.id);
    expect(row.cerezas).toBe(170);
    expect(row.visits).toBe(1);
    expect(row.last_purchase_at).not.toBeNull();
  });

  it("the second visit to the same house leaves no stamp", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    await register(t, cashier, member.row.id);
    const res = await register(t, cashier, member.row.id, { amountCop: 12_900 });
    expect(res.status).toBe(201);
    expect(res.body.earned).toEqual({ base: 12, grainBonus: 0, prepaidBonus: 0, stampBonus: 0, total: 12, debtPaid: 0 });
    expect(res.body.stamps).toEqual([]);
    expect(res.body.member.cerezas).toBe(WELCOME_BONUS + 70 + 12);
    expect(res.body.member.purchasesToday).toBe(2);
  });

  it("goes from the resolve to the purchase with the reference the server issued, and remembers how the member was identified", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const resolved = await cashier.client.post<ResolveMemberResponse>("/counter/members/resolve", { cedula: member.cedula });
    expect(resolved.status).toBe(200);
    const res = await cashier.client.post("/counter/purchases", { memberRef: resolved.body.memberRef, receiptRef: randomReceipt(), amountCop: 8_000 }, { idempotencyKey: true });
    expect(res.status).toBe(201);
    const purchase = await t.db.selectFrom("purchases").selectAll().where("member_id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(purchase.identified_by).toBe("cedula");
    expect(purchase.staff_id).toBe(cashier.id);
  });

  it("the server computes the cerezas: the beans count double and nothing the browser sends can add to them", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    // beans at the counter wait for the owner's switch (0003, review S7)
    await setFlag(t, "grain_at_counter", true);
    const res = await register(t, cashier, member.row.id, { amountCop: 60_000, grainAmountCop: 20_000 });
    await setFlag(t, "grain_at_counter", false);
    expect(res.status).toBe(201);
    expect(res.body.earned).toMatchObject({ base: 60, grainBonus: 20, total: 80 + STAMP_BONUS });
    expect(res.body.purchase.cerezasEarned).toBe(80);

    const invented = await cashier.client.post(
      "/counter/purchases",
      { memberRef: refFor(t, cashier, member.row.id), receiptRef: randomReceipt(), amountCop: 10_000, cerezas: 9_000 },
      { idempotencyKey: true },
    );
    expect(invented.status).toBe(400);
    expect(invented.error).toMatchObject({ code: "validation_failed", fields: { cerezas: "unknown" } });
  });

  it("writes one audit row, with ids and amounts and no cedula", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const res = await register(t, cashier, member.row.id);
    const rows = await audits(t, "purchase.registered", { targetId: res.body.purchase.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_type: "staff", actor_id: cashier.id, actor_role: "cashier", target_type: "purchase", store_id: "calle-93" });
    expect(rows[0]?.details).toMatchObject({ memberId: member.row.id, amountCop: 50_000, cerezas: 70, identifiedBy: "qr" });
    expect(await auditText(t)).not.toContain(member.cedula);
  });
});

describe("what a purchase is refused for", () => {
  it("422 amount_out_of_range below COP 1.000 and above COP 300.000; the edges themselves are fine", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    for (const amountCop of [0, -5_000, TICKET_MIN_COP - 1, TICKET_MAX_COP + 1, 5_000_000]) {
      const res = await register(t, cashier, member.row.id, { amountCop });
      expect(res.status, String(amountCop)).toBe(422);
      expect(res.error?.code).toBe("amount_out_of_range");
    }
    expect((await register(t, cashier, member.row.id, { amountCop: TICKET_MIN_COP })).body.earned.base).toBe(1);
    expect((await register(t, cashier, member.row.id, { amountCop: TICKET_MAX_COP })).body.earned.base).toBe(300);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS + 1 + STAMP_BONUS + 300);
  });

  it("400 for an amount that is not a whole number of pesos, 422 grain_exceeds_total for more beans than ticket", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const half = await register(t, cashier, member.row.id, { amountCop: 12_000.5 });
    expect(half.status).toBe(400);
    expect(half.error).toMatchObject({ code: "validation_failed", fields: { amountCop: "invalid" } });
    const text = await cashier.client.post("/counter/purchases", { memberRef: refFor(t, cashier, member.row.id), receiptRef: randomReceipt(), amountCop: "50000" }, { idempotencyKey: true });
    expect(text.error?.code).toBe("validation_failed");
    const beans = await register(t, cashier, member.row.id, { amountCop: 20_000, grainAmountCop: 20_001 });
    expect(beans.status).toBe(422);
    expect(beans.error?.code).toBe("grain_exceeds_total");
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS);
  });

  it("422 receipt_format_invalid for anything that is not a whole order number", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    for (const receiptRef of ["0118", "", "Orden", "00000123", "1".repeat(25)]) {
      const res = await register(t, cashier, member.row.id, { receiptRef });
      expect(res.status, receiptRef).toBe(422);
      expect(res.error).toMatchObject({ code: "receipt_format_invalid", fields: { receiptRef: "invalid" } });
    }
  });

  it("409 receipt_already_registered for the same receipt again, however it is spelled and whoever it is for", async () => {
    const cashier = await till(t);
    const other = await till(t);
    const member = await makeMember(t);
    const friend = await makeMember(t);
    const receipt = randomReceipt();
    expect((await register(t, cashier, member.row.id, { receiptRef: receipt })).status).toBe(201);

    // one Odoo order, however it is typed (0003: padded or not, hyphens or spaces, with Orden)
    const [session = "", login = "", sequence = ""] = receipt.split("-");
    const unpadded = `${Number(session)}-${Number(login)}-${Number(sequence)}`;
    for (const spelling of [receipt, unpadded, `Orden ${receipt}`, receipt.replace(/-/g, " "), `orden ${unpadded.replace(/-/g, " - ")}`]) {
      const again = await register(t, cashier, member.row.id, { receiptRef: spelling });
      expect(again.status, spelling).toBe(409);
      expect(again.error?.code).toBe("receipt_already_registered");
    }
    const forAFriend = await register(t, other, friend.row.id, { receiptRef: receipt });
    expect(forAFriend.status).toBe(409);
    expect(forAFriend.error?.code).toBe("receipt_already_registered");
    expect((await memberRow(t, friend.row.id)).cerezas).toBe(WELCOME_BONUS);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS + 70);
  });

  it(`429 member_daily_limit after ${MEMBER_DAILY_PURCHASES} purchases in a business day, with the seconds until tomorrow`, async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    for (let index = 0; index < MEMBER_DAILY_PURCHASES; index += 1) {
      expect((await register(t, cashier, member.row.id, { amountCop: 5_000 })).status).toBe(201);
    }
    const res = await register(t, cashier, member.row.id, { amountCop: 5_000 });
    expect(res.status).toBe(429);
    expect(res.error?.code).toBe("member_daily_limit");
    // the clock stands at noon in Bogotá: about twelve hours to go
    expect(res.error?.retryAfter).toBeGreaterThan(11 * 3600);
    expect(res.error?.retryAfter).toBeLessThanOrEqual(12 * 3600);
    expect(res.headers["retry-after"]).toBe(String(res.error?.retryAfter));
    expect((await memberRow(t, member.row.id)).visits).toBe(MEMBER_DAILY_PURCHASES);
  });

  it("403 store_not_pilot at a store that is not open for the pilot", async () => {
    const cashier = await till(t, "cashier", { storeId: "calle-85" });
    const member = await makeMember(t);
    const res = await register(t, cashier, member.row.id);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("store_not_pilot");
  });

  it("403 self_accrual_blocked for the staff member's own cedula, in any role", async () => {
    for (const role of ["cashier", "store_lead", "admin"] as const) {
      const cedula = randomCedula();
      const person = await till(t, role, { cedula });
      const own = await makeMember(t, { cedula });
      const res = await register(t, person, own.row.id);
      expect(res.status, role).toBe(403);
      expect(res.error?.code).toBe("self_accrual_blocked");
      expect((await memberRow(t, own.row.id)).cerezas).toBe(WELCOME_BONUS);
    }
  });

  it("403 account_suspended for a suspended member", async () => {
    const cashier = await till(t);
    const member = await makeMember(t, { status: "suspended" });
    const res = await register(t, cashier, member.row.id);
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("account_suspended");
  });

  it("403 feature_off while earn_counter is switched off", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    await setFlag(t, "earn_counter", false);
    try {
      const res = await register(t, cashier, member.row.id);
      expect(res.status).toBe(403);
      expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "earn_counter" } });
    } finally {
      await setFlag(t, "earn_counter", true);
    }
  });
});

describe("the member reference", () => {
  it("400 member_ref_invalid for one issued to another cashier, to another store, or to nobody", async () => {
    const cashier = await till(t);
    const colleague = await till(t);
    const member = await makeMember(t);
    const stolen = refFor(t, colleague, member.row.id);
    const elsewhere = makeMemberRef(t, { memberId: member.row.id, staffId: cashier.id, storeId: "zona-g" });
    const own = refFor(t, cashier, member.row.id);
    const tampered = `${own.slice(0, -2)}${own.endsWith("AA") ? "BB" : "AA"}`;
    for (const memberRef of [stolen, elsewhere, tampered, "LBR1.nothing", "", member.row.id]) {
      const res = await register(t, cashier, member.row.id, { memberRef });
      expect(res.status, memberRef.slice(0, 12)).toBe(400);
      expect(res.error?.code).toBe("member_ref_invalid");
    }
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS);
  });

  it(`410 member_ref_expired more than ${MEMBER_REF_MINUTES} minutes after the member was resolved`, async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const memberRef = refFor(t, cashier, member.row.id);
    t.clock.advance((MEMBER_REF_MINUTES - 1) * MINUTE);
    expect((await register(t, cashier, member.row.id, { memberRef })).status).toBe(201);
    t.clock.advance(MINUTE + 1000);
    const late = await register(t, cashier, member.row.id, { memberRef });
    expect(late.status).toBe(410);
    expect(late.error?.code).toBe("member_ref_expired");
  });

  it("404 member_not_found when the account behind it was deleted in the meantime", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const memberRef = refFor(t, cashier, member.row.id);
    await t.db.updateTable("members").set({ status: "deleted", deleted_at: t.clock.now(), name: null }).where("id", "=", member.row.id).execute();
    const res = await register(t, cashier, member.row.id, { memberRef });
    expect(res.status).toBe(404);
    expect(res.error?.code).toBe("member_not_found");
  });
});

describe("the Idempotency-Key", () => {
  it("is mandatory", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const res = await cashier.client.post("/counter/purchases", { memberRef: refFor(t, cashier, member.row.id), receiptRef: randomReceipt(), amountCop: 5_000 });
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed", fields: { "idempotency-key": "required" } });
  });

  it("the same request again returns the same purchase and credits nothing twice", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const body = { memberRef: refFor(t, cashier, member.row.id), receiptRef: randomReceipt(), amountCop: 50_000 };
    const key = crypto.randomUUID();
    const first = await register(t, cashier, member.row.id, body, { idempotencyKey: key });
    expect(first.status).toBe(201);
    const rowsAfterFirst = await ledgerRows(t, member.row.id);

    // the retry: upper case, as a proxy might send it, and with the receipt typed another way
    const retry = await register(t, cashier, member.row.id, { ...body, receiptRef: `Orden ${body.receiptRef}` }, { idempotencyKey: key.toUpperCase() });
    expect(retry.status).toBe(201);
    expect(retry.body.purchase.id).toBe(first.body.purchase.id);
    expect(retry.body.earned).toEqual(first.body.earned);
    expect(retry.body.stamps.map((stamp) => stamp.id)).toEqual(first.body.stamps.map((stamp) => stamp.id));
    expect(retry.body.level).toEqual(first.body.level);
    expect(retry.body.member.cerezas).toBe(WELCOME_BONUS + 70);

    expect(await ledgerRows(t, member.row.id)).toBe(rowsAfterFirst);
    expect((await memberRow(t, member.row.id)).visits).toBe(1);
    expect(await audits(t, "purchase.registered", { targetId: first.body.purchase.id })).toHaveLength(1);
  });

  it("409 idempotency_key_reused for the same key with another amount, another receipt or another member", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const friend = await makeMember(t);
    const body = { memberRef: refFor(t, cashier, member.row.id), receiptRef: randomReceipt(), amountCop: 50_000 };
    const key = crypto.randomUUID();
    expect((await register(t, cashier, member.row.id, body, { idempotencyKey: key })).status).toBe(201);

    for (const changed of [{ ...body, amountCop: 250_000 }, { ...body, receiptRef: randomReceipt() }, { ...body, memberRef: refFor(t, cashier, friend.row.id) }]) {
      const res = await register(t, cashier, member.row.id, changed, { idempotencyKey: key });
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe("idempotency_key_reused");
    }
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS + 70);
    expect((await memberRow(t, friend.row.id)).cerezas).toBe(WELCOME_BONUS);
  });

  it("the same form sent twice at once registers one purchase", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    const body = { memberRef: refFor(t, cashier, member.row.id), receiptRef: randomReceipt(), amountCop: 30_000 };
    const key = crypto.randomUUID();
    const [a, b] = await Promise.all([
      register(t, cashier, member.row.id, body, { idempotencyKey: key }),
      register(t, cashier, member.row.id, body, { idempotencyKey: key }),
    ]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.purchase.id).toBe(b.body.purchase.id);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS + 30 + STAMP_BONUS);
    expect((await memberRow(t, member.row.id)).visits).toBe(1);
  });
});

describe("two tills at once", () => {
  it("the same receipt for two members: exactly one wins", async () => {
    const one = await till(t);
    const two = await till(t);
    const first = await makeMember(t);
    const second = await makeMember(t);
    const receiptRef = randomReceipt();
    const results = await Promise.all([register(t, one, first.row.id, { receiptRef }), register(t, two, second.row.id, { receiptRef })]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(results.find((res) => res.status === 409)?.error?.code).toBe("receipt_already_registered");
    const balances = [(await memberRow(t, first.row.id)).cerezas, (await memberRow(t, second.row.id)).cerezas].sort((a, b) => a - b);
    expect(balances).toEqual([WELCOME_BONUS, WELCOME_BONUS + 70]);
    const posted = await t.db.selectFrom("purchases").select("id").where("receipt_ref", "=", receiptRef.replace(/\D/g, "").replace(/^0+/, "")).execute();
    expect(posted).toHaveLength(1);
  });

  it("the same receipt for the same member from two tills: exactly one wins", async () => {
    const one = await till(t);
    const two = await till(t);
    const member = await makeMember(t);
    const receiptRef = randomReceipt();
    const results = await Promise.all([register(t, one, member.row.id, { receiptRef }), register(t, two, member.row.id, { receiptRef })]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
    expect((await memberRow(t, member.row.id)).cerezas).toBe(WELCOME_BONUS + 70);
  });

  it("five purchases for one member at once never pass the daily limit, and the stamp is granted once", async () => {
    const tills = await Promise.all([till(t), till(t), till(t), till(t), till(t)]);
    const member = await makeMember(t);
    const results = await Promise.all(tills.map((who) => register(t, who, member.row.id, { amountCop: 10_000 })));
    const statuses = results.map((res) => res.status).sort();
    expect(statuses).toEqual([201, 201, 201, 429, 429]);
    const row = await memberRow(t, member.row.id);
    expect(row.visits).toBe(MEMBER_DAILY_PURCHASES);
    expect(row.cerezas).toBe(WELCOME_BONUS + 3 * 10 + STAMP_BONUS);
    const stamps = await t.db.selectFrom("stamps").select("id").where("member_id", "=", member.row.id).where("family", "=", "place").execute();
    expect(stamps).toHaveLength(1);
  });

  it("a purchase made by the factory and one by the route keep the ledger in step", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    await makePurchase(t, member.row.id, { amountCop: 20_000 });
    const res = await register(t, cashier, member.row.id, { amountCop: 7_000 });
    expect(res.status).toBe(201);
    const last = await t.db.selectFrom("cereza_ledger").select("balance_after").where("member_id", "=", member.row.id).orderBy("id", "desc").limit(1).executeTakeFirstOrThrow();
    expect(last.balance_after).toBe((await memberRow(t, member.row.id)).cerezas);
    expect(last.balance_after).toBe(WELCOME_BONUS + 20 + STAMP_BONUS + 7);
  });
});
