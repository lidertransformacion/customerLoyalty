import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MemberOrderView, MemberOrdersResponse } from "@/src/contract/api";
import { ORDER_MAX_OPEN_PER_MEMBER } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { act, bar, boardOf, eventsOf, guest, openForOrders, orderBody, placed, sendOrder, type Guest } from "./helpers";

/**
 * Schema 21 (29-Dec, after the QA of 28-Dec): the bar presses «Empezar» before an order reads
 * «En preparación»; the member may call off an order the bar has not started; an order left open
 * from an earlier business day closes by itself.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await openForOrders(t);
});

afterAll(() => t.close());

beforeEach(() => t.clock.reset());

async function auditActions(orderId: string): Promise<{ action: string; actor_type: string }[]> {
  return t.db.selectFrom("audit_log").select(["action", "actor_type"]).where("target_type", "=", "order").where("target_id", "=", orderId).orderBy("id").execute();
}

function cancelMine(who: Guest, id: string) {
  return who.client.post<{ order: MemberOrderView }>(`/me/orders/${id}/cancel`);
}

async function mine(who: Guest): Promise<MemberOrderView[]> {
  const res = await who.client.get<MemberOrdersResponse>("/me/orders");
  expect(res.status).toBe(200);
  return res.body.items;
}

describe("POST /orders/:id/accept: «Empezar»", () => {
  it("marks when the bar took the order; the member reads it; accepting twice is harmless", async () => {
    const cashier = await bar(t);
    const ana = await guest(t);
    const order = await placed(ana);
    expect(order.acceptedAt).toBeNull();

    t.clock.advance(90_000);
    const first = await act(cashier, order.id, "accept");
    expect(first.status).toBe(200);
    expect(first.body.order.acceptedAt).not.toBeNull();
    expect(first.body.order.status).toBe("received");

    const again = await act(cashier, order.id, "accept");
    expect(again.status).toBe(200);
    expect(again.body.order.acceptedAt).toBe(first.body.order.acceptedAt);
    expect(await eventsOf(t, order.id)).toEqual(["created", "accepted"]);
    expect((await auditActions(order.id)).map((row) => row.action)).toEqual(["order.created", "order.accepted"]);

    const [seen] = await mine(ana);
    expect(seen).toMatchObject({ id: order.id, acceptedAt: first.body.order.acceptedAt, cancelReason: null });
  });

  it("409 conflict on a cancelled or delivered order, with its status", async () => {
    const cashier = await bar(t);
    const delivered = await placed(await guest(t));
    await act(cashier, delivered.id, "deliver");
    const onDelivered = await act(cashier, delivered.id, "accept");
    expect(onDelivered.status).toBe(409);
    expect(onDelivered.error).toMatchObject({ code: "conflict", details: { orderStatus: "delivered" } });

    const cancelled = await placed(await guest(t));
    await act(cashier, cancelled.id, "cancel", { reason: "mistake" });
    const onCancelled = await act(cashier, cancelled.id, "accept");
    expect(onCancelled.status).toBe(409);
    expect(onCancelled.error).toMatchObject({ code: "conflict", details: { orderStatus: "cancelled" } });
  });

  it("delivering straight away still works: an order needs no «Empezar» first", async () => {
    const cashier = await bar(t);
    const order = await placed(await guest(t));
    const res = await act(cashier, order.id, "deliver");
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: "delivered", acceptedAt: null });
  });
});

describe("POST /me/orders/:id/cancel: the member calls it off", () => {
  it("while the bar has not started it: cancelled with reason `member`, by the member, visible to the bar", async () => {
    const cashier = await bar(t);
    const ana = await guest(t);
    const order = await placed(ana);

    const res = await cancelMine(ana, order.id);
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: "cancelled", cancelReason: "member" });
    expect(res.body.order.cancelledAt).not.toBeNull();

    const again = await cancelMine(ana, order.id);
    expect(again.status).toBe(200);
    expect(again.body.order.cancelledAt).toBe(res.body.order.cancelledAt);

    expect(await eventsOf(t, order.id)).toEqual(["created", "cancelled"]);
    expect(await auditActions(order.id)).toEqual([
      { action: "order.created", actor_type: "member" },
      { action: "order.cancelled", actor_type: "member" },
    ]);
    const row = await t.db.selectFrom("orders").select(["cancelled_by", "cancel_reason"]).where("id", "=", order.id).executeTakeFirstOrThrow();
    expect(row).toEqual({ cancelled_by: null, cancel_reason: "member" });

    const board = await boardOf(cashier, "today");
    expect(board.items.find((item) => item.id === order.id)).toMatchObject({ status: "cancelled", cancelReason: "member" });
  });

  it("once the bar pressed «Empezar»: 409 conflict with `orderAccepted`; delivered: 409 with the status", async () => {
    const cashier = await bar(t);
    const ana = await guest(t);
    const order = await placed(ana);
    await act(cashier, order.id, "accept");
    const late = await cancelMine(ana, order.id);
    expect(late.status).toBe(409);
    expect(late.error).toMatchObject({ code: "conflict", details: { orderStatus: "received", orderAccepted: true } });

    await act(cashier, order.id, "deliver");
    const afterwards = await cancelMine(ana, order.id);
    expect(afterwards.status).toBe(409);
    expect(afterwards.error).toMatchObject({ code: "conflict", details: { orderStatus: "delivered" } });
    expect((await mine(ana))[0]?.status).toBe("delivered");
  });

  it("another member's order is 404, and nothing changes", async () => {
    const ana = await guest(t);
    const order = await placed(ana);
    const someoneElse = await guest(t, { name: "Camilo Andrés Peña" });
    const res = await cancelMine(someoneElse, order.id);
    expect(res.status).toBe(404);
    expect((await mine(ana))[0]?.status).toBe("received");
  });

  it("the bar may not use the member's or the server's reasons", async () => {
    const cashier = await bar(t);
    const order = await placed(await guest(t));
    for (const reason of ["member", "expired"]) {
      const res = await act(cashier, order.id, "cancel", { reason });
      expect(res.status).toBe(400);
    }
  });
});

describe("an order left open from an earlier business day", () => {
  it("closes by itself as `expired` when the member or the bar looks again; an order of today is untouched", async () => {
    const ana = await guest(t);
    const yesterday = await placed(ana);
    t.clock.advance(26 * 3_600_000);
    // the bar signs in today (a staff session of yesterday would have ended)
    const cashier = await bar(t);
    const today = await placed(ana, orderBody({ mode: "pickup", table: null }));

    const items = await mine(ana);
    expect(items.find((item) => item.id === yesterday.id)).toMatchObject({ status: "cancelled", cancelReason: "expired" });
    expect(items.find((item) => item.id === today.id)).toMatchObject({ status: "received", cancelReason: null });

    expect(await eventsOf(t, yesterday.id)).toEqual(["created", "expired"]);
    expect(await auditActions(yesterday.id)).toEqual([
      { action: "order.created", actor_type: "member" },
      { action: "order.expired", actor_type: "system" },
    ]);
    const event = await t.db.selectFrom("order_events").select(["actor_type", "actor_id"]).where("order_id", "=", yesterday.id).where("kind", "=", "expired").executeTakeFirstOrThrow();
    expect(event).toEqual({ actor_type: "system", actor_id: null });

    // the board of the store shows it among the cancelled of the week, never among the new ones
    const board = await boardOf(cashier, "week");
    expect(board.items.find((item) => item.id === yesterday.id)).toMatchObject({ status: "cancelled", cancelReason: "expired" });
    expect(board.items.filter((item) => item.status === "received").map((item) => item.id)).toContain(today.id);
  });

  it("does not count against the member's open orders the next day", async () => {
    const ana = await guest(t);
    for (let i = 0; i < ORDER_MAX_OPEN_PER_MEMBER; i += 1) await placed(ana);
    const refused = await sendOrder(ana);
    expect(refused.status).toBe(409);
    t.clock.advance(26 * 3_600_000);
    const allowed = await sendOrder(ana);
    expect(allowed.status).toBe(201);
    const open = await t.db.selectFrom("orders").select(["status", "cancel_reason"]).where("member_id", "=", ana.id).execute();
    expect(open.filter((row) => row.status === "received")).toHaveLength(1);
    expect(open.filter((row) => row.cancel_reason === "expired")).toHaveLength(ORDER_MAX_OPEN_PER_MEMBER);
  });
});
