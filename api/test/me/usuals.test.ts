import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { USUALS_MAX, type UsualsResponse } from "@/src/contract/api";

import { createTestApp, type TestApp } from "../helpers/app";
import { grantConsent, makePolicy } from "../helpers/factories";
import { bar, guest, openForOrders, orderBody, placed } from "../orders/helpers";

/**
 * `GET /me/usuals`, «¿Lo de siempre?»: the member's own orders weigh most, then what they look
 * at; a cancelled order does not count; nobody sees another member's usuals.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePolicy(t, "test-1");
  await openForOrders(t);
});

afterAll(() => t.close());

const line = (itemId: string, quantity: number) => ({ itemId, name: itemId, quantity, unitPriceCop: 10_000 });

describe("GET /me/usuals", () => {
  it("is empty for a member who has not ordered or looked at anything", async () => {
    const who = await guest(t);
    const res = await who.client.get<UsualsResponse>("/me/usuals");
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
  });

  it("ranks what was ordered most first, leaves cancelled orders out, and adds what the member looked at", async () => {
    const who = await guest(t);
    await grantConsent(t, who.id, "personalisation");
    await placed(who, orderBody({ lines: [line("co-cappuccino", 2), line("co-pandeyuca", 1)] }));
    await placed(who, orderBody({ lines: [line("co-cappuccino", 1)] }));
    const dropped = await placed(who, orderBody({ lines: [line("co-carajillo", 9)] }));
    const cashier = await bar(t);
    expect((await cashier.client.post(`/orders/${dropped.id}/cancel`, { reason: "member_left" })).status).toBe(200);

    const at = t.clock.now().toISOString();
    const sent = await who.client.post("/me/events", {
      events: [
        { id: crypto.randomUUID(), type: "item_view", at, itemId: "co-flat-white" },
        { id: crypto.randomUUID(), type: "pick_tap", at, itemId: "co-flat-white" },
        { id: crypto.randomUUID(), type: "item_view", at, itemId: "co-pandeyuca" },
      ],
    });
    expect(sent.status).toBe(202);

    const res = await who.client.get<UsualsResponse>("/me/usuals");
    expect(res.status).toBe(200);
    expect(res.body.items.map((item) => item.itemId)).toEqual(["co-cappuccino", "co-pandeyuca", "co-flat-white"]);
    expect(res.body.items[0]).toMatchObject({ ordered: 3, looked: 0 });
    expect(res.body.items[0]!.lastOrderedAt).not.toBeNull();
    expect(res.body.items[1]).toMatchObject({ ordered: 1, looked: 1 });
    expect(res.body.items[2]).toMatchObject({ ordered: 0, looked: 2, lastOrderedAt: null });
    expect(res.body.items.some((item) => item.itemId === "co-carajillo")).toBe(false);
  });

  it("answers only with the member's own rows, and at most USUALS_MAX of them", async () => {
    const many = await guest(t);
    await placed(many, orderBody({ lines: Array.from({ length: USUALS_MAX + 3 }, (_, index) => line(`co-item-${index}`, 1)) }));
    const other = await guest(t);
    await placed(other, orderBody({ lines: [line("co-latte", 1)] }));

    const mine = await many.client.get<UsualsResponse>("/me/usuals");
    expect(mine.body.items).toHaveLength(USUALS_MAX);
    expect(mine.body.items.some((item) => item.itemId === "co-latte")).toBe(false);

    const theirs = await other.client.get<UsualsResponse>("/me/usuals");
    expect(theirs.body.items.map((item) => item.itemId)).toEqual(["co-latte"]);
  });
});
