import { randomBytes } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { PASS_TYPE_ID, ISSUER_ID, walletApp, type FakeApns, type FakeGoogle } from "./helpers";
import { register, standAtNoon, till } from "../counter/helpers";
import type { TestApp } from "../helpers/app";
import { makeMember, memberClient } from "../helpers/factories";
import { revokeCardCode } from "../../src/passes/store";
import { MAX_ATTEMPTS } from "../../src/passes/updater";

/**
 * Updates of the passes: a change of cerezas, stamps, card, name or status raises the card's
 * `change_seq` inside its own transaction (triggers of 0010); the worker then pushes Apple's
 * devices and PATCHes Google's object (fakes here), and catches `synced_seq` up.
 */

let t: TestApp;
let apns: FakeApns;
let google: FakeGoogle;

beforeAll(async () => {
  ({ t, apns, google } = await walletApp());
});

afterEach(() => {
  t.clock.reset();
  apns.pushed.length = 0;
  apns.answer = () => "sent";
  google.patches.length = 0;
  google.answer = () => "updated";
});

afterAll(() => t.close());

/** A member holding both passes, with one iPhone registered for the Apple one. */
async function holder(options: Parameters<typeof makeMember>[1] = {}) {
  const member = await makeMember(t, { cerezas: 0, ...options });
  const client = await memberClient(t, member.row.id);
  expect((await client.get("/me/passes/apple")).status).toBe(200);
  expect((await client.get("/me/passes/google")).status).toBe(200);
  const card = await t.db.selectFrom("wallet_passes").selectAll().where("member_id", "=", member.row.id).executeTakeFirstOrThrow();
  const pushToken = randomBytes(32).toString("hex");
  const deviceId = randomBytes(8).toString("hex");
  const res = await t.app.inject({
    method: "POST",
    url: `/api/v1/passes/apple/v1/devices/${deviceId}/registrations/${PASS_TYPE_ID}/${card.serial}`,
    headers: { authorization: `ApplePass ${t.ctx.passes.cardCodes?.appleAuthToken(card.serial)}`, "content-type": "application/json" },
    payload: JSON.stringify({ pushToken }),
  });
  expect(res.statusCode).toBe(201);
  // whatever the setup itself queued is sent and forgotten
  await t.ctx.passes.updater.tick();
  apns.pushed.length = 0;
  google.patches.length = 0;
  return { member, card, pushToken, deviceId };
}

async function queue(memberId: string) {
  const row = await t.db.selectFrom("wallet_passes").select(["change_seq", "synced_seq", "sync_attempts", "updated_at"]).where("member_id", "=", memberId).executeTakeFirstOrThrow();
  return { pending: BigInt(row.change_seq) > BigInt(row.synced_seq), attempts: row.sync_attempts, updatedAt: row.updated_at };
}

