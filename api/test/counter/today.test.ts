import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { CounterTodayResponse } from "@/src/contract/api";
import { STAMP_BONUS } from "@/src/data/rules";

import { businessDate } from "../../src/lib/time";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeMember, makePilotStore } from "../helpers/factories";
import { again, DAY, refFor, register, standAtNoon, till, type Till } from "./helpers";

/** `GET /counter/today`: what this person registered at this store on this business date. */

let t: TestApp;
let ana: Till;
let beto: Till;
let lead: Till;
let admin: Till;
const ids = { anaPosted: "", anaReversed: "", beto: "" };

function list(who: Till, scope?: "mine" | "store") {
  return who.client.get<CounterTodayResponse>("/counter/today", scope ? { query: { scope } } : {});
}

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  await makePilotStore(t, "zona-g");
  standAtNoon(t);

  ana = await till(t, "cashier", { name: "Ana Cajera" });
  beto = await till(t, "cashier", { name: "Beto Cajero" });
  lead = await till(t, "store_lead");
  admin = await till(t, "admin");
  const laura = await makeMember(t, { name: "Laura Gómez" });
  const pedro = await makeMember(t, { name: "Pedro" });

  // Ana: one by QR that stands, one by cedula that she undoes. Beto: one by cedula, which is
  // Pedro's first time at the house again, because the stamp of the undone purchase was revoked.
  ids.anaPosted = (await register(t, ana, laura.row.id, { amountCop: 50_000 })).body.purchase.id;
  ids.anaReversed = (await register(t, ana, pedro.row.id, { amountCop: 9_000, memberRef: refFor(t, ana, pedro.row.id, "cedula") })).body.purchase.id;
  await ana.client.post(`/counter/purchases/${ids.anaReversed}/reverse`, { reason: "wrong_amount" });
  ids.beto = (await register(t, beto, pedro.row.id, { amountCop: 20_000, memberRef: refFor(t, beto, pedro.row.id, "cedula") })).body.purchase.id;

  // another store the same day: never in these lists
  const elsewhere = await till(t, "cashier", { storeId: "zona-g" });
  await register(t, elsewhere, laura.row.id, { amountCop: 30_000 });
});

afterAll(() => t.close());

describe("today", () => {
  it("a cashier sees their own entries, newest first, and the totals of what stands", async () => {
    const res = await list(ana);
    expect(res.status).toBe(200);
    expect(res.body.storeId).toBe("calle-93");
    expect(res.body.businessDate).toBe(businessDate(t.clock.now()));
    expect(res.body.entries.map((entry) => entry.id)).toEqual([ids.anaReversed, ids.anaPosted]);
    expect(res.body.totals).toEqual({ purchases: 1, reversed: 1, amountCop: 50_000, cerezas: 50 + STAMP_BONUS, byQr: 1, byCedula: 0, redemptions: 0, cerezasRedeemed: 0 });

    const [reversed, posted] = res.body.entries;
    expect(posted).toMatchObject({ status: "posted", reversible: true, staff: { id: ana.id, name: "Ana Cajera" }, memberFirstName: "Laura", memberLastInitial: "G." });
    expect(reversed).toMatchObject({ status: "reversed", reversible: false, memberFirstName: "Pedro", memberLastInitial: "", reversal: { reason: "wrong_amount", by: { id: ana.id } } });
    // enough to recognise the member, nothing to copy down
    expect(JSON.stringify(res.body)).not.toMatch(/memberId|cedulaHmac|"name":"Laura Gómez"/);
  });

  it("`mine` is the default, and it is the same list", async () => {
    expect((await list(ana, "mine")).body).toEqual((await list(ana)).body);
    expect((await list(beto)).body.entries.map((entry) => entry.id)).toEqual([ids.beto]);
  });

  it("a colleague's entry is in a cashier's list of nobody else, and is not theirs to reverse", async () => {
    const res = await list(lead, "store");
    const betos = res.body.entries.find((entry) => entry.id === ids.beto);
    expect(betos?.reversible).toBe(true); // the lead may
    expect((await list(ana)).body.entries.some((entry) => entry.id === ids.beto)).toBe(false);
  });

  it("the whole store is for the lead and the admin; a cashier asking for it is 403", async () => {
    const refused = await list(ana, "store");
    expect(refused.status).toBe(403);
    expect(refused.error?.code).toBe("forbidden");

    for (const who of [lead, admin]) {
      const res = await list(who, "store");
      expect(res.status).toBe(200);
      expect(res.body.entries.map((entry) => entry.id)).toEqual([ids.beto, ids.anaReversed, ids.anaPosted]);
      expect(res.body.totals).toEqual({ purchases: 2, reversed: 1, amountCop: 70_000, cerezas: 50 + STAMP_BONUS + 20 + STAMP_BONUS, byQr: 1, byCedula: 1, redemptions: 0, cerezasRedeemed: 0 });
    }
    // an admin has no limit to show; `reversible` says they may
    const asAdmin = (await list(admin, "store")).body.entries.find((entry) => entry.id === ids.anaPosted);
    expect(asAdmin).toMatchObject({ reversible: true, reversibleUntil: null });
  });

  it("a lead who registered nothing has an empty list of their own", async () => {
    const res = await list(lead);
    expect(res.status).toBe(200);
    expect(res.body.entries).toEqual([]);
    expect(res.body.totals).toEqual({ purchases: 0, reversed: 0, amountCop: 0, cerezas: 0, byQr: 0, byCedula: 0, redemptions: 0, cerezasRedeemed: 0 });
  });

  it("400 for a scope that does not exist, 401 without a session", async () => {
    const res = await ana.client.get("/counter/today", { query: { scope: "all" } });
    expect(res.status).toBe(400);
    expect(res.error).toMatchObject({ code: "validation_failed", fields: { "query.scope": "invalid" } });
    expect((await t.client().get("/counter/today")).status).toBe(401);
  });

  it("is about this store: the same admin at another store sees that store's day", async () => {
    const there = await till(t, "admin", { storeId: "zona-g" });
    const res = await list(there, "store");
    expect(res.body.storeId).toBe("zona-g");
    expect(res.body.entries).toHaveLength(1);
    expect(res.body.totals).toMatchObject({ purchases: 1, amountCop: 30_000 });
  });

  it("tomorrow the list starts empty", async () => {
    t.clock.advance(DAY);
    const res = await list(await again(t, lead), "store");
    expect(res.status).toBe(200);
    expect(res.body.businessDate).toBe(businessDate(t.clock.now()));
    expect(res.body.entries).toEqual([]);
    expect(res.body.totals.purchases).toBe(0);
  });
});
