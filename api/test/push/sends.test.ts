import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { DEVICE_NOT_REGISTERED } from "../../src/push";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeMember, memberClient, randomReceipt, setFlag } from "../helpers/factories";
import { register as registerPurchase, standAtNoon, till } from "../counter/helpers";
import { act, bar, guest, openForOrders, orderBody, placed } from "../orders/helpers";
import { deviceRow, expoToken, fakePush, type FakePush } from "./helpers";

/**
 * What is pushed, and when (schema 15): an order handed over at the bar, cerezas credited at the
 * counter. Always after the commit, never with personal data, never failing the request.
 */

let t: TestApp;
let push: FakePush;

beforeAll(async () => {
  push = fakePush();
  t = await createTestApp({ push });
  await openForOrders(t);
  standAtNoon(t);
});

afterAll(() => t.close());

beforeEach(async () => {
  await t.ctx.push.idle();
  push.reset();
  await setFlag(t, "push_notifications", true);
});

async function phoneOf(memberId: string, token = expoToken()): Promise<string> {
  const client = await memberClient(t, memberId);
  const res = await client.put("/me/push-devices", { token, platform: "android" });
  if (res.status !== 200) throw new Error(`register: ${res.status}`);
  return token;
}

describe("an order handed over at the bar", () => {
  it("pushes «listo» to every live phone of the member, after the commit, with the order's path and nothing personal", async () => {
    const laura = await guest(t, { name: "Laura Gómez Pérez" });
    const one = await phoneOf(laura.id);
    const two = await phoneOf(laura.id);
    const order = await placed(laura, orderBody());
    const cashier = await bar(t);

    const seen: string[] = [];
    push.onSend = async () => {
      // another connection: it sees the order delivered only if the transaction has committed
      const row = await t.db.selectFrom("orders").select("status").where("id", "=", order.id).executeTakeFirstOrThrow();
      seen.push(row.status);
    };
    expect((await act(cashier, order.id, "deliver")).status).toBe(200);
    await t.ctx.push.idle();

    expect(seen).toEqual(["delivered"]);
    expect(push.sent.map((message) => message.to).sort()).toEqual([one, two].sort());
    expect(push.sent[0]).toMatchObject({ title: "Tu pedido está listo", data: { path: `/table?pedido=${order.id}` } });
    expect(push.sent[0]!.body).toContain(order.code);
    expect(push.sent[0]!.body).toContain("Calle 93");
    const text = JSON.stringify(push.sent);
    expect(text).not.toMatch(/Laura|Gómez|avena/);
  });

  it("delivering twice pushes once; a to-go order pushes too", async () => {
    const ana = await guest(t);
    await phoneOf(ana.id);
    const order = await placed(ana, orderBody({ mode: "togo", table: undefined, pickupInMinutes: 30 }));
    const cashier = await bar(t);
    await act(cashier, order.id, "deliver");
    await act(cashier, order.id, "deliver");
    await t.ctx.push.idle();
    expect(push.sent).toHaveLength(1);
  });

  it("a revoked phone and another member's phone get nothing", async () => {
    const ana = await guest(t);
    const other = await guest(t);
    const token = await phoneOf(ana.id);
    await phoneOf(other.id);
    await ana.client.post("/me/push-devices/unregister", { token });
    const order = await placed(ana);
    await act(await bar(t), order.id, "deliver");
    await t.ctx.push.idle();
    expect(push.sent).toHaveLength(0);
  });

  it("with the flag off nothing is sent", async () => {
    const ana = await guest(t);
    await phoneOf(ana.id);
    const order = await placed(ana);
    await setFlag(t, "push_notifications", false);
    expect((await act(await bar(t), order.id, "deliver")).status).toBe(200);
    await t.ctx.push.idle();
    expect(push.batches).toHaveLength(0);
  });
});

