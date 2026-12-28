import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { BookingResponse, BookingsBoardResponse, MemberBookingsResponse } from "@/src/contract/api";
import { BOOKING_HOLD_MINUTES, BOOKING_MAX_OPEN_PER_MEMBER, BOOKING_MAX_PEOPLE, BOOKING_RECENT_HOURS } from "@/src/data/rules";

import { createTestApp, type TestApp, type TestClient } from "./helpers/app";
import { makeMember, makeStaff, memberClient, setFlag, staffClient } from "./helpers/factories";

let t: TestApp;

const HOUR = 3_600_000;

beforeAll(async () => {
  t = await createTestApp();
  await setFlag(t, "bookings", true);
});

afterAll(() => t.close());

beforeEach(() => {
  t.clock.reset();
});

type Guest = { id: string; client: TestClient };

async function guest(name = "Laura Gómez Pérez"): Promise<Guest> {
  const member = await makeMember(t, { name });
  return { id: member.row.id, client: await memberClient(t, member.row.id) };
}

function hold(who: Guest, body: object = { storeId: "calle-93", kind: "table", people: 4 }) {
  return who.client.post<BookingResponse>("/me/bookings", body);
}

async function held(who: Guest, body?: object) {
  const res = await hold(who, body);
  if (res.status !== 201) throw new Error(`not held: ${res.status} ${JSON.stringify(res.error)}`);
  return res.body.booking;
}

function mine(who: Guest) {
  return who.client.get<MemberBookingsResponse>("/me/bookings");
}

function giveBack(who: Guest, id: string) {
  return who.client.delete<BookingResponse>(`/me/bookings/${id}`);
}

async function bar(role: "cashier" | "store_lead" | "admin" = "cashier", storeId = "calle-93") {
  const person = await makeStaff(t, { role, storeIds: role === "admin" ? [] : [storeId] });
  return staffClient(t, person.row.id, storeId);
}

async function auditRows(action: string, targetId: string) {
  return t.db.selectFrom("audit_log").selectAll().where("action", "=", action).where("target_id", "=", targetId).execute();
}

describe("POST /me/bookings, GET /me/bookings, DELETE /me/bookings/:id", () => {
  it("holds a table now, for the hold minutes by the server's clock, with the store's name, and audits it without a name", async () => {
    const who = await guest();
    const now = t.clock.now();
    const res = await hold(who);
    expect(res.status).toBe(201);
    const booking = res.body.booking;
    expect(booking).toMatchObject({ storeId: "calle-93", storeName: "Calle 93", kind: "table", people: 4, status: "booked", cancelledAt: null });
    expect(new Date(booking.holdUntil).getTime() - new Date(booking.createdAt).getTime()).toBe(BOOKING_HOLD_MINUTES * 60_000);
    expect(Math.abs(new Date(booking.createdAt).getTime() - now.getTime())).toBeLessThan(5_000);

    const listed = await mine(who);
    expect(listed.status).toBe(200);
    expect(listed.body.items.map((item) => item.id)).toEqual([booking.id]);
    expect(listed.body.serverTime).toBeDefined();

    const [line] = await auditRows("member.booking_created", booking.id);
    expect(line).toMatchObject({ actor_type: "member", actor_id: who.id, target_type: "booking", store_id: "calle-93" });
    expect(line!.details).toEqual({ storeId: "calle-93", kind: "table", people: 4, holdMinutes: BOOKING_HOLD_MINUTES });
    expect(JSON.stringify(line!.details)).not.toContain("Laura");
  });

  it("a second open booking is 409 already_open; once the hold passes, or it is given back, a new one is taken", async () => {
    const who = await guest();
    const first = await held(who);
    for (let i = 1; i < BOOKING_MAX_OPEN_PER_MEMBER; i += 1) await held(who);
    const again = await hold(who, { storeId: "zona-g", kind: "table", people: 2 });
    expect(again.status).toBe(409);
    expect(again.error).toMatchObject({ code: "conflict", details: { booking: "already_open" } });

    expect((await giveBack(who, first.id)).status).toBe(200);
    const second = await held(who, { storeId: "zona-g", kind: "table", people: 2 });
    expect(second.storeId).toBe("zona-g");

    t.clock.advance(BOOKING_HOLD_MINUTES * 60_000 + 1_000);
    const third = await hold(who);
    expect(third.status).toBe(201);
    expect(third.body.booking.id).not.toBe(second.id);
  });

  it("refuses an unknown or inactive store, people out of range, and a kind that is not yet offered", async () => {
    const who = await guest();
    const unknown = await hold(who, { storeId: "no-such-house", kind: "table", people: 2 });
    expect(unknown.status).toBe(400);
    expect(unknown.error).toMatchObject({ code: "validation_failed", fields: { storeId: "unknown" } });

    await t.db.updateTable("stores").set({ active: false }).where("id", "=", "calle-79").execute();
    try {
      const inactive = await hold(who, { storeId: "calle-79", kind: "table", people: 2 });
      expect(inactive.status).toBe(400);
      expect(inactive.error).toMatchObject({ code: "validation_failed", fields: { storeId: "unknown" } });
    } finally {
      await t.db.updateTable("stores").set({ active: true }).where("id", "=", "calle-79").execute();
    }

    for (const people of [0, BOOKING_MAX_PEOPLE + 1, 2.5, -1]) {
      const res = await hold(who, { storeId: "calle-93", kind: "table", people });
      expect(res.status, `people ${people}`).toBe(400);
      expect(res.error, `people ${people}`).toMatchObject({ code: "validation_failed", fields: { people: expect.any(String) } });
    }
    expect((await hold(who, { storeId: "calle-93", kind: "coworking", people: 2 })).status).toBe(400);
    expect((await hold(who, { storeId: "calle-93", kind: "table", people: 2, extra: 1 })).status).toBe(400);
    expect((await hold(who, { storeId: "calle-93", kind: "table", people: BOOKING_MAX_PEOPLE })).status).toBe(201);
  });

  it("gives the table back once; cancelling again is harmless, and a booking of someone else or of nobody is 404", async () => {
    const who = await guest();
    const booking = await held(who);
    t.clock.advance(60_000);
    const first = await giveBack(who, booking.id);
    expect(first.status).toBe(200);
    expect(first.body.booking).toMatchObject({ id: booking.id, status: "cancelled", storeName: "Calle 93" });
    expect(first.body.booking.cancelledAt).not.toBeNull();
    const cancelledAt = first.body.booking.cancelledAt;

    t.clock.advance(60_000);
    const second = await giveBack(who, booking.id);
    expect(second.status).toBe(200);
    expect(second.body.booking).toMatchObject({ id: booking.id, status: "cancelled", cancelledAt });
    expect(await auditRows("member.booking_cancelled", booking.id)).toHaveLength(1);

    const other = await guest("Andrés Ruiz");
    expect((await giveBack(other, booking.id)).status).toBe(404);
    expect((await giveBack(who, "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e")).status).toBe(404);
    expect((await giveBack(who, "not-an-id")).status).toBe(400);
  });

  it("a booking whose hold passed is over: giving it back changes nothing", async () => {
    const who = await guest();
    const booking = await held(who);
    t.clock.advance(BOOKING_HOLD_MINUTES * 60_000 + 1_000);
    const res = await giveBack(who, booking.id);
    expect(res.status).toBe(200);
    expect(res.body.booking).toMatchObject({ id: booking.id, status: "booked", cancelledAt: null });
    expect(await auditRows("member.booking_cancelled", booking.id)).toHaveLength(0);
  });

  it("mine is the open booking and those of the last hours, newest first; older ones fall off", async () => {
    const who = await guest();
    const old = await held(who);
    await giveBack(who, old.id);
    t.clock.advance(BOOKING_RECENT_HOURS * HOUR + HOUR);
    const recent = await held(who);
    await giveBack(who, recent.id);
    t.clock.advance(HOUR);
    const open = await held(who);
    const listed = await mine(who);
    expect(listed.body.items.map((item) => [item.id, item.status])).toEqual([
      [open.id, "booked"],
      [recent.id, "cancelled"],
    ]);
    // the open one stays listed as long as its hold lasts, whatever the hours say
    t.clock.advance(BOOKING_RECENT_HOURS * HOUR + HOUR);
    expect((await mine(who)).body.items).toEqual([]);
  });

  it("asks for a session, and answers 403 feature_off while the flag is off", async () => {
    expect((await t.client().post("/me/bookings", { storeId: "calle-93", kind: "table", people: 2 })).status).toBe(401);
    expect((await t.client().get("/me/bookings")).status).toBe(401);
    expect((await t.client().delete("/me/bookings/7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e")).status).toBe(401);
    const who = await guest();
    await setFlag(t, "bookings", false);
    try {
      for (const res of [await hold(who), await mine(who), await giveBack(who, "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e")]) {
        expect(res.status).toBe(403);
        expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "bookings" } });
      }
    } finally {
      await setFlag(t, "bookings", true);
    }
  });
});

