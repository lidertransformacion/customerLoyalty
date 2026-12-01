import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdjustCerezasResponse, AdminMemberProfile, AdminMemberResponse, AdminMemberSearchResponse } from "@/src/contract/api";

import { findMemberByCedula } from "../../src/domain/members";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { expectPastTheDoor } from "../helpers/expect";
import { grantConsent, makeHeldRedemption, makeMember, makePilotStore, makePurchase, makeStaff, memberClient, randomCedula } from "../helpers/factories";
import { auditCount, auditRows, auditText, balanceOf, dotted, ledgerOf, signedInAdmin } from "./helpers";

let t: TestApp;
let admin: TestClient;
let adminId: string;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
  const signedIn = await signedInAdmin(t, { name: "Admin De Prueba" });
  admin = signedIn.client;
  adminId = signedIn.row.id;
});

afterAll(() => t.close());

const search = (body: unknown) => admin.post<AdminMemberSearchResponse>("/admin/members/search", body);

describe("searching members", () => {
  it("by name: any word, any order, accents or not, and the cedula comes back masked", async () => {
    const cedula = randomCedula();
    const sofia = await makeMember(t, { name: "Sofía Ángel Muñoz", cedula, homeStoreId: "calle-93" });
    await makeMember(t, { name: "Camilo Soto Pérez" });

    for (const typed of ["sofia", "SOFÍA", "munoz sof", "  Ángel   muñoz "]) {
      const res = await search({ name: typed });
      expect(res.status, typed).toBe(200);
      expect(res.body.items.map((item) => item.id), typed).toEqual([sofia.row.id]);
    }
    const res = await search({ name: "sofia" });
    expect(res.body.items[0]).toMatchObject({
      name: "Sofía Ángel Muñoz",
      cedulaMasked: `•••• ${cedula.slice(-4)}`,
      status: "active",
      verificationLevel: 0,
      level: "rumbo",
      cerezas: 100,
      visits: 0,
      homeStoreId: "calle-93",
      lastPurchaseAt: null,
      isTest: false,
      controlGroup: false,
    });
    expect(res.text).not.toContain(cedula);
    expect((await search({ name: "nadie con este nombre" })).body.items).toEqual([]);
  });

  it("a LIKE wildcard typed in the name is a letter like any other", async () => {
    await makeMember(t, { name: "Porcentaje Normal" });
    expect((await search({ name: "%%%" })).body.items).toEqual([]);
    expect((await search({ name: "p_r" })).body.items).toEqual([]);
  });

  it("by cedula: the exact number however it is typed, and never a part of it", async () => {
    const cedula = randomCedula();
    const member = await makeMember(t, { name: "Marta Ruiz", cedula });
    for (const typed of [cedula, dotted(cedula), ` 0${cedula} `]) {
      const res = await search({ cedula: typed });
      expect(res.status).toBe(200);
      expect(res.body.items.map((item) => item.id)).toEqual([member.row.id]);
      expect(res.text).not.toContain(cedula);
    }
    expect((await search({ cedula: randomCedula() })).body.items).toEqual([]);

    // the last digits, the first digits, or something that is not a number at all
    for (const partial of [cedula.slice(-5), cedula.slice(0, 5), "no es una cédula"]) {
      const res = await search({ cedula: partial });
      expect(res.status).toBe(400);
      expect(res.error).toMatchObject({ code: "validation_failed", fields: { cedula: "invalid" } });
    }
  });

  it("refuses a search that is neither or both, too short, or a number in the name box", async () => {
    const cedula = randomCedula();
    await makeMember(t, { cedula });
    for (const body of [{}, { name: "Laura", cedula }, { nombre: "Laura" }]) {
      const res = await search(body);
      expect(res.status).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
    }
    expect((await search({ name: "la" })).error).toMatchObject({ code: "validation_failed", fields: { name: "too_short" } });
    const typedInTheWrongBox = await search({ name: cedula });
    expect(typedInTheWrongBox.error).toMatchObject({ code: "validation_failed", fields: { name: "invalid" } });
    expect(JSON.stringify(typedInTheWrongBox.body)).not.toContain(cedula);
  });

  it("every search is audited, and neither the cedula nor the name that was typed is in the log", async () => {
    const cedula = randomCedula();
    const member = await makeMember(t, { name: "Nombre Buscado Unico", cedula });
    const before = await auditCount(t, "admin.member_searched");
    await search({ cedula: dotted(cedula) });
    await search({ name: "buscado unico" });
    await search({ cedula: randomCedula() });
    const rows = (await auditRows(t, "admin.member_searched")).slice(before);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ actor_type: "staff", actor_id: adminId, actor_role: "admin", target_type: "member", target_id: member.row.id, details: { by: "document", results: 1 } });
    expect(rows[0]?.request_id).toBeTruthy();
    expect(rows[1]).toMatchObject({ target_type: null, details: { by: "name", results: 1 } });
    expect(rows[2]).toMatchObject({ target_type: null, details: { by: "document", results: 0 } });

    const log = await auditText(t);
    for (const secret of [cedula, dotted(cedula), "Buscado", "buscado"]) expect(log).not.toContain(secret);
    expect(t.logText()).not.toContain(cedula);
    expect(t.logText()).not.toContain("Buscado");
  });
});

