import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { MemberOrdersResponse, OrdersBoardResponse, StaffSessionResponse } from "@/src/contract/api";

import { createTestApp, type TestApp } from "../helpers/app";
import { makeMember, makeStaff, memberClient, TEST_PASSWORD } from "../helpers/factories";
import { openForOrders, orderBody } from "./helpers";

/**
 * The comandas of one morning at Calle 93, over HTTP only, each person from their own browser:
 * a member orders two lines for table 4 from the menu, the cashier signs in to the board and sees
 * it, prints it, hands it over, gives it back, and calls it off; the member sees every step.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await openForOrders(t);
});

afterAll(() => t.close());

describe("a member orders, the bar sees it and hands it over", () => {
  it("goes Recibido → Entregado → Recibido → Anulado, and the member sees each one", async () => {
    const member = await makeMember(t, { name: "Prueba Comandas" });
    const phone = await memberClient(t, member.row.id);
    const cerezas = member.row.cerezas;

    // the cashier signs in at the bar, as the page does
    await makeStaff(t, { role: "cashier", username: "cajero.comandas", storeIds: ["calle-93"] });
    const laptop = t.client();
    const signIn = await laptop.post<StaffSessionResponse>("/staff/auth/login", { username: "cajero.comandas", password: TEST_PASSWORD });
    expect(signIn.status, JSON.stringify(signIn.error)).toBe(200);
    expect(signIn.body.staff.storeId).toBe("calle-93");
    const empty = await laptop.get<OrdersBoardResponse>("/orders/board");
    expect(empty.body.items).toHaveLength(0);

    // the member sends two lines for table 4
    const sent = await phone.post<{ order: { id: string; code: string; status: string } }>("/me/orders", orderBody(), { idempotencyKey: true });
    expect(sent.status, JSON.stringify(sent.error)).toBe(201);
    const { id, code } = sent.body.order;
    expect(code).toBe("A-1");

    // the board sees it, with the first name and the table
    const board = await laptop.get<OrdersBoardResponse>("/orders/board");
    expect(board.body.items).toHaveLength(1);
    expect(board.body.items[0]).toMatchObject({ id, code: "A-1", memberFirstName: "Prueba", mode: "table", table: 4, status: "received" });
    expect(board.body.items[0]!.lines.map((line) => [line.quantity, line.name, line.size, line.note])).toEqual([
      [1, "Latte", "12 oz", "con leche de avena"],
      [2, "Croissant", null, null],
    ]);

    // the ticket comes out on this laptop
    const claim = await laptop.post<{ claimed: boolean }>(`/orders/${id}/print`, { kind: "auto" });
    expect(claim.body.claimed).toBe(true);

    const status = async () => (await phone.get<MemberOrdersResponse>("/me/orders")).body.items.find((order) => order.id === id)?.status;
    expect(await status()).toBe("received");

    expect((await laptop.post(`/orders/${id}/deliver`)).status).toBe(200);
    expect(await status()).toBe("delivered");

    expect((await laptop.post(`/orders/${id}/return`)).status).toBe(200);
    expect(await status()).toBe("received");

    expect((await laptop.post(`/orders/${id}/cancel`, { reason: "member_left" })).status).toBe(200);
    expect(await status()).toBe("cancelled");

    // nothing of this moved a cereza
    const after = await t.db.selectFrom("members").select("cerezas").where("id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(after.cerezas).toBe(cerezas);
    const events = await t.db.selectFrom("order_events").select("kind").where("order_id", "=", id).orderBy("id").execute();
    expect(events.map((event) => event.kind)).toEqual(["created", "printed", "delivered", "returned", "cancelled"]);
  });
});
