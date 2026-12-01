import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { StorePrinterResponse } from "@/src/contract/api";

import { createTestApp, type TestApp } from "../helpers/app";
import { makeStaff, staffClient } from "../helpers/factories";
import { act, bar, boardOf, eventsOf, guest, openForOrders, orderBody, placed } from "./helpers";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await openForOrders(t);
});

afterAll(() => t.close());

beforeEach(() => t.clock.reset());

async function auditActions(orderId: string): Promise<string[]> {
  const rows = await t.db.selectFrom("audit_log").select("action").where("target_type", "=", "order").where("target_id", "=", orderId).orderBy("id").execute();
  return rows.map((row) => row.action);
}

describe("GET /orders/board", () => {
  it("shows the store's open orders, oldest first, with the member's first name only, and the store's printer", async () => {
    const cashier = await bar(t);
    const first = await placed(await guest(t, { name: "Valentina Ríos Mejía" }));
    const second = await placed(await guest(t, { name: "Camilo Andrés Peña" }), orderBody({ mode: "pickup", table: null }));
    const elsewhere = await placed(await guest(t), orderBody({ storeId: "zona-g" }));

    const board = await boardOf(cashier);
    expect(board.storeId).toBe("calle-93");
    expect(board.businessDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const ids = board.items.map((order) => order.id);
    expect(ids).toContain(first.id);
    expect(ids).toContain(second.id);
    expect(ids).not.toContain(elsewhere.id);
    expect(ids.indexOf(first.id)).toBeLessThan(ids.indexOf(second.id));

    const row = board.items.find((order) => order.id === first.id)!;
    expect(row).toMatchObject({ code: first.code, memberFirstName: "Valentina", mode: "table", table: 4, status: "received", totalCop: 31_900, printedAt: null, printCount: 0, cancelReason: null });
    expect(row.lines).toHaveLength(2);
    expect(JSON.stringify(row)).not.toMatch(/Ríos|cedula|memberId/);
    expect(board.printer).toEqual({ ip: null, paper: "80", updatedAt: null, updatedBy: null });
  });

  it("keeps what closed today on `today`, and what closed this week on `week`", async () => {
    const cashier = await bar(t);
    const old = await placed(await guest(t));
    await act(cashier, old.id, "deliver");
    t.clock.advance(3 * 86_400_000);
    const later = await bar(t);
    const today = await boardOf(later);
    expect(today.items.map((order) => order.id)).not.toContain(old.id);
    const week = await boardOf(later, "week");
    expect(week.items.map((order) => order.id)).toContain(old.id);
  });

  it("a member's name gone with a deleted account leaves the order nameless", async () => {
    const ana = await guest(t);
    const order = await placed(ana);
    await t.db.updateTable("members").set({ status: "deleted", deleted_at: new Date(), name: null }).where("id", "=", ana.id).execute();
    const board = await boardOf(await bar(t));
    expect(board.items.find((row) => row.id === order.id)?.memberFirstName).toBe("");
  });
});

describe("deliver, give back, cancel", () => {
  it("delivers, and delivering again is harmless (one event, one audit line)", async () => {
    const cashier = await bar(t);
    const order = await placed(await guest(t));
    const first = await act(cashier, order.id, "deliver");
    expect(first.status).toBe(200);
    expect(first.body.order).toMatchObject({ status: "delivered" });
    expect(first.body.order.deliveredAt).not.toBeNull();
    const again = await act(cashier, order.id, "deliver");
    expect(again.status).toBe(200);
    expect(again.body.order.deliveredAt).toBe(first.body.order.deliveredAt);
    expect(await eventsOf(t, order.id)).toEqual(["created", "delivered"]);
    expect(await auditActions(order.id)).toEqual(["order.created", "order.delivered"]);
  });

  it("two devices delivering at the same instant: both see it delivered, it is delivered once", async () => {
    const one = await bar(t);
    const two = await bar(t, "store_lead");
    const order = await placed(await guest(t));
    const results = await Promise.all([act(one, order.id, "deliver"), act(two, order.id, "deliver"), act(one, order.id, "deliver"), act(two, order.id, "deliver")]);
    expect(results.map((res) => res.status)).toEqual([200, 200, 200, 200]);
    expect(new Set(results.map((res) => res.body.order.deliveredAt)).size).toBe(1);
    expect((await eventsOf(t, order.id)).filter((kind) => kind === "delivered")).toHaveLength(1);
  });

  it("gives a delivered order back to the new ones; giving back a new one is harmless", async () => {
    const cashier = await bar(t);
    const order = await placed(await guest(t));
    await act(cashier, order.id, "deliver");
    const back = await act(cashier, order.id, "return");
    expect(back.status).toBe(200);
    expect(back.body.order).toMatchObject({ status: "received", deliveredAt: null });
    expect((await act(cashier, order.id, "return")).status).toBe(200);
    expect(await eventsOf(t, order.id)).toEqual(["created", "delivered", "returned"]);
  });

  it("cancels an open order with a reason; twice is harmless; `other` needs a note, kept out of the audit log", async () => {
    const cashier = await bar(t);
    const order = await placed(await guest(t));
    const noNote = await act(cashier, order.id, "cancel", { reason: "other" });
    expect(noNote.status).toBe(422);
    expect(noNote.error).toMatchObject({ code: "reason_required", fields: { note: "required" } });
    const badReason = await act(cashier, order.id, "cancel", { reason: "bored" });
    expect(badReason.status).toBe(400);

    const res = await act(cashier, order.id, "cancel", { reason: "other", note: "Se fue sin esperar, mesa 4" });
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: "cancelled", cancelReason: "other" });
    expect(res.body.order.cancelledAt).not.toBeNull();
    expect((await act(cashier, order.id, "cancel", { reason: "duplicate" })).body.order.cancelReason).toBe("other");
    const row = await t.db.selectFrom("orders").select(["cancel_note"]).where("id", "=", order.id).executeTakeFirstOrThrow();
    expect(row.cancel_note).toBe("Se fue sin esperar, mesa 4");
    const audit = await t.db.selectFrom("audit_log").select("details").where("action", "=", "order.cancelled").where("target_id", "=", order.id).executeTakeFirstOrThrow();
    expect(audit.details).toMatchObject({ reason: "other", withNote: true });
    expect(JSON.stringify(audit.details)).not.toContain("Se fue");
  });

  it("409 conflict with the status: deliver or give back a cancelled order, cancel a delivered one", async () => {
    const cashier = await bar(t);
    const cancelled = await placed(await guest(t));
    await act(cashier, cancelled.id, "cancel", { reason: "mistake" });
    for (const action of ["deliver", "return"] as const) {
      const res = await act(cashier, cancelled.id, action);
      expect(res.status).toBe(409);
      expect(res.error).toMatchObject({ code: "conflict", details: { orderStatus: "cancelled" } });
    }
    const delivered = await placed(await guest(t));
    await act(cashier, delivered.id, "deliver");
    const res = await act(cashier, delivered.id, "cancel", { reason: "mistake" });
    expect(res.status).toBe(409);
    expect(res.error?.details?.orderStatus).toBe("delivered");
  });

  it("an order of another store is 404, whatever the role, and an id that is not one is 400", async () => {
    const order = await placed(await guest(t), orderBody({ storeId: "zona-g" }));
    for (const role of ["cashier", "store_lead", "admin"] as const) {
      const someone = await bar(t, role, "calle-93");
      for (const action of ["deliver", "return", "print"] as const) {
        const res = await act(someone, order.id, action, action === "print" ? { kind: "manual" } : undefined);
        expect(res.status, `${role} ${action}`).toBe(404);
      }
      expect((await act(someone, order.id, "cancel", { reason: "mistake" })).status).toBe(404);
    }
    expect((await act(await bar(t), "not-an-id", "deliver")).status).toBe(400);
    const row = await t.db.selectFrom("orders").select("status").where("id", "=", order.id).executeTakeFirstOrThrow();
    expect(row.status).toBe("received");
  });

  it("a lead of both stores acts on the store the session chose", async () => {
    const lead = await makeStaff(t, { role: "store_lead", storeIds: ["calle-93", "zona-g"] });
    const order = await placed(await guest(t), orderBody({ storeId: "zona-g" }));
    const at93 = { id: lead.row.id, client: await staffClient(t, lead.row.id, "calle-93") };
    expect((await act(at93, order.id, "deliver")).status).toBe(404);
    const atG = { id: lead.row.id, client: await staffClient(t, lead.row.id, "zona-g") };
    expect((await act(atG, order.id, "deliver")).status).toBe(200);
  });
});