describe("GET /bookings/board", () => {
  it("shows the store's bookings of the day, newest first, with first names only, to the counter's people at that store", async () => {
    const laura = await guest("Laura Gómez Pérez");
    const andres = await guest("Andrés Felipe Ruiz");
    const elsewhere = await guest("Camila Torres");
    const first = await held(laura);
    t.clock.advance(60_000);
    const second = await held(andres, { storeId: "calle-93", kind: "table", people: 2 });
    await held(elsewhere, { storeId: "zona-g", kind: "table", people: 6 });
    await giveBack(andres, second.id);

    for (const role of ["cashier", "store_lead", "admin"] as const) {
      const res = await (await bar(role)).get<BookingsBoardResponse>("/bookings/board");
      expect(res.status, role).toBe(200);
      const ours = res.body.items.filter((item) => [first.id, second.id].includes(item.id));
      expect(ours.map((item) => [item.id, item.memberFirstName, item.status, item.people])).toEqual([
        [second.id, "Andrés", "cancelled", 2],
        [first.id, "Laura", "booked", 4],
      ]);
      expect(res.body.items.every((item) => item.storeId === "calle-93")).toBe(true);
      expect(JSON.stringify(res.body)).not.toContain("Gómez");
      expect(JSON.stringify(res.body)).not.toContain("Camila");
      expect(res.body.serverTime).toBeDefined();
    }
  });

  it("is the session's store: a person working at Zona G sees Zona G, and a session without a store or at a store they do not work at is refused", async () => {
    const who = await guest("Camila Torres");
    const booking = await held(who, { storeId: "zona-g", kind: "table", people: 6 });
    const atZonaG = await bar("cashier", "zona-g");
    const res = await atZonaG.get<BookingsBoardResponse>("/bookings/board");
    expect(res.status).toBe(200);
    expect(res.body.items.some((item) => item.id === booking.id)).toBe(true);

    const lead = await makeStaff(t, { role: "store_lead", storeIds: ["calle-93"] });
    expect((await (await staffClient(t, lead.row.id, null)).get("/bookings/board")).status).toBe(409);
    const away = await staffClient(t, lead.row.id, "zona-g");
    const refused = await away.get("/bookings/board");
    expect(refused.status).toBe(403);
    expect(refused.error?.code).toBe("store_scope");

    // a stranger and a member are both at the door: the board is staff only
    expect((await t.client().get("/bookings/board")).status).toBe(401);
    expect((await who.client.get("/bookings/board")).status).toBe(401);
  });
});
