import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AdminStoreResponse, AdminStoreRow, ConfigResponse, FlagResponse, FlagRow, InviteCodeResponse, InviteCodeView, PolicyResponse, PolicyView } from "@/src/contract/api";
import { FLAG_DEFAULTS, FLAG_KEYS } from "@/src/contract/flags";

import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { expectPastTheDoor, expectStoppedAtTheDoor } from "../helpers/expect";
import { makeInviteCode } from "../helpers/factories";
import { auditCount, auditRows, auditText, signedInAdmin } from "./helpers";

/** The reference data of the panel: invite codes, switches, stores and policy versions. */

let t: TestApp;
let admin: TestClient;
let adminId: string;

beforeAll(async () => {
  t = await createTestApp();
  const signedIn = await signedInAdmin(t, { name: "Admin De Referencia" });
  admin = signedIn.client;
  adminId = signedIn.row.id;
});

afterAll(() => t.close());

const config = async () => (await t.client().get<ConfigResponse>("/config")).body;

describe("invite codes", () => {
  const create = (body: unknown) => admin.post<InviteCodeResponse>("/admin/invite-codes", body);
  const update = (id: string, body: unknown) => admin.patch<InviteCodeResponse>(`/admin/invite-codes/${id}`, body);
  const list = async () => (await admin.get<{ items: InviteCodeView[] }>("/admin/invite-codes")).body.items;

  it("creates the code as typed, upper case, for a cohort and its store", async () => {
    const expiresAt = new Date(t.clock.now().getTime() + 7 * 86_400_000).toISOString();
    const res = await create({ code: " vecinos-93 ", label: "  Vecinos de   Calle 93 ", maxUses: 40, expiresAt, storeId: "calle-93" });
    expect(res.status).toBe(201);
    expect(res.body.inviteCode).toMatchObject({ code: "VECINOS-93", label: "Vecinos de Calle 93", maxUses: 40, uses: 0, expiresAt, active: true, storeId: "calle-93" });

    const audited = (await auditRows(t, "invite_code.created")).filter((row) => row.target_id === res.body.inviteCode.id);
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({ actor_id: adminId, actor_role: "admin", target_type: "invite_code", store_id: "calle-93", details: { maxUses: 40, expiresAt, generated: false } });
    // the code is what lets somebody in: it is in the panel, never in the log
    expect(await auditText(t)).not.toContain("VECINOS-93");
    expect(t.logText()).not.toContain("VECINOS-93");
  });

  it("makes one up when none is sent", async () => {
    const res = await create({ label: "Equipo", maxUses: 5 });
    expect(res.status).toBe(201);
    expect(res.body.inviteCode.code).toMatch(/^BRUJULA-[2-9A-Z]{4}$/);
    expect(res.body.inviteCode).toMatchObject({ expiresAt: null, storeId: null, uses: 0 });
    const another = await create({ label: "Equipo", maxUses: 5 });
    expect(another.body.inviteCode.code).not.toBe(res.body.inviteCode.code);
  });

  it("refuses a code that exists, a malformed one and a cohort that cannot be", async () => {
    await makeInviteCode(t, { code: "YA-EXISTE" });
    for (const code of ["YA-EXISTE", "ya-existe"]) {
      const res = await create({ code, label: "Otra vez", maxUses: 5 });
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe("invite_code_taken");
    }
    const past = new Date(t.clock.now().getTime() - 60_000).toISOString();
    const bad: [Record<string, unknown>, string, string][] = [
      [{ code: "abc", label: "Corto", maxUses: 5 }, "code", "invalid"],
      [{ code: "CON_GUION_BAJO", label: "Raro", maxUses: 5 }, "code", "invalid"],
      [{ label: "", maxUses: 5 }, "label", "too_short"],
      [{ label: "Sin cupos", maxUses: 0 }, "maxUses", "out_of_range"],
      [{ label: "Con medio cupo", maxUses: 2.5 }, "maxUses", "invalid"],
      [{ label: "Vencido al nacer", maxUses: 5, expiresAt: past }, "expiresAt", "out_of_range"],
      [{ label: "Fecha rara", maxUses: 5, expiresAt: "mañana" }, "expiresAt", "invalid"],
      [{ label: "Sede fantasma", maxUses: 5, storeId: "no-existe" }, "storeId", "unknown"],
      [{ label: "Con usos", maxUses: 5, uses: 3 }, "uses", "unknown"],
    ];
    for (const [body, field, word] of bad) {
      const res = await create(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.error, JSON.stringify(body)).toMatchObject({ code: "validation_failed", fields: { [field]: word } });
    }
  });

  it("lists every code, newest first, and edits label, limit, expiry and the switch", async () => {
    const created = await create({ code: "EDITABLE-1", label: "Para editar", maxUses: 10 });
    const id = created.body.inviteCode.id;
    const listed = await list();
    expect(listed.find((item) => item.id === id)).toMatchObject({ code: "EDITABLE-1", label: "Para editar", uses: 0 });
    expect(listed).toHaveLength((await t.db.selectFrom("invite_codes").select("id").execute()).length);
    const times = listed.map((item) => item.createdAt);
    expect(times).toEqual([...times].sort().reverse());

    const expiresAt = new Date(t.clock.now().getTime() + 3_600_000).toISOString();
    const res = await update(id, { label: "Editado", maxUses: 20, expiresAt, active: false });
    expect(res.status).toBe(200);
    expect(res.body.inviteCode).toMatchObject({ id, code: "EDITABLE-1", label: "Editado", maxUses: 20, expiresAt, active: false });
    const audited = (await auditRows(t, "invite_code.updated")).filter((row) => row.target_id === id);
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({ actor_id: adminId, details: { changed: ["label", "maxUses", "active", "expiresAt"], maxUses: 20, active: false, expiresAt, uses: 0 } });

    // the same values again leave no line; null takes the expiry away
    expect((await update(id, { label: "Editado", active: false })).status).toBe(200);
    expect((await auditRows(t, "invite_code.updated")).filter((row) => row.target_id === id)).toHaveLength(1);
    expect((await update(id, { expiresAt: null })).body.inviteCode.expiresAt).toBeNull();
  });

  it("never lowers the limit under the uses already counted, and refuses nonsense", async () => {
    const code = await makeInviteCode(t, { code: "USADO-7", maxUses: 10 });
    const row = await t.db.updateTable("invite_codes").set({ uses: 7 }).where("code", "=", code).returning("id").executeTakeFirstOrThrow();
    expect((await update(row.id, { maxUses: 6 })).error).toMatchObject({ code: "validation_failed", fields: { maxUses: "out_of_range" } });
    expect((await update(row.id, { maxUses: 7 })).body.inviteCode).toMatchObject({ maxUses: 7, uses: 7 });
    expect((await update(row.id, {})).error).toMatchObject({ code: "validation_failed", fields: { body: "required" } });
    expect((await update(row.id, { code: "OTRO-CODIGO" })).error).toMatchObject({ code: "validation_failed", fields: { code: "unknown" } });
    const missing = await update(crypto.randomUUID(), { active: false });
    expect(missing.status).toBe(404);
    expect(missing.error?.code).toBe("not_found");
  });
});

