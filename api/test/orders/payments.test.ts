import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MemberOrdersResponse, OrderResponse, PayOrderResponse } from "@/src/contract/api";
import { ORDER_PAYMENT_PENDING_EXPIRY_MINUTES } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { memberClient, setFlag } from "../helpers/factories";
import { createFakeProvider, postNotice, type FakeProvider } from "../wallet/helpers";
import { act, bar, boardOf, guest, openForOrders, orderBody, placed, sendOrder, type Guest } from "./helpers";

/**
 * An order paid from the phone (schema 18): the member's path through the development provider
 * (`PAYMENTS_PROVIDER=sandbox`), the refusals, the expiry, and what the bar sees; then the
 * provider's side (webhook, a gateway that fails) through the wallet tests' fake provider, plugged
 * in at the same seam. No card data exists anywhere in these tests, because none reaches the server.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp({ env: { PAYMENTS_PROVIDER: "sandbox" } });
  await openForOrders(t);
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  await setFlag(t, "payments", true);
});

const MINUTE = 60_000;

function pay(who: Guest, orderId: string) {
  return who.client.post<PayOrderResponse>(`/me/orders/${orderId}/pay`, {});
}

function follow(who: Guest, orderId: string) {
  return who.client.get<OrderResponse>(`/me/orders/${orderId}/payment`);
}

function decide(who: Guest, orderId: string, outcome: "approved" | "declined") {
  return who.client.post<OrderResponse>(`/me/orders/${orderId}/pay/sandbox`, { outcome });
}

async function cardOrder(who: Guest) {
  return placed(who, orderBody({ payment: "card" }));
}

async function paymentsOf(orderId: string) {
  return t.db.selectFrom("order_payments").selectAll().where("order_id", "=", orderId).orderBy("created_at").execute();
}

async function auditOf(orderId: string) {
  const rows = await t.db.selectFrom("audit_log").select(["action", "details", "target_type", "target_id"]).where("action", "in", ["orders.payment_created", "orders.payment_settled"]).orderBy("id").execute();
  return rows.filter((row) => (row.details as { orderId?: string }).orderId === orderId);
}

describe("POST /me/orders with payment", () => {
  it("left out or `till`: the order is paid at the counter, as every order before, and both hash alike", async () => {
    const laura = await guest(t);
    const key = randomUUID();
    const first = await sendOrder(laura, orderBody(), key);
    expect(first.status, JSON.stringify(first.error)).toBe(201);
    expect(first.body.order).toMatchObject({ payment: "till", paymentStatus: "none" });
    // the same key with `payment: "till"` spelled out is the same request (a 0013-era body replays)
    const spelled = await sendOrder(laura, orderBody({ payment: "till" }), key);
    expect(spelled.status).toBe(201);
    expect(spelled.body.order.id).toBe(first.body.order.id);
    // and with a card it is another request
    const other = await sendOrder(laura, orderBody({ payment: "card" }), key);
    expect(other.status).toBe(409);
    expect(other.error?.code).toBe("idempotency_key_reused");
  });

  it("`card`: the order is at the bar at once with its payment pending; the audit says so and nothing else", async () => {
    const laura = await guest(t);
    const res = await sendOrder(laura, orderBody({ payment: "card" }));
    expect(res.status, JSON.stringify(res.error)).toBe(201);
    expect(res.body.order).toMatchObject({ payment: "card", paymentStatus: "pending", status: "received" });
    const line = await t.db.selectFrom("audit_log").select("details").where("action", "=", "order.created").where("target_id", "=", res.body.order.id).executeTakeFirstOrThrow();
    expect(line.details).toMatchObject({ payment: "card" });
    const board = await boardOf(await bar(t));
    expect(board.items.find((item) => item.id === res.body.order.id)).toMatchObject({ payment: "card", paymentStatus: "pending" });
  });

  it("`card` needs the payments flag, and something to charge", async () => {
    const laura = await guest(t);
    await setFlag(t, "payments", false);
    const off = await sendOrder(laura, orderBody({ payment: "card" }));
    expect(off.status).toBe(403);
    expect(off.error).toMatchObject({ code: "feature_off", details: { flag: "payments" } });
    await setFlag(t, "payments", true);
    const free = await sendOrder(laura, orderBody({ payment: "card", lines: [{ itemId: "co-agua", name: "Agua", quantity: 1, unitPriceCop: 0 }] }));
    expect(free.status).toBe(400);
    expect(free.error).toMatchObject({ code: "validation_failed", fields: { payment: "not_allowed" } });
    expect((await sendOrder(laura, orderBody({ payment: "cash" as never }))).status).toBe(400);
  });
});

describe("POST /me/orders/:id/pay", () => {
  it("needs a session, the member's own order, a card order that is still open, and the flag", async () => {
    const laura = await guest(t);
    const order = await cardOrder(laura);
    expect((await t.client().post(`/me/orders/${order.id}/pay`, {})).status).toBe(401);
    const stranger = await guest(t);
    expect((await pay(stranger, order.id)).status).toBe(404);
    expect((await follow(stranger, order.id)).status).toBe(404);
    expect((await decide(stranger, order.id, "approved")).status).toBe(404);
    expect((await pay(laura, randomUUID())).status).toBe(404);

    const till = await placed(laura);
    const notCard = await pay(laura, till.id);
    expect(notCard.status).toBe(409);
    expect(notCard.error).toMatchObject({ code: "conflict", details: { payment: "not_card" } });

    await setFlag(t, "payments", false);
    const off = await pay(laura, order.id);
    expect(off.status).toBe(403);
    expect(off.error).toMatchObject({ code: "feature_off", details: { flag: "payments" } });
    await setFlag(t, "payments", true);

    const delivered = await cardOrder(laura);
    expect((await act(await bar(t), delivered.id, "deliver")).status).toBe(200);
    const closed = await pay(laura, delivered.id);
    expect(closed.status).toBe(409);
    expect(closed.error).toMatchObject({ code: "conflict", details: { payment: "closed" } });
    expect(await paymentsOf(till.id)).toEqual([]);
    expect(await paymentsOf(delivered.id)).toEqual([]);
  });

  it("sends the member to the sandbox page, and again to the same page while it is pending", async () => {
    const laura = await guest(t);
    const order = await cardOrder(laura);
    const res = await pay(laura, order.id);
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const [payment] = await paymentsOf(order.id);
    expect(payment).toMatchObject({ status: "pending", provider: "sandbox", amount_cop: order.totalCop, member_id: laura.id });
    expect(payment!.reference).toMatch(/^P-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{6}$/);
    expect(res.body.next).toEqual({ kind: "redirect", url: `/pedidos/${order.id}/pago/sandbox?payment=${payment!.id}` });
    expect(res.body.order).toMatchObject({ id: order.id, payment: "card", paymentStatus: "pending" });

    const again = await pay(laura, order.id);
    expect(again.status).toBe(200);
    expect(again.body.next).toEqual(res.body.next);
    expect(await paymentsOf(order.id)).toHaveLength(1);
    expect((await follow(laura, order.id)).body.order.paymentStatus).toBe("pending");

    const audit = await auditOf(order.id);
    expect(audit.map((row) => row.action)).toEqual(["orders.payment_created"]);
    expect(audit[0]).toMatchObject({ target_type: "order_payment", target_id: payment!.id });
    expect(audit[0]?.details).toMatchObject({ orderId: order.id, amountCop: order.totalCop, provider: "sandbox", reference: payment!.reference });
  });

  it("approved: the order is paid for the member and for the bar, settled once however often it is decided", async () => {
    const laura = await guest(t);
    const order = await cardOrder(laura);
    await pay(laura, order.id);
    const approved = await decide(laura, order.id, "approved");
    expect(approved.status).toBe(200);
    expect(approved.body.order).toMatchObject({ id: order.id, paymentStatus: "paid", status: "received" });

    // the same decision again, the other one, and asking again: nothing changes
    expect((await decide(laura, order.id, "approved")).body.order.paymentStatus).toBe("paid");
    expect((await decide(laura, order.id, "declined")).body.order.paymentStatus).toBe("paid");
    expect((await follow(laura, order.id)).body.order.paymentStatus).toBe("paid");
    const paid = await pay(laura, order.id);
    expect(paid.status).toBe(409);
    expect(paid.error).toMatchObject({ code: "conflict", details: { payment: "paid" } });

    const [payment] = await paymentsOf(order.id);
    expect(payment).toMatchObject({ status: "approved" });
    expect(payment!.settled_at).not.toBeNull();
    const mine = await laura.client.get<MemberOrdersResponse>("/me/orders");
    expect(mine.body.items.find((item) => item.id === order.id)).toMatchObject({ payment: "card", paymentStatus: "paid" });
    const board = await boardOf(await bar(t));
    expect(board.items.find((item) => item.id === order.id)).toMatchObject({ payment: "card", paymentStatus: "paid" });

    const audit = await auditOf(order.id);
    expect(audit.map((row) => row.action)).toEqual(["orders.payment_created", "orders.payment_settled"]);
    expect(audit[1]?.details).toMatchObject({ status: "approved", paid: true, via: "sandbox", amountCop: order.totalCop });
    const events = await t.db.selectFrom("payment_events").select(["source", "status", "topup_id"]).where("order_payment_id", "=", payment!.id).orderBy("id").execute();
    expect(events.map((row) => [row.source, row.status, row.topup_id])).toEqual([
      ["create", "pending", null],
      ["sandbox", "approved", null],
    ]);
    // the bar still delivers it, without charging
    expect((await act(await bar(t), order.id, "deliver")).body.order).toMatchObject({ status: "delivered", paymentStatus: "paid" });
  });

  it("declined: the order's payment failed (the till charges), and paying again is a new attempt", async () => {
    const laura = await guest(t);
    const order = await cardOrder(laura);
    await pay(laura, order.id);
    const declined = await decide(laura, order.id, "declined");
    expect(declined.body.order).toMatchObject({ paymentStatus: "failed", status: "received" });
    expect((await boardOf(await bar(t))).items.find((item) => item.id === order.id)).toMatchObject({ paymentStatus: "failed" });

    const retry = await pay(laura, order.id);
    expect(retry.status, JSON.stringify(retry.error)).toBe(200);
    expect(retry.body.order.paymentStatus).toBe("pending");
    const payments = await paymentsOf(order.id);
    expect(payments.map((row) => row.status)).toEqual(["declined", "pending"]);
    expect(retry.body.next).toEqual({ kind: "redirect", url: `/pedidos/${order.id}/pago/sandbox?payment=${payments[1]!.id}` });
    expect((await decide(laura, order.id, "approved")).body.order.paymentStatus).toBe("paid");
    expect((await auditOf(order.id)).map((row) => row.action)).toEqual(["orders.payment_created", "orders.payment_settled", "orders.payment_created", "orders.payment_settled"]);
  });

  it("a payment nobody finishes expires after the window and fails the order; too late to approve it from the sandbox", async () => {
    const laura = await guest(t);
    const order = await cardOrder(laura);
    await pay(laura, order.id);
    t.clock.advance((ORDER_PAYMENT_PENDING_EXPIRY_MINUTES - 1) * MINUTE);
    expect((await follow(laura, order.id)).body.order.paymentStatus).toBe("pending");
    t.clock.advance(2 * MINUTE);
    expect((await follow(laura, order.id)).body.order.paymentStatus).toBe("failed");
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "expired" });
    expect((await decide(laura, order.id, "approved")).body.order.paymentStatus).toBe("failed");
    const audit = await auditOf(order.id);
    expect(audit.at(-1)?.details).toMatchObject({ status: "expired", paid: false, via: "expiry" });
    // paying again starts afresh
    expect((await pay(laura, order.id)).body.next).toMatchObject({ kind: "redirect" });
    expect(await paymentsOf(order.id)).toHaveLength(2);
  });

  it("the till order's payment can be followed too: it simply answers the order", async () => {
    const laura = await guest(t);
    const till = await placed(laura);
    expect((await follow(laura, till.id)).body.order).toMatchObject({ id: till.id, payment: "till", paymentStatus: "none" });
  });
});

describe("the provider's side", () => {
  let p: TestApp;
  let fake: FakeProvider;
  let failNextCard = false;

  beforeAll(async () => {
    fake = createFakeProvider();
    const checkout = fake.createCardCheckout;
    fake.createCardCheckout = async (input) => {
      if (failNextCard) {
        failNextCard = false;
        throw new Error("the fake gateway is down");
      }
      return checkout(input);
    };
    p = await createTestApp({ database: t.database, payments: fake });
  });

  afterAll(() => p.app.close());

  beforeEach(() => {
    p.clock.reset();
    fake.statuses.clear();
  });

  async function pendingCard(who: Guest) {
    const order = await placed(who, orderBody({ payment: "card" }));
    const res = await who.client.post<PayOrderResponse>(`/me/orders/${order.id}/pay`, {});
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const [payment] = await paymentsOf(order.id);
    // a hosted checkout: no provider id until it is paid, our reference on the page
    expect(payment).toMatchObject({ status: "pending", provider: "fakepay", provider_ref: null });
    expect(res.body.next).toEqual({ kind: "redirect", url: `https://pay.example/card/${payment!.reference}` });
    return { order, payment: payment! };
  }

  it("a signed APPROVED with our P- reference pays the order, learns the provider's id, and a repeat changes nothing", async () => {
    const laura = await guest(p);
    const { order, payment } = await pendingCard(laura);
    const notice = fake.notice({ ref: "fp_order_1", reference: payment.reference, status: "approved", amountCop: order.totalCop });
    const res = await postNotice(p, "fakepay", notice);
    expect(res.statusCode, res.body).toBe(200);
    const row = await t.db.selectFrom("order_payments").selectAll().where("id", "=", payment.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "approved", provider_ref: "fp_order_1" });
    expect((await t.db.selectFrom("orders").select("payment_status").where("id", "=", order.id).executeTakeFirstOrThrow()).payment_status).toBe("paid");
    // by the provider's id this time
    expect((await postNotice(p, "fakepay", fake.notice({ ref: "fp_order_1", status: "approved", amountCop: order.totalCop }))).statusCode).toBe(200);
    expect((await auditOf(order.id)).map((row) => row.action)).toEqual(["orders.payment_created", "orders.payment_settled"]);
    const events = await t.db.selectFrom("payment_events").select(["source", "signature_ok", "topup_id"]).where("order_payment_id", "=", payment.id).orderBy("id").execute();
    expect(events.filter((row) => row.source === "webhook")).toHaveLength(2);
    expect(events.every((row) => row.topup_id === null)).toBe(true);
    // no wallet money moved
    expect(await t.db.selectFrom("wallet_ledger").select("id").where("member_id", "=", laura.id).execute()).toEqual([]);
  });

  it("an APPROVED for another amount does not pay the order", async () => {
    const laura = await guest(p);
    const { order, payment } = await pendingCard(laura);
    expect((await postNotice(p, "fakepay", fake.notice({ ref: "fp_order_2", reference: payment.reference, status: "approved", amountCop: 1_000 }))).statusCode).toBe(200);
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "error" });
    expect((await laura.client.get<OrderResponse>(`/me/orders/${order.id}/payment`)).body.order.paymentStatus).toBe("failed");
    expect((await auditOf(order.id)).at(-1)?.details).toMatchObject({ paid: false, reason: "amount_mismatch", chargedCop: 1_000 });
  });

  it("a notice about a P- reference nobody knows is logged and answered 200; a bad signature is 401 and changes nothing", async () => {
    const laura = await guest(p);
    const { order, payment } = await pendingCard(laura);
    expect((await postNotice(p, "fakepay", fake.notice({ ref: null, reference: "P-NOBODY", status: "approved" }))).statusCode).toBe(200);
    const forged = fake.notice({ ref: null, reference: payment.reference, status: "approved", amountCop: order.totalCop }, "somebody-else's-secret");
    expect((await postNotice(p, "fakepay", forged)).statusCode).toBe(401);
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "pending" });
    expect((await postNotice(p, "fakepay", fake.notice({ ref: null, reference: payment.reference, status: "declined" }))).statusCode).toBe(200);
    expect((await laura.client.get<OrderResponse>(`/me/orders/${order.id}/payment`)).body.order.paymentStatus).toBe("failed");
  });

  it("a poll settles what the provider says, and a late APPROVED after the expiry still pays the order", async () => {
    const laura = await guest(p);
    const { order, payment } = await pendingCard(laura);
    p.clock.advance(6_000);
    fake.statuses.set(payment.reference, { status: "pending" });
    expect((await laura.client.get<OrderResponse>(`/me/orders/${order.id}/payment`)).body.order.paymentStatus).toBe("pending");
    p.clock.advance((ORDER_PAYMENT_PENDING_EXPIRY_MINUTES + 1) * MINUTE);
    expect((await laura.client.get<OrderResponse>(`/me/orders/${order.id}/payment`)).body.order.paymentStatus).toBe("failed");
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "expired" });
    expect((await postNotice(p, "fakepay", fake.notice({ ref: "fp_late", reference: payment.reference, status: "approved", amountCop: order.totalCop }))).statusCode).toBe(200);
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "approved", provider_ref: "fp_late" });
    expect((await laura.client.get<OrderResponse>(`/me/orders/${order.id}/payment`)).body.order.paymentStatus).toBe("paid");
  });

  it("a gateway that fails while starting leaves the payment in error and the order failed, with nothing to follow; the member tries again", async () => {
    const laura = await guest(p);
    const order = await placed(laura, orderBody({ payment: "card" }));
    failNextCard = true;
    const res = await laura.client.post<PayOrderResponse>(`/me/orders/${order.id}/pay`, {});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ order: { paymentStatus: "failed" }, next: { kind: "none" } });
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "error" });
    const retry = await laura.client.post<PayOrderResponse>(`/me/orders/${order.id}/pay`, {});
    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({ order: { paymentStatus: "pending" }, next: { kind: "redirect" } });
  });

  it("the sandbox route does not exist on a server with another provider", async () => {
    const laura = await guest(p);
    const { order } = await pendingCard(laura);
    expect((await laura.client.post(`/me/orders/${order.id}/pay/sandbox`, { outcome: "approved" })).status).toBe(404);
    expect((await paymentsOf(order.id))[0]).toMatchObject({ status: "pending" });
  });

  it("a server with no provider refuses to start a card payment, and to take a card order", async () => {
    const bare = await createTestApp({ database: t.database, payments: null });
    try {
      const laura = await guest(bare);
      const res = await sendOrder(laura, orderBody({ payment: "card" }));
      expect(res.status).toBe(403);
      expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "payments" } });
      const order = await placed(await guest(p), orderBody({ payment: "card" }));
      const pending = await t.db.selectFrom("orders").select("member_id").where("id", "=", order.id).executeTakeFirstOrThrow();
      const same = await memberClient(bare, pending.member_id);
      const pay = await same.post(`/me/orders/${order.id}/pay`, {});
      expect(pay.status).toBe(403);
      expect(pay.error).toMatchObject({ code: "feature_off", details: { flag: "payments" } });
    } finally {
      await bare.app.close();
    }
  });
});