describe("a purchase reaches both wallets after it is committed", () => {
  it("the purchase queues the card; one tick pushes the device and patches Google with the new balance; the next sends nothing", async () => {
    standAtNoon(t);
    const { member, card, pushToken } = await holder();
    expect((await queue(member.row.id)).pending).toBe(false);
    const cashier = await till(t);
    const res = await register(t, cashier, member.row.id, { amountCop: 40_000 });
    expect(res.status, JSON.stringify(res.error)).toBe(201);
    expect((await queue(member.row.id)).pending).toBe(true);
    // nothing was sent inside the purchase
    expect(apns.pushed).toEqual([]);
    expect(google.patches).toEqual([]);

    const before = (await queue(member.row.id)).updatedAt;
    await t.ctx.passes.updater.tick();
    expect(apns.pushed).toEqual([pushToken]);
    const patch = google.patches.find((entry) => entry.objectId === `${ISSUER_ID}.${card.serial}`);
    const cerezas = (await t.db.selectFrom("members").select("cerezas").where("id", "=", member.row.id).executeTakeFirstOrThrow()).cerezas;
    expect(cerezas).toBeGreaterThan(0);
    expect(patch?.body).toMatchObject({ state: "ACTIVE", loyaltyPoints: { balance: { int: cerezas } }, classId: `${ISSUER_ID}.brujula_cafe` });
    const after = await queue(member.row.id);
    expect(after.pending).toBe(false);
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.getTime());

    apns.pushed.length = 0;
    google.patches.length = 0;
    await t.ctx.passes.updater.tick();
    expect(apns.pushed).toEqual([]);
    expect(google.patches).toEqual([]);
  });

  it("a member without a card is not queued by a purchase (no row, one UPDATE of nothing)", async () => {
    standAtNoon(t);
    const member = await makeMember(t, { cerezas: 0 });
    const cashier = await till(t);
    expect((await register(t, cashier, member.row.id)).status).toBe(201);
    expect(await t.db.selectFrom("wallet_passes").selectAll().where("member_id", "=", member.row.id).execute()).toEqual([]);
  });

  it("a change of card, of name, a new or revoked stamp, and a suspension each queue the card", async () => {
    const { member } = await holder();
    const flush = async () => {
      await t.ctx.passes.updater.tick();
      expect((await queue(member.row.id)).pending).toBe(false);
    };
    await t.db.updateTable("member_tiers").set({ tier: "oro" }).where("member_id", "=", member.row.id).execute();
    expect((await queue(member.row.id)).pending).toBe(true);
    await flush();
    expect(google.patches.at(-1)?.body).toMatchObject({ classId: `${ISSUER_ID}.brujula_oro` });

    await t.db.updateTable("members").set({ name: "Otro Nombre" }).where("id", "=", member.row.id).execute();
    expect((await queue(member.row.id)).pending).toBe(true);
    await flush();

    const stamp = await t.db
      .insertInto("stamps")
      .values({ member_id: member.row.id, family: "learn", stamp_key: "learn:test-updates", earned_at: new Date(), fresh_until: new Date(Date.now() + 86_400_000), rule_version: 1 })
      .returning("id")
      .executeTakeFirstOrThrow();
    expect((await queue(member.row.id)).pending).toBe(true);
    await flush();
    expect(google.patches.at(-1)?.body).toMatchObject({ secondaryLoyaltyPoints: { balance: { string: "1 de 10" } }, heroImage: { sourceUri: { uri: expect.stringMatching(/\/passes\/hero\/[0-9a-f]{12}\/oro-1\.png$/) } } });
    await t.db.updateTable("stamps").set({ revoked_at: new Date(), revoked_reason: "test" }).where("id", "=", stamp.id).execute();
    expect((await queue(member.row.id)).pending).toBe(true);
    await flush();

    await t.db.updateTable("members").set({ status: "suspended" }).where("id", "=", member.row.id).execute();
    expect((await queue(member.row.id)).pending).toBe(true);
    await flush();
    expect(google.patches.at(-1)?.body).toMatchObject({ state: "INACTIVE" });
    expect(google.patches.at(-1)?.body).not.toHaveProperty("barcode");
  });

  it("revoking the card code queues the card, and Google receives the new code", async () => {
    const { member, card } = await holder();
    await revokeCardCode(t.db, member.row.id);
    expect((await queue(member.row.id)).pending).toBe(true);
    await t.ctx.passes.updater.tick();
    const barcode = google.patches.at(-1)?.body.barcode as { value: string };
    expect(t.ctx.passes.cardCodes?.read(barcode.value)).toEqual({ serial: card.serial, version: 2 });
  });
});

describe("when a send does not go through", () => {
  it("a dead push token unregisters that device; the card is still synced", async () => {
    const { member, pushToken, deviceId } = await holder();
    apns.answer = (token) => (token === pushToken ? "gone" : "sent");
    await t.db.updateTable("members").set({ name: "Nombre Nuevo" }).where("id", "=", member.row.id).execute();
    await t.ctx.passes.updater.tick();
    expect(apns.pushed).toContain(pushToken);
    expect(await t.db.selectFrom("apple_pass_registrations").selectAll().where("device_id", "=", deviceId).execute()).toEqual([]);
    expect(await t.db.selectFrom("apple_pass_devices").selectAll().where("device_id", "=", deviceId).execute()).toEqual([]);
    expect((await queue(member.row.id)).pending).toBe(false);
  });

  it(`a failure is tried again on the next ticks, ${MAX_ATTEMPTS} times, then given up until the next change`, async () => {
    const { member, card } = await holder();
    const objectId = `${ISSUER_ID}.${card.serial}`;
    google.answer = (id) => (id === objectId ? "failed" : "updated");
    await t.db.updateTable("members").set({ name: "Reintento" }).where("id", "=", member.row.id).execute();
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
      await t.ctx.passes.updater.tick();
      expect(await queue(member.row.id)).toMatchObject({ pending: true, attempts: attempt });
    }
    await t.ctx.passes.updater.tick();
    expect(await queue(member.row.id)).toMatchObject({ pending: false, attempts: 0 });
    expect(google.patches.filter((entry) => entry.objectId === objectId)).toHaveLength(MAX_ATTEMPTS);
    // a Google object the member never saved (404) is not a failure
    google.answer = () => "missing";
    await t.db.updateTable("members").set({ name: "Sin Guardar" }).where("id", "=", member.row.id).execute();
    await t.ctx.passes.updater.tick();
    expect(await queue(member.row.id)).toMatchObject({ pending: false, attempts: 0 });
  });

  it("the worker's log lines carry counts, never a serial, a token or a name", async () => {
    const { member, card, pushToken } = await holder({ name: "Nombre Secreto" });
    await t.db.updateTable("members").set({ name: "Nombre Secreto Dos" }).where("id", "=", member.row.id).execute();
    await t.ctx.passes.updater.tick();
    const text = t.logText();
    expect(text).toContain("wallet pass updates sent");
    expect(text).not.toContain(pushToken);
    expect(text).not.toContain("Nombre Secreto");
    expect(text).not.toContain(`"${card.serial}"`);
  });
});