describe("switches", () => {
  const setFlag = (key: string, body: unknown, client: TestClient = admin) => client.put<FlagResponse>(`/admin/flags/${key}`, body);

  beforeEach(async () => {
    for (const key of FLAG_KEYS) await t.db.updateTable("feature_flags").set({ enabled: FLAG_DEFAULTS[key], updated_by: null }).where("key", "=", key).execute();
    t.ctx.flags.invalidate();
  });

  it("lists every switch of the contract, in its order, with its Monday value", async () => {
    const res = await admin.get<{ items: FlagRow[] }>("/admin/flags");
    expect(res.status).toBe(200);
    expect(res.body.items.map((item) => item.key)).toEqual([...FLAG_KEYS]);
    for (const item of res.body.items) expect(item).toMatchObject({ enabled: FLAG_DEFAULTS[item.key], updatedBy: null });

    // a switch the table does not have yet reads as its default, and one this build does not know is not shown
    await t.db.deleteFrom("feature_flags").where("key", "=", "feedback").execute();
    await t.db.insertInto("feature_flags").values({ key: "from_the_future", enabled: true }).execute();
    const again = await admin.get<{ items: FlagRow[] }>("/admin/flags");
    expect(again.body.items.map((item) => item.key)).toEqual([...FLAG_KEYS]);
    expect(again.body.items.find((item) => item.key === "feedback")).toEqual({ key: "feedback", enabled: false, updatedAt: "1970-01-01T00:00:00.000Z", updatedBy: null });
    await t.db.deleteFrom("feature_flags").where("key", "=", "from_the_future").execute();
    await t.db.insertInto("feature_flags").values({ key: "feedback", enabled: false }).execute();
  });

  it("a switch thrown in the panel is seen by the very next request, and says who threw it", async () => {
    expect((await config()).flags.wallet).toBe(false);
    const res = await setFlag("wallet", { enabled: true });
    expect(res.status).toBe(200);
    expect(res.body.flag).toMatchObject({ key: "wallet", enabled: true, updatedBy: { id: adminId, name: "Admin De Referencia" } });
    expect(Math.abs(new Date(res.body.flag.updatedAt).getTime() - t.clock.now().getTime())).toBeLessThan(5000);
    expect((await config()).flags.wallet).toBe(true);
    expect((await admin.get<{ items: FlagRow[] }>("/admin/flags")).body.items.find((item) => item.key === "wallet")).toMatchObject({ enabled: true, updatedBy: { id: adminId } });

    const audited = (await auditRows(t, "flag.updated")).filter((row) => row.target_id === "wallet");
    expect(audited.at(-1)).toMatchObject({ actor_id: adminId, actor_role: "admin", target_type: "flag", details: { enabled: true, previous: false } });

    // the same value again changes no hands and leaves no line
    const lines = await auditCount(t, "flag.updated");
    expect((await setFlag("wallet", { enabled: true })).body.flag).toEqual(res.body.flag);
    expect(await auditCount(t, "flag.updated")).toBe(lines);
    expect((await setFlag("wallet", { enabled: false })).body.flag.enabled).toBe(false);
    expect(await auditCount(t, "flag.updated")).toBe(lines + 1);
  });

  it("a switch that is off closes its routes at the door", async () => {
    expectPastTheDoor(await t.client().post("/auth/signup", {}));
    expect((await setFlag("signup_open", { enabled: false })).status).toBe(200);
    const closed = await t.client().post("/auth/signup", {});
    expectStoppedAtTheDoor(closed, "feature_off");
    expect(closed.error?.details).toEqual({ flag: "signup_open" });
    expect((await config()).signup.open).toBe(false);
  });

  it("maintenance stops every write except the switch itself", async () => {
    expect((await setFlag("maintenance", { enabled: true })).status).toBe(200);
    expect((await config()).maintenance).toBe(true);
    for (const res of [
      await admin.post("/admin/stores", { id: "en-mantenimiento", name: "No", city: "Bogotá" }),
      await admin.post("/admin/invite-codes", { label: "No", maxUses: 1 }),
      await admin.post("/admin/policies", { version: "no", dataPolicyUrl: "https://example.test/a", termsUrl: "https://example.test/b" }),
    ]) {
      expect(res.status).toBe(503);
      expect(res.error?.code).toBe("maintenance");
    }
    expect(await t.db.selectFrom("stores").select("id").where("id", "=", "en-mantenimiento").execute()).toEqual([]);
    // reads keep working, and so does every switch: the way out, and closing something else meanwhile
    expect((await admin.get("/admin/flags")).status).toBe(200);
    expect((await admin.get("/admin/stores")).status).toBe(200);
    expect((await setFlag("redeem", { enabled: false })).status).toBe(200);
    expect((await setFlag("maintenance", { enabled: false })).status).toBe(200);
    expect((await config()).maintenance).toBe(false);
    expect((await admin.post("/admin/invite-codes", { label: "Ya sí", maxUses: 1 })).status).toBe(201);
  });

  it("refuses a switch it does not know and a value that is not yes or no", async () => {
    expect((await setFlag("from_the_future", { enabled: true })).error).toMatchObject({ code: "validation_failed", fields: { "params.key": "invalid" } });
    expect((await setFlag("wallet", {})).error).toMatchObject({ code: "validation_failed", fields: { enabled: "required" } });
    expect((await setFlag("wallet", { enabled: "true" })).error).toMatchObject({ code: "validation_failed", fields: { enabled: "invalid" } });
    expect((await setFlag("wallet", { enabled: true, key: "redeem" })).error).toMatchObject({ code: "validation_failed", fields: { key: "unknown" } });
    expect((await config()).flags.wallet).toBe(false);
  });
});

