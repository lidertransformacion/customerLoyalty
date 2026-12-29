import type { BoardOrderView, CreateOrderRequest, EnforcedStaffRole, MemberOrderView, OrdersBoardResponse } from "@/src/contract/api";

import type { TestApp, TestClient, TestResponse } from "../helpers/app";
import { makeMember, makePilotStore, makeStaff, memberClient, setFlag, staffClient, type MemberOptions } from "../helpers/factories";

/** Helpers only the orders tests use. */

/** Calle 93 and Zona G in the pilot, Calle 85 active but not, and ordering switched on. */
export async function openForOrders(t: TestApp): Promise<void> {
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  await setFlag(t, "table_order", true);
}

/** Two lines for table 4 at Calle 93: a latte with a note and two croissants. */
export function orderBody(over: Partial<CreateOrderRequest> = {}): CreateOrderRequest {
  return {
    storeId: "calle-93",
    mode: "table",
    table: 4,
    lines: [
      { itemId: "co-latte-12-oz", name: "Latte", size: "12 oz", quantity: 1, unitPriceCop: 12_900, note: "con leche de avena" },
      { itemId: "co-croissant", name: "Croissant", quantity: 2, unitPriceCop: 9_500 },
    ],
    ...over,
  };
}

export type Guest = { id: string; client: TestClient };

/** A member signed in on their own phone. */
export async function guest(t: TestApp, options: MemberOptions = {}): Promise<Guest> {
  const member = await makeMember(t, { name: "Laura Gómez Pérez", ...options });
  return { id: member.row.id, client: await memberClient(t, member.row.id) };
}

export function sendOrder(who: Guest, body: CreateOrderRequest = orderBody(), key: string | true = true): Promise<TestResponse<{ order: MemberOrderView }>> {
  return who.client.post<{ order: MemberOrderView }>("/me/orders", body, { idempotencyKey: key });
}

export async function placed(who: Guest, body: CreateOrderRequest = orderBody()): Promise<MemberOrderView> {
  const res = await sendOrder(who, body);
  if (res.status !== 201) throw new Error(`order not placed: ${res.status} ${JSON.stringify(res.error)}`);
  return res.body.order;
}

export type Bar = { id: string; client: TestClient };

/** A person at the bar of a store, signed in and working there. */
export async function bar(t: TestApp, role: EnforcedStaffRole = "cashier", storeId = "calle-93"): Promise<Bar> {
  const person = await makeStaff(t, { role, storeIds: role === "admin" ? [] : [storeId] });
  return { id: person.row.id, client: await staffClient(t, person.row.id, storeId) };
}

export async function boardOf(who: Bar, range?: "today" | "week"): Promise<OrdersBoardResponse> {
  const res = await who.client.get<OrdersBoardResponse>("/orders/board", range ? { query: { range } } : {});
  if (res.status !== 200) throw new Error(`board: ${res.status} ${JSON.stringify(res.error)}`);
  return res.body;
}

export function act(who: Bar, id: string, action: "accept" | "deliver" | "return" | "cancel" | "print", body?: unknown): Promise<TestResponse<{ order: BoardOrderView; claimed?: boolean }>> {
  return who.client.post<{ order: BoardOrderView; claimed?: boolean }>(`/orders/${id}/${action}`, body);
}

export async function eventsOf(t: TestApp, orderId: string): Promise<string[]> {
  const rows = await t.db.selectFrom("order_events").select("kind").where("order_id", "=", orderId).orderBy("id").execute();
  return rows.map((row) => row.kind);
}