describe("a member's profile", () => {
  it("shows the account, its books and its masked contacts, and says who looked", async () => {
    const cedula = randomCedula();
    const lead = await makeStaff(t, { role: "store_lead", name: "Encargada Vista" });
    const member = await makeMember(t, { name: "Julia Torres", cedula, verificationLevel: 1, cerezas: 300 });
    await t.db.updateTable("members").set({ id_seen_by: lead.row.id }).where("id", "=", member.row.id).execute();
    await t.db.insertInto("member_contacts").values([{ member_id: member.row.id, kind: "phone", value: "+573001234567" }, { member_id: member.row.id, kind: "email", value: "julia@example.com" }]).execute();
    await grantConsent(t, member.row.id, "data_treatment");
    await grantConsent(t, member.row.id, "marketing_email", true, { source: "settings" });
    await grantConsent(t, member.row.id, "marketing_email", false, { source: "settings" });
    const cashier = await makeStaff(t, { role: "cashier", name: "Cajero Del Perfil" });
    const bought = await makePurchase(t, member.row.id, { staffId: cashier.row.id, amountCop: 50_000 });
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    await memberClient(t, member.row.id);

    const res = await admin.get<AdminMemberProfile>(`/admin/members/${member.row.id}`);
    expect(res.status).toBe(200);
    const profile = res.body;
    // 300 + 50 of the ticket + 20 of the first stamp at the house - 150 held
    expect(profile.member).toMatchObject({
      id: member.row.id,
      name: "Julia Torres",
      cedulaMasked: `•••• ${cedula.slice(-4)}`,
      verificationLevel: 1,
      cerezas: 220,
      visits: 1,
      activeSessions: 1,
      idSeenBy: { id: lead.row.id, name: "Encargada Vista" },
      redemptionsFrozenUntil: null,
    });
    expect(profile.member.idSeenAt).not.toBeNull();
    expect(profile.member.contacts.map((contact) => contact.masked)).toEqual(["•••• 4567", "j•••@example.com"]);

    expect(profile.ledger.map((entry) => [entry.kind, entry.delta])).toEqual([["redemption", -150], ["stamp_bonus", 20], ["purchase", 50], ["welcome", 300]]);
    expect(profile.ledger[0]).toMatchObject({ actor: null, note: null, redemptionId: held.id, balanceAfter: 220 });
    expect(profile.ledger[2]).toMatchObject({ actor: { id: cashier.row.id, name: "Cajero Del Perfil" }, purchaseId: bought.purchase.id });
    expect(profile.stamps.map((stamp) => stamp.key)).toEqual(["place:calle-93"]);
    // the whole history, newest first: the withdrawal and the grant it withdrew are both there
    expect(profile.consents.map((consent) => [consent.purpose, consent.granted, consent.source])).toEqual([
      ["marketing_email", false, "settings"],
      ["marketing_email", true, "settings"],
      ["data_treatment", true, "signup"],
    ]);
    // an admin may reverse it and has no deadline to show
    expect(profile.purchases).toHaveLength(1);
    expect(profile.purchases[0]).toMatchObject({ id: bought.purchase.id, amountCop: 50_000, reversible: true, reversibleUntil: null, memberCedulaLast4: cedula.slice(-4) });
    expect(profile.redemptions).toEqual([expect.objectContaining({ id: held.id, status: "held", rewardId: "invite", cost: 150 })]);

    for (const secret of [cedula, "+573001234567", "3001234567", "julia@example.com"]) expect(res.text).not.toContain(secret);
    const viewed = await auditRows(t, "admin.member_viewed");
    expect(viewed.at(-1)).toMatchObject({ actor_id: adminId, target_type: "member", target_id: member.row.id });
  });

  it("gives back a reward whose ten minutes ran out before showing the balance", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "cappuccino", at: new Date(t.clock.now().getTime() - 11 * 60_000) });
    expect(await balanceOf(t, member.row.id)).toBe(0);
    const res = await admin.get<AdminMemberProfile>(`/admin/members/${member.row.id}`);
    expect(res.body.member.cerezas).toBe(300);
    expect(res.body.redemptions[0]).toMatchObject({ id: held.id, status: "expired" });
    expect(res.body.ledger[0]).toMatchObject({ kind: "redemption_release", delta: 300 });
  });

  it("is 404 for an id nobody has and 400 for something that is not an id", async () => {
    const missing = await admin.get(`/admin/members/${crypto.randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(missing.error?.code).toBe("not_found");
    const cedula = randomCedula();
    const wrong = await admin.get(`/admin/members/${cedula}`);
    expect(wrong.status).toBe(400);
    expect(wrong.error).toMatchObject({ code: "validation_failed", fields: { "params.id": "invalid" } });
    expect(wrong.text).not.toContain(cedula);
  });
});

describe("a manual adjustment", () => {
  const adjust = (memberId: string, body: unknown, key: string | true = true) =>
    admin.post<AdjustCerezasResponse>(`/admin/members/${memberId}/adjustments`, body, { idempotencyKey: key });

  it("moves the balance through the ledger, with the reason and who did it", async () => {
    const member = await makeMember(t, { cerezas: 100 });
    const key = crypto.randomUUID();
    const res = await adjust(member.row.id, { delta: 50, reason: "  Compra que no   se registró el sábado " }, key);
    expect(res.status).toBe(201);
    expect(res.body.entry).toMatchObject({ kind: "adjustment", delta: 50, balanceAfter: 150, note: "Compra que no se registró el sábado", actor: { id: adminId, name: "Admin De Prueba" } });
    expect(res.body.member).toMatchObject({ id: member.row.id, cerezas: 150 });

    const ledger = await ledgerOf(t, member.row.id);
    expect(ledger.at(-1)).toMatchObject({ kind: "adjustment", source_type: "adjustment", source_id: key, delta: 50, balance_after: 150, actor_type: "staff", actor_id: adminId, note: "Compra que no se registró el sábado" });
    const audited = (await auditRows(t, "member.adjusted")).filter((row) => row.target_id === member.row.id);
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({ actor_id: adminId, actor_role: "admin", details: { delta: 50, balanceAfter: 150, ledgerId: res.body.entry.id, reason: "Compra que no se registró el sábado" } });

    const down = await adjust(member.row.id, { delta: -150, reason: "Corrección del ajuste anterior" });
    expect(down.status).toBe(201);
    expect(down.body.member.cerezas).toBe(0);
  });

  it("needs an Idempotency-Key, a whole non-zero amount and a real reason", async () => {
    const member = await makeMember(t, { cerezas: 100 });
    const path = `/admin/members/${member.row.id}/adjustments`;
    const noKey = await admin.post(path, { delta: 10, reason: "Sin llave de idempotencia" });
    expect(noKey.error).toMatchObject({ code: "validation_failed", fields: { "idempotency-key": "required" } });

    for (const delta of [0, 1.5, 100_001, -100_001, "10"]) {
      const res = await adjust(member.row.id, { delta, reason: "Un motivo válido" });
      expect(res.status, String(delta)).toBe(400);
      expect(res.error?.fields).toHaveProperty("delta");
    }
    for (const [reason, word] of [[undefined, "required"], ["", "required"], ["    ", "required"], ["abcd", "too_short"]] as const) {
      const res = await adjust(member.row.id, { delta: 10, ...(reason === undefined ? {} : { reason }) });
      expect(res.status).toBe(422);
      expect(res.error).toMatchObject({ code: "reason_required", fields: { reason: word } });
    }
    expect((await adjust(member.row.id, { delta: 10, reason: "x".repeat(281) })).error).toMatchObject({ code: "validation_failed", fields: { reason: "too_long" } });
    expect((await adjust(member.row.id, { delta: 10, reason: "Un motivo válido", extra: 1 })).error).toMatchObject({ code: "validation_failed", fields: { extra: "unknown" } });

    expect(await ledgerOf(t, member.row.id)).toHaveLength(1);
    expect(await balanceOf(t, member.row.id)).toBe(100);
  });

  it("refuses a reason that carries a cedula: it would end in the ledger and in the audit log", async () => {
    const cedula = randomCedula();
    const member = await makeMember(t, { cedula, cerezas: 100 });
    for (const reason of [`Reclamo del cliente ${cedula}`, `Reclamo de la cédula ${dotted(cedula)} en barra`]) {
      const res = await adjust(member.row.id, { delta: 10, reason });
      expect(res.status).toBe(400);
      expect(res.error).toMatchObject({ code: "validation_failed", fields: { reason: "invalid" } });
      expect(res.text).not.toContain(cedula);
    }
    expect(await balanceOf(t, member.row.id)).toBe(100);
    expect(await auditText(t)).not.toContain(cedula);
  });

  it("never takes the balance below zero", async () => {
    const member = await makeMember(t, { cerezas: 40 });
    const res = await adjust(member.row.id, { delta: -41, reason: "Más de lo que tiene" });
    expect(res.status).toBe(409);
    expect(res.error).toMatchObject({ code: "insufficient_cerezas", details: { missing: 1 } });
    expect(await balanceOf(t, member.row.id)).toBe(40);
    expect((await auditRows(t, "member.adjusted")).filter((row) => row.target_id === member.row.id)).toHaveLength(0);
  });

  it("the same request again returns the first answer and moves nothing", async () => {
    const member = await makeMember(t, { cerezas: 100 });
    const other = await makeMember(t, { cerezas: 100 });
    const key = crypto.randomUUID();
    const body = { delta: 25, reason: "Reintento de la misma petición" };
    const first = await adjust(member.row.id, body, key);
    const again = await adjust(member.row.id, body, key.toUpperCase());
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.body.entry).toEqual(first.body.entry);
    expect(await balanceOf(t, member.row.id)).toBe(125);
    expect((await auditRows(t, "member.adjusted")).filter((row) => row.target_id === member.row.id)).toHaveLength(1);

    // the same key for another amount or another member is not a retry
    for (const res of [await adjust(member.row.id, { ...body, delta: 26 }, key), await adjust(other.row.id, body, key)]) {
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe("idempotency_key_reused");
    }
    expect(await balanceOf(t, member.row.id)).toBe(125);
    expect(await balanceOf(t, other.row.id)).toBe(100);
  });

  it("one key sent for two members at the same instant credits one of them", async () => {
    for (let round = 0; round < 3; round += 1) {
      const [one, two] = [await makeMember(t, { cerezas: 0 }), await makeMember(t, { cerezas: 0 })];
      const key = crypto.randomUUID();
      const body = { delta: 40, reason: "La misma llave para dos cuentas" };
      const answers = await Promise.all([adjust(one.row.id, body, key), adjust(two.row.id, body, key)]);
      expect(answers.map((res) => res.status).sort()).toEqual([201, 409]);
      expect(answers.find((res) => res.status === 409)?.error?.code).toBe("idempotency_key_reused");
      expect((await balanceOf(t, one.row.id)) + (await balanceOf(t, two.row.id))).toBe(40);
      expect(await t.db.selectFrom("cereza_ledger").select("id").where("source_id", "=", key).execute()).toHaveLength(1);
    }
  });

  it("five copies of one request arriving together post one row", async () => {
    const member = await makeMember(t, { cerezas: 100 });
    const key = crypto.randomUUID();
    const answers = await Promise.all([1, 2, 3, 4, 5].map(() => adjust(member.row.id, { delta: 30, reason: "Doble clic en el panel" }, key)));
    expect(answers.map((res) => res.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(answers.map((res) => res.body.entry.id)).size).toBe(1);
    expect(await balanceOf(t, member.row.id)).toBe(130);
    expect((await ledgerOf(t, member.row.id)).filter((row) => row.kind === "adjustment")).toHaveLength(1);
    expect((await auditRows(t, "member.adjusted")).filter((row) => row.target_id === member.row.id)).toHaveLength(1);
  });

  it("six withdrawals racing for a balance that covers three: three go through, none below zero", async () => {
    const member = await makeMember(t, { cerezas: 100 });
    const answers = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => adjust(member.row.id, { delta: -30, reason: `Retiro simultáneo número ${n}` })));
    const statuses = answers.map((res) => res.status).sort();
    expect(statuses).toEqual([201, 201, 201, 409, 409, 409]);
    for (const res of answers.filter((answer) => answer.status === 409)) expect(res.error?.code).toBe("insufficient_cerezas");
    expect(await balanceOf(t, member.row.id)).toBe(10);
    const ledger = await ledgerOf(t, member.row.id);
    expect(ledger.map((row) => row.balance_after)).toEqual([100, 70, 40, 10]);
  });

  it("is 404 for a member that does not exist, and a suspended account can still be corrected", async () => {
    const missing = await adjust(crypto.randomUUID(), { delta: 10, reason: "Miembro que no existe" });
    expect(missing.status).toBe(404);
    expect(missing.error?.code).toBe("not_found");
    const suspended = await makeMember(t, { cerezas: 100, status: "suspended" });
    const res = await adjust(suspended.row.id, { delta: -100, reason: "Cerezas de una cuenta suspendida" });
    expect(res.status).toBe(201);
    expect(res.body.member).toMatchObject({ status: "suspended", cerezas: 0 });
  });
});

describe("suspending, restoring and deleting", () => {
  const setStatus = (memberId: string, body: unknown) => admin.post<AdminMemberResponse>(`/admin/members/${memberId}/status`, body);

  it("suspending closes the member's sessions; restoring gives the account back", async () => {
    const member = await makeMember(t);
    const phone = await memberClient(t, member.row.id);
    const tablet = await memberClient(t, member.row.id);
    expectPastTheDoor(await phone.get("/me"));

    const res = await setStatus(member.row.id, { status: "suspended", reason: "Recibos que no son suyos" });
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({ id: member.row.id, status: "suspended" });
    const sessions = await t.db.selectFrom("sessions").selectAll().where("member_id", "=", member.row.id).execute();
    expect(sessions).toHaveLength(2);
    for (const session of sessions) expect(session).toMatchObject({ revoked_reason: "member_suspended" });
    expect(sessions.every((session) => session.revoked_at !== null)).toBe(true);
    for (const client of [phone, tablet]) expect((await client.get("/me")).status).toBe(401);

    const audited = (await auditRows(t, "member.status_changed")).filter((row) => row.target_id === member.row.id);
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({ actor_id: adminId, details: { from: "active", to: "suspended", reason: "Recibos que no son suyos", sessionsRevoked: 2 } });

    // a second tap changes nothing and leaves no line
    expect((await setStatus(member.row.id, { status: "suspended", reason: "Recibos que no son suyos" })).status).toBe(200);
    expect((await auditRows(t, "member.status_changed")).filter((row) => row.target_id === member.row.id)).toHaveLength(1);

    const restored = await setStatus(member.row.id, { status: "active", reason: "Aclarado con el encargado" });
    expect(restored.body.member.status).toBe("active");
    expectPastTheDoor(await (await memberClient(t, member.row.id)).get("/me"));
    // the sessions that were closed stay closed
    expect((await phone.get("/me")).status).toBe(401);
    expect((await auditRows(t, "member.status_changed")).filter((row) => row.target_id === member.row.id).at(-1)).toMatchObject({ details: { from: "suspended", to: "active", sessionsRevoked: 0 } });
  });

  it("needs a reason, a known status and an account that exists", async () => {
    const member = await makeMember(t);
    for (const body of [{ status: "suspended" }, { status: "suspended", reason: "no" }, { status: "deleted", reason: "    " }]) {
      const res = await setStatus(member.row.id, body);
      expect(res.status).toBe(422);
      expect(res.error?.code).toBe("reason_required");
    }
    expect((await setStatus(member.row.id, { status: "banned", reason: "Un motivo válido" })).error).toMatchObject({ code: "validation_failed", fields: { status: "invalid" } });
    const cedula = randomCedula();
    expect((await setStatus(member.row.id, { status: "suspended", reason: `Usó la cédula ${cedula}` })).error).toMatchObject({ code: "validation_failed", fields: { reason: "invalid" } });
    expect((await setStatus(crypto.randomUUID(), { status: "suspended", reason: "Un motivo válido" })).error?.code).toBe("not_found");
    expect((await t.db.selectFrom("members").select("status").where("id", "=", member.row.id).executeTakeFirstOrThrow()).status).toBe("active");
  });

  it("deleting erases the name and the contacts, closes every session and frees the cedula; the books stay", async () => {
    const cedula = randomCedula();
    const member = await makeMember(t, { name: "Persona Que Pide Borrado", cedula, verificationLevel: 1, cerezas: 300 });
    await t.db.insertInto("member_contacts").values([{ member_id: member.row.id, kind: "phone", value: "+573009998877" }, { member_id: member.row.id, kind: "email", value: "borrado@example.com" }]).execute();
    await grantConsent(t, member.row.id, "data_treatment");
    await makePurchase(t, member.row.id, { amountCop: 20_000 });
    const held = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    const phone = await memberClient(t, member.row.id);
    const lead = await makeStaff(t, { role: "store_lead" });
    await t.db
      .insertInto("password_resets")
      .values({ member_id: member.row.id, code_hash: Buffer.alloc(32, 7), issued_by: lead.row.id, checks: JSON.stringify({ originalDocument: true, photoMatches: true, nameMatches: true }), expires_at: new Date(t.clock.now().getTime() + 600_000) })
      .execute();
    // what the member's own withdrawal of `personalisation` would erase
    await t.db.insertInto("taste_answers").values({ member_id: member.row.id, question: "flavour", answer: "fruity" }).execute();
    await t.db.insertInto("member_events").values({ member_id: member.row.id, event_id: crypto.randomUUID(), type: "app_open", occurred_at: t.clock.now() }).execute();
    // the optional profile details (0002)
    await t.db.updateTable("members").set({ gender: "woman", birth_year: 1990, demographics_asked_at: t.clock.now() }).where("id", "=", member.row.id).execute();
    const ledgerBefore = await ledgerOf(t, member.row.id);

    const res = await setStatus(member.row.id, { status: "deleted", reason: "Solicitud de supresión de datos" });
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({ id: member.row.id, status: "deleted", name: "" });
    expect(res.text).not.toContain("Persona Que Pide Borrado");

    const row = await t.db.selectFrom("members").selectAll().where("id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "deleted", name: null, gender: null, birth_year: null, demographics_asked_at: null });
    expect(row.deleted_at).not.toBeNull();
    // erased, not hidden
    expect(await t.db.selectFrom("member_contacts").selectAll().where("member_id", "=", member.row.id).execute()).toEqual([]);
    expect(await t.db.selectFrom("taste_answers").selectAll().where("member_id", "=", member.row.id).execute()).toEqual([]);
    expect(await t.db.selectFrom("member_events").selectAll().where("member_id", "=", member.row.id).execute()).toEqual([]);
    const sessions = await t.db.selectFrom("sessions").selectAll().where("member_id", "=", member.row.id).execute();
    expect(sessions.every((session) => session.revoked_at !== null && session.revoked_reason === "member_deleted")).toBe(true);
    expect((await phone.get("/me")).status).toBe(401);
    // nothing is left waiting: the reward went back and the reset code is dead
    expect(await t.db.selectFrom("redemptions").select(["id", "status"]).where("member_id", "=", member.row.id).execute()).toEqual([{ id: held.id, status: "released" }]);
    expect((await t.db.selectFrom("password_resets").select("cancelled_at").where("member_id", "=", member.row.id).executeTakeFirstOrThrow()).cancelled_at).not.toBeNull();

    // the books keep every row, by member id only, plus the one that gave the reward back
    const ledgerAfter = await ledgerOf(t, member.row.id);
    expect(ledgerAfter.slice(0, ledgerBefore.length)).toEqual(ledgerBefore);
    expect(ledgerAfter.slice(ledgerBefore.length).map((entry) => [entry.kind, entry.delta])).toEqual([["redemption_release", 150]]);
    expect(await t.db.selectFrom("consents").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(1);
    expect(await t.db.selectFrom("purchases").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(1);

    const deleted = (await auditRows(t, "member.deleted")).filter((entry) => entry.target_id === member.row.id);
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatchObject({ actor_id: adminId, details: { from: "active", reason: "Solicitud de supresión de datos", sessionsRevoked: 1, contactsRemoved: 2, tasteAnswersRemoved: 1, eventsRemoved: 1, holdsReleased: 1 } });
    expect((await auditRows(t, "redemption.released")).filter((entry) => entry.target_id === held.id)).toHaveLength(1);
    const log = await auditText(t);
    for (const secret of [cedula, "Persona Que Pide Borrado", "+573009998877", "borrado@example.com"]) expect(log).not.toContain(secret);

    // the cedula is free: nobody is behind it, and its owner signs up afresh
    expect((await findMemberByCedula(t.db, t.env.cedulaHmacKey, cedula)).member).toBeNull();
    expect((await search({ cedula })).body.items).toEqual([]);
    const successor = await makeMember(t, { name: "La Dueña De La Cédula", cedula });
    expect((await search({ cedula })).body.items.map((item) => item.id)).toEqual([successor.row.id]);

    // final: the account cannot be restored, adjusted or deleted again, but its books can still be read by id
    for (const again of [await setStatus(member.row.id, { status: "active", reason: "Se arrepintió del borrado" }), await setStatus(member.row.id, { status: "deleted", reason: "Otra vez el mismo borrado" })]) {
      expect(again.status).toBe(404);
      expect(again.error?.code).toBe("not_found");
    }
    expect((await admin.post(`/admin/members/${member.row.id}/adjustments`, { delta: 10, reason: "Cuenta ya borrada" }, { idempotencyKey: true })).status).toBe(404);
    expect((await admin.patch(`/admin/members/${member.row.id}`, { isTest: true })).status).toBe(404);
    const profile = await admin.get<AdminMemberProfile>(`/admin/members/${member.row.id}`);
    expect(profile.status).toBe(200);
    expect(profile.body.member).toMatchObject({ status: "deleted", name: "", contacts: [], activeSessions: 0 });
    expect(profile.body.ledger).toHaveLength(ledgerAfter.length);
  });

  it("two deletions of the same account at once: one does it, the other finds nobody", async () => {
    const member = await makeMember(t);
    const answers = await Promise.all([1, 2].map(() => setStatus(member.row.id, { status: "deleted", reason: "Borrado pedido dos veces" })));
    expect(answers.map((res) => res.status).sort()).toEqual([200, 404]);
    expect((await auditRows(t, "member.deleted")).filter((entry) => entry.target_id === member.row.id)).toHaveLength(1);
  });
});

describe("the test and control marks", () => {
  const mark = (memberId: string, body: unknown) => admin.patch<AdminMemberResponse>(`/admin/members/${memberId}`, body);

  it("marks a test account and the control group, and logs only what changed", async () => {
    const member = await makeMember(t);
    const res = await mark(member.row.id, { isTest: true });
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({ isTest: true, controlGroup: false });
    const both = await mark(member.row.id, { isTest: true, controlGroup: true });
    expect(both.body.member).toMatchObject({ isTest: true, controlGroup: true });
    const row = await t.db.selectFrom("members").select(["is_test", "control_group"]).where("id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(row).toEqual({ is_test: true, control_group: true });

    // the same marks again: nothing to change, nothing to log
    expect((await mark(member.row.id, { isTest: true, controlGroup: true })).status).toBe(200);
    const audited = (await auditRows(t, "member.flags_changed")).filter((entry) => entry.target_id === member.row.id);
    expect(audited.map((entry) => entry.details)).toEqual([{ isTest: { from: false, to: true } }, { controlGroup: { from: false, to: true } }]);
    expect(audited[0]).toMatchObject({ actor_id: adminId, actor_role: "admin" });
  });

  it("refuses an empty change, an unknown field and a missing member", async () => {
    const member = await makeMember(t);
    expect((await mark(member.row.id, {})).error).toMatchObject({ code: "validation_failed", fields: { body: "required" } });
    expect((await mark(member.row.id, { name: "Otro Nombre" })).error).toMatchObject({ code: "validation_failed", fields: { name: "unknown" } });
    expect((await mark(member.row.id, { isTest: "yes" })).error).toMatchObject({ code: "validation_failed", fields: { isTest: "invalid" } });
    expect((await mark(crypto.randomUUID(), { isTest: true })).error?.code).toBe("not_found");
  });
});