describe("stores", () => {
  const create = (body: unknown) => admin.post<AdminStoreResponse>("/admin/stores", body);
  const update = (id: string, body: unknown) => admin.patch<AdminStoreResponse>(`/admin/stores/${id}`, body);
  const list = async () => (await admin.get<{ items: AdminStoreRow[] }>("/admin/stores")).body.items;

  it("lists every house in its order (Bogotá, Medellín, then Cartagena closed), none of them a pilot store yet", async () => {
    const items = await list();
    expect(items.map((item) => [item.id, item.sortOrder])).toEqual([
      ["zona-g", 10], ["calle-93", 20], ["calle-85", 30], ["usaquen", 40], ["calle-109", 50], ["calle-122", 60], ["specialized", 70], ["adidas", 80],
      ["calle-79", 90], ["calle-140", 100], ["salitre", 110], ["ciudad-del-rio", 200], ["laureles", 210], ["manila", 220], ["provenza", 230], ["getsemani", 300],
    ]);
    for (const item of items) {
      expect(item).toMatchObject({ pilot: false, timezone: "America/Bogota", odooPosConfigId: null });
      expect(item.city).toBe(item.sortOrder < 200 ? "Bogotá" : item.sortOrder < 300 ? "Medellín" : "Cartagena");
      expect(item.active).toBe(item.id !== "getsemani");
    }
  });

  it("opens a house for the pilot and closes it again, and the app sees it at once", async () => {
    const res = await update("calle-93", { pilot: true });
    expect(res.status).toBe(200);
    expect(res.body.store).toMatchObject({ id: "calle-93", name: "Calle 93", pilot: true, active: true });
    expect((await config()).stores.find((store) => store.id === "calle-93")?.pilot).toBe(true);
    const audited = (await auditRows(t, "store.updated")).filter((row) => row.target_id === "calle-93");
    expect(audited).toHaveLength(1);
    expect(audited[0]).toMatchObject({ actor_id: adminId, actor_role: "admin", target_type: "store", store_id: "calle-93", details: { changed: ["pilot"], pilot: true, active: true, sortOrder: 20 } });

    // the same value again leaves no line
    expect((await update("calle-93", { pilot: true })).status).toBe(200);
    expect((await auditRows(t, "store.updated")).filter((row) => row.target_id === "calle-93")).toHaveLength(1);
    expect((await update("calle-93", { pilot: false })).body.store.pilot).toBe(false);
    expect((await config()).stores.find((store) => store.id === "calle-93")?.pilot).toBe(false);
  });

  it("adds a house after the last one, and moves, renames and switches off houses", async () => {
    // a new house takes part from the start (0014), unless the panel says otherwise
    const res = await create({ id: "chapinero", name: "  Chapinero  Alto ", city: "Bogotá" });
    expect(res.status).toBe(201);
    expect(res.body.store).toMatchObject({ id: "chapinero", name: "Chapinero Alto", city: "Bogotá", pilot: true, active: true, sortOrder: 310, timezone: "America/Bogota", odooPosConfigId: null });
    expect((await auditRows(t, "store.created")).at(-1)).toMatchObject({ actor_id: adminId, target_type: "store", target_id: "chapinero", store_id: "chapinero", details: { pilot: true, sortOrder: 310 } });

    const full = await create({ id: "medellin-1", name: "Provenza", city: "Medellín", pilot: true, sortOrder: 5, timezone: "America/Bogota", odooPosConfigId: 12 });
    expect(full.body.store).toMatchObject({ pilot: true, sortOrder: 5, odooPosConfigId: 12 });
    const listed = (await list()).map((item) => item.id);
    expect(listed.slice(0, 3)).toEqual(["medellin-1", "zona-g", "calle-93"]);
    expect(listed.at(-1)).toBe("chapinero");
    const shown = (await config()).stores.map((store) => store.id);
    expect(shown.slice(0, 3)).toEqual(["medellin-1", "zona-g", "calle-93"]);
    expect(shown.at(-1)).toBe("chapinero");
    expect(shown).not.toContain("getsemani");

    const moved = await update("chapinero", { sortOrder: 15, name: "Chapinero", odooPosConfigId: 31 });
    expect(moved.body.store).toMatchObject({ name: "Chapinero", sortOrder: 15, odooPosConfigId: 31 });
    expect((await list()).map((item) => item.id).slice(0, 3)).toEqual(["medellin-1", "zona-g", "chapinero"]);

    // switched off: gone from the app, still in the panel, and it can come back
    expect((await update("medellin-1", { active: false })).body.store.active).toBe(false);
    expect((await config()).stores.map((store) => store.id)).not.toContain("medellin-1");
    expect((await list()).find((item) => item.id === "medellin-1")).toMatchObject({ active: false });
    expect((await update("medellin-1", { active: true, odooPosConfigId: null })).body.store).toMatchObject({ active: true, odooPosConfigId: null });
  });

  it("refuses a slug or an Odoo till that is taken, and anything malformed", async () => {
    for (const res of [await create({ id: "calle-93", name: "Otra Calle 93", city: "Bogotá" }), await create({ id: "repite-caja", name: "Repite", city: "Bogotá", odooPosConfigId: 31 }), await update("usaquen", { odooPosConfigId: 31 })]) {
      expect(res.status).toBe(409);
      expect(res.error?.code).toBe("conflict");
    }
    expect(await t.db.selectFrom("stores").select("id").where("id", "=", "repite-caja").execute()).toEqual([]);
    const bad: [Record<string, unknown>, string][] = [
      [{ id: "Con Mayúsculas", name: "X", city: "Bogotá" }, "id"],
      [{ id: "a", name: "Muy corto", city: "Bogotá" }, "id"],
      [{ id: "sin-nombre", name: "  ", city: "Bogotá" }, "name"],
      [{ id: "sin-ciudad", name: "Sin ciudad" }, "city"],
      [{ id: "mala-zona", name: "Zona", city: "Bogotá", timezone: "Marte/Olympus" }, "timezone"],
      [{ id: "mal-orden", name: "Orden", city: "Bogotá", sortOrder: 1.5 }, "sortOrder"],
      [{ id: "con-activo", name: "Activo", city: "Bogotá", active: false }, "active"],
    ];
    for (const [body, field] of bad) {
      const res = await create(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.error?.fields, JSON.stringify(body)).toHaveProperty(field);
    }
    expect((await update("usaquen", {})).error).toMatchObject({ code: "validation_failed", fields: { body: "required" } });
    expect((await update("usaquen", { timezone: "America/Lima" })).error).toMatchObject({ code: "validation_failed", fields: { timezone: "unknown" } });
    const missing = await update("no-existe", { pilot: true });
    expect(missing.status).toBe(404);
    expect(missing.error?.code).toBe("not_found");
  });
});