describe("printing", () => {
  it("auto: only the first device to ask prints a new ticket; `failed` lets it be tried again", async () => {
    const one = await bar(t);
    const two = await bar(t);
    const order = await placed(await guest(t));
    const claims = await Promise.all([act(one, order.id, "print", { kind: "auto" }), act(two, order.id, "print", { kind: "auto" }), act(one, order.id, "print", { kind: "auto" })]);
    expect(claims.map((res) => res.status)).toEqual([200, 200, 200]);
    expect(claims.filter((res) => res.body.claimed === true)).toHaveLength(1);
    const winner = claims.find((res) => res.body.claimed)!;
    expect(winner.body.order.printedAt).not.toBeNull();
    expect(winner.body.order.printCount).toBe(1);

    const failed = await act(one, order.id, "print", { kind: "failed" });
    expect(failed.body).toMatchObject({ claimed: false, order: { printedAt: null } });
    expect((await act(two, order.id, "print", { kind: "auto" })).body.claimed).toBe(true);
    expect(await eventsOf(t, order.id)).toEqual(["created", "printed", "print_failed", "printed"]);
  });

  it("auto never prints a delivered or cancelled order; manual reprints count, but not on a cancelled one", async () => {
    const cashier = await bar(t);
    const order = await placed(await guest(t));
    expect((await act(cashier, order.id, "print", { kind: "manual" })).body).toMatchObject({ claimed: true, order: { printCount: 1 } });
    expect((await act(cashier, order.id, "print", { kind: "manual" })).body).toMatchObject({ claimed: true, order: { printCount: 2 } });
    await act(cashier, order.id, "deliver");
    expect((await act(cashier, order.id, "print", { kind: "auto" })).body.claimed).toBe(false);
    expect(await eventsOf(t, order.id)).toEqual(["created", "printed", "reprinted", "delivered"]);

    const gone = await placed(await guest(t));
    await act(cashier, gone.id, "cancel", { reason: "unavailable" });
    expect((await act(cashier, gone.id, "print", { kind: "auto" })).body.claimed).toBe(false);
    expect((await act(cashier, gone.id, "print", { kind: "manual" })).status).toBe(409);
    expect((await act(cashier, gone.id, "print", { kind: "nope" })).status).toBe(400);
  });
});