describe("cerezas credited at the counter", () => {
  it("pushes «Sumaste N cerezas en <sede>» with the path of the history, once per purchase", async () => {
    const member = await makeMember(t, { name: "Laura Gómez Pérez" });
    const token = await phoneOf(member.row.id);
    const cashier = await till(t);
    const key = crypto.randomUUID();
    const receiptRef = randomReceipt();

    const first = await registerPurchase(t, cashier, member.row.id, { amountCop: 50_000, receiptRef }, { idempotencyKey: key });
    expect(first.status).toBe(201);
    await t.ctx.push.idle();
    expect(push.sent).toEqual([{ to: token, title: "Brújula", body: `Sumaste ${first.body.earned.total} cerezas en Calle 93`, data: { path: "/home/historial" } }]);
    expect(JSON.stringify(push.sent)).not.toContain(member.cedula);

    // the same form sent again: the first answer, no second push
    const again = await registerPurchase(t, cashier, member.row.id, { amountCop: 50_000, receiptRef }, { idempotencyKey: key });
    expect(again.status).toBe(201);
    await t.ctx.push.idle();
    expect(push.sent).toHaveLength(1);
  });

  it("a refused purchase (rolled back) pushes nothing", async () => {
    const member = await makeMember(t);
    await phoneOf(member.row.id);
    const res = await registerPurchase(t, await till(t), member.row.id, { amountCop: 1 });
    expect(res.status).toBeGreaterThanOrEqual(400);
    await t.ctx.push.idle();
    expect(push.batches).toHaveLength(0);
  });
});

describe("the provider's answers", () => {
  it("DeviceNotRegistered revokes that token and keeps the others", async () => {
    const member = await makeMember(t);
    const dead = await phoneOf(member.row.id);
    const alive = await phoneOf(member.row.id);
    push.ticketFor = (to) => (to === dead ? { ok: false, error: DEVICE_NOT_REGISTERED } : { ok: true });
    expect((await registerPurchase(t, await till(t), member.row.id)).status).toBe(201);
    await t.ctx.push.idle();
    expect(await deviceRow(t, dead)).toMatchObject({ revoked_reason: "device_not_registered" });
    expect((await deviceRow(t, alive))?.revoked_at).toBeNull();
    expect((await deviceRow(t, dead))?.revoked_at).not.toBeNull();
  });

  it("a transport failure is tried once more; a second failure drops the push and the request still succeeds", async () => {
    const member = await makeMember(t);
    await phoneOf(member.row.id);
    push.failNext = 1;
    expect((await registerPurchase(t, await till(t), member.row.id)).status).toBe(201);
    await t.ctx.push.idle();
    expect(push.batches).toHaveLength(2);
    expect(push.sent).toHaveLength(1);

    push.reset();
    push.failNext = 5;
    expect((await registerPurchase(t, await till(t), member.row.id)).status).toBe(201);
    await t.ctx.push.idle();
    expect(push.batches).toHaveLength(2);
    expect(push.sent).toHaveLength(0);
    expect(t.logText()).toContain("push: some sends failed");
    expect(t.logText()).not.toMatch(/ExponentPushToken/);
  });

  it("sends at most 100 messages per request", async () => {
    const member = await makeMember(t);
    const tokens = Array.from({ length: 150 }, () => expoToken());
    await t.db
      .insertInto("push_devices")
      .values(tokens.map((token) => ({ member_id: member.row.id, token, platform: "ios" as const })))
      .execute();
    expect((await registerPurchase(t, await till(t), member.row.id)).status).toBe(201);
    await t.ctx.push.idle();
    expect(push.batches.map((batch) => batch.length)).toEqual([100, 50]);
  });
});

describe("without a provider", () => {
  it("devices register and nothing is sent", async () => {
    const quiet = await createTestApp({ database: t.database });
    try {
      expect(quiet.ctx.push.provider).toBeNull();
      const member = await makeMember(quiet);
      const client = await memberClient(quiet, member.row.id);
      expect((await client.put("/me/push-devices", { token: expoToken(), platform: "ios" })).status).toBe(200);
    } finally {
      await quiet.close();
    }
  });
});