describe("policy versions", () => {
  const publish = (body: unknown) => admin.post<PolicyResponse>("/admin/policies", body);
  const list = async () => (await admin.get<{ items: PolicyView[] }>("/admin/policies")).body.items;
  const urls = { dataPolicyUrl: "https://libertariocoffee.com/politica-de-datos", termsUrl: "https://libertariocoffee.com/terminos-brujula" };

  it("starts with none, and the first one published is the one a sign-up accepts", async () => {
    expect(await list()).toEqual([]);
    expect((await config()).policy).toBeNull();
    const res = await publish({ version: "2026-11", ...urls });
    expect(res.status).toBe(201);
    expect(res.body.policy).toMatchObject({ version: "2026-11", ...urls });
    expect(Math.abs(new Date(res.body.policy.effectiveFrom).getTime() - t.clock.now().getTime())).toBeLessThan(5000);
    expect((await config()).policy).toEqual(res.body.policy);
    expect((await auditRows(t, "policy.published")).at(-1)).toMatchObject({ actor_id: adminId, actor_role: "admin", target_type: "policy", target_id: "2026-11", details: { version: "2026-11", effectiveFrom: res.body.policy.effectiveFrom } });
  });

  it("a version is never rewritten: the same name again is refused, and there is no route to edit or remove one", async () => {
    const again = await publish({ version: "2026-11", dataPolicyUrl: "https://example.test/otra", termsUrl: "https://example.test/otros" });
    expect(again.status).toBe(409);
    expect(again.error?.code).toBe("conflict");
    expect((await list()).map((policy) => [policy.version, policy.dataPolicyUrl])).toEqual([["2026-11", urls.dataPolicyUrl]]);
    for (const res of [await admin.patch("/admin/policies/2026-11", { termsUrl: "https://example.test/x" }), await admin.put("/admin/policies/2026-11", urls), await admin.delete("/admin/policies/2026-11")]) {
      expect(res.status).toBe(404);
    }
    expect(await auditCount(t, "policy.published")).toBe(1);
  });

  it("a version dated ahead waits for its day; one dated in the past is refused", async () => {
    const soon = new Date(t.clock.now().getTime() + 3 * 86_400_000).toISOString();
    const res = await publish({ version: "2026-12", ...urls, effectiveFrom: soon });
    expect(res.status).toBe(201);
    expect(res.body.policy.effectiveFrom).toBe(soon);
    expect((await list()).map((policy) => policy.version)).toEqual(["2026-12", "2026-11"]);
    expect((await config()).policy?.version).toBe("2026-11");
    t.clock.advance(3 * 86_400_000 + 60_000);
    expect((await config()).policy?.version).toBe("2026-12");
    t.clock.reset();

    const yesterday = new Date(t.clock.now().getTime() - 86_400_000).toISOString();
    expect((await publish({ version: "antigua", ...urls, effectiveFrom: yesterday })).error).toMatchObject({ code: "validation_failed", fields: { effectiveFrom: "out_of_range" } });
    // a form filled a minute ago is not "the past"
    const aMinuteAgo = new Date(t.clock.now().getTime() - 60_000).toISOString();
    expect((await publish({ version: "2026-12b", ...urls, effectiveFrom: aMinuteAgo })).status).toBe(201);
  });

  it("refuses a version or a link that cannot be stored", async () => {
    const bad: [Record<string, unknown>, string][] = [
      [{ version: "con espacios", ...urls }, "version"],
      [{ version: "x".repeat(33), ...urls }, "version"],
      [{ ...urls }, "version"],
      [{ version: "http", ...urls, termsUrl: "http://libertariocoffee.com/terminos" }, "termsUrl"],
      [{ version: "js", ...urls, dataPolicyUrl: "javascript:alert(1)" }, "dataPolicyUrl"],
      [{ version: "sin-enlace", termsUrl: urls.termsUrl }, "dataPolicyUrl"],
      [{ version: "fecha", ...urls, effectiveFrom: "el lunes" }, "effectiveFrom"],
      [{ version: "extra", ...urls, text: "todo el texto" }, "text"],
    ];
    for (const [body, field] of bad) {
      const res = await publish(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.error?.fields, JSON.stringify(body)).toHaveProperty(field);
    }
    expect((await list()).map((policy) => policy.version).sort()).toEqual(["2026-11", "2026-12", "2026-12b"]);
  });
});