describe("PUT /orders/printer", () => {
  it("a lead sets the store's printer; every device of the store reads it on the board; cleaning a pasted URL", async () => {
    const lead = await bar(t, "store_lead");
    const res = await lead.client.put<StorePrinterResponse>("/orders/printer", { ip: " https://192.168.1.50/cgi-bin/epos ", paper: "58" });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(res.body.printer).toMatchObject({ ip: "192.168.1.50", paper: "58" });
    expect(res.body.printer.updatedBy?.id).toBe(lead.id);

    const cashier = await bar(t);
    expect((await boardOf(cashier)).printer).toMatchObject({ ip: "192.168.1.50", paper: "58" });
    expect((await boardOf(await bar(t, "cashier", "zona-g"))).printer.ip).toBeNull();

    const audit = await t.db.selectFrom("audit_log").select(["details", "target_id"]).where("action", "=", "store.printer_set").orderBy("id", "desc").executeTakeFirstOrThrow();
    expect(audit).toMatchObject({ target_id: "calle-93", details: { addressSet: true, paper: "58" } });

    const cleared = await lead.client.put<StorePrinterResponse>("/orders/printer", { ip: null, paper: "80" });
    expect(cleared.body.printer).toMatchObject({ ip: null, paper: "80" });
  });

  it("400 for an address that is not one; a cashier may not set it", async () => {
    const admin = await bar(t, "admin");
    for (const ip of ["192.168.1.50; rm -rf", "printer local", "-bad", ":9100"]) {
      const res = await admin.client.put("/orders/printer", { ip, paper: "80" });
      expect(res.status, ip).toBe(400);
      expect(res.error?.fields).toMatchObject({ ip: "invalid" });
    }
    expect((await admin.client.put("/orders/printer", { ip: "192.168.1.60", paper: "70" })).status).toBe(400);
    const cashier = await bar(t);
    const refused = await cashier.client.put("/orders/printer", { ip: "192.168.1.70", paper: "80" });
    expect(refused.status).toBe(403);
    expect(refused.error?.code).toBe("forbidden");
  });
});
