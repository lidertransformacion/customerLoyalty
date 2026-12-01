import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { CampaignInput, CampaignResponse, CampaignView } from "@/src/contract/api";

import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeCampaign, makeMember, makeStaff, memberClient, staffClient, type TestStaff } from "../helpers/factories";
import { auditFor, campaignInput, countCampaigns, recordCampaignEvent } from "./helpers";

/**
 * The admin side of campaigns through the real app: create, read, edit, and the status changes,
 * with what each refuses and what each leaves in the audit log.
 */

let t: TestApp;
let adminStaff: TestStaff;
let admin: TestClient;

const HOUR = 3_600_000;
const inHours = (hours: number) => new Date(t.clock.now().getTime() + hours * HOUR).toISOString();

async function create(overrides: Partial<CampaignInput> = {}): Promise<CampaignView> {
  const res = await admin.post<CampaignResponse>("/admin/campaigns", campaignInput(overrides));
  expect(res.status, JSON.stringify(res.error)).toBe(201);
  return res.body.campaign;
}

async function setStatus(id: string, status: string, client: TestClient = admin) {
  return client.post<CampaignResponse>(`/admin/campaigns/${id}/status`, { status });
}

beforeAll(async () => {
  t = await createTestApp();
  adminStaff = await makeStaff(t, { role: "admin", name: "Santiago Admin" });
  admin = await staffClient(t, adminStaff.row.id, null);
});

afterAll(() => t.close());

describe("creating a campaign", () => {
  it("makes a draft with the house defaults, cleans the text and writes the audit row", async () => {
    const res = await admin.post<CampaignResponse>("/admin/campaigns", {
      name: "  Lote   de Huila ",
      surface: "sheet",
      content: {
        es: { kicker: "   ", title: "  Un filtrado   nuevo ", body: " Llegó un lote.\r\n\r\n\r\n\r\nPregunta en la barra.  ", ctaLabel: " Ver la carta " },
        en: { title: "A new filter coffee", body: "A new lot is here." },
      },
      ctaRoute: "/menu",
      imageKey: "filter.jpg",
      audience: { levels: ["rumbo", "rumbo"], storeIds: ["calle-93"], minVerificationLevel: 1, joinedWithinDays: 30 },
      startsAt: inHours(1),
      endsAt: inHours(48),
      maxImpressionsPerMember: 2,
    });

    expect(res.status).toBe(201);
    const campaign = res.body.campaign;
    expect(campaign).toMatchObject({
      name: "Lote de Huila",
      surface: "sheet",
      status: "draft",
      content: {
        es: { title: "Un filtrado nuevo", body: "Llegó un lote.\n\nPregunta en la barra.", ctaLabel: "Ver la carta" },
        en: { title: "A new filter coffee", body: "A new lot is here." },
      },
      ctaRoute: "/menu",
      imageKey: "filter.jpg",
      audience: { levels: ["rumbo"], storeIds: ["calle-93"], minVerificationLevel: 1, joinedWithinDays: 30 },
      maxImpressionsPerMember: 2,
      priority: 0,
      excludesControl: true,
      createdBy: { id: adminStaff.row.id, name: "Santiago Admin" },
      stats: { membersShown: 0, shown: 0, tapped: 0, dismissed: 0 },
    });
    // a kicker left blank in the form is no kicker
    expect(campaign.content.es).not.toHaveProperty("kicker");
    expect(new Date(campaign.endsAt as string).getTime()).toBeGreaterThan(new Date(campaign.startsAt as string).getTime());

    const row = await t.db.selectFrom("campaigns").selectAll().where("id", "=", campaign.id).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: "draft", created_by: adminStaff.row.id, updated_by: adminStaff.row.id, cta_route: "/menu" });

    const log = await auditFor(t, campaign.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      action: "campaign.created",
      actor_type: "staff",
      actor_id: adminStaff.row.id,
      actor_role: "admin",
      details: { surface: "sheet", status: "draft" },
    });
    expect(log[0]?.request_id).toBeTruthy();
  });

  it("with only the mandatory fields it is for everybody, with no dates", async () => {
    const campaign = await create();
    expect(campaign).toMatchObject({ status: "draft", audience: {}, startsAt: null, endsAt: null, ctaRoute: null, imageKey: null, priority: 0, excludesControl: true });
  });

  const refusals: [string, (input: Record<string, unknown>) => void, string, string][] = [
    ["a title made of spaces", (input) => (input.content = { es: { title: "   ", body: "Texto." } }), "content.es.title", "too_short"],
    ["an empty text", (input) => (input.content = { es: { title: "Hola", body: "" } }), "content.es.body", "too_short"],
    ["a text of line breaks only", (input) => (input.content = { es: { title: "Hola", body: "\n \n" } }), "content.es.body", "too_short"],
    ["no Spanish content", (input) => (input.content = { en: { title: "Hi", body: "Text." } }), "content.es", "required"],
    ["an English version with an empty title", (input) => (input.content = { es: { title: "Hola", body: "Texto." }, en: { title: "", body: "Text." } }), "content.en.title", "too_short"],
    ["a title that is too long", (input) => (input.content = { es: { title: "a".repeat(81), body: "Texto." } }), "content.es.title", "too_long"],
    ["a text that is too long", (input) => (input.content = { es: { title: "Hola", body: "a".repeat(281) } }), "content.es.body", "too_long"],
    ["an empty name", (input) => (input.name = " "), "name", "too_short"],
    ["no name", (input) => delete input.name, "name", "required"],
    ["a surface that does not exist", (input) => (input.surface = "toast"), "surface", "invalid"],
    ["a cap of zero", (input) => (input.maxImpressionsPerMember = 0), "maxImpressionsPerMember", "out_of_range"],
    ["a cap above twenty", (input) => (input.maxImpressionsPerMember = 21), "maxImpressionsPerMember", "out_of_range"],
    ["no cap", (input) => delete input.maxImpressionsPerMember, "maxImpressionsPerMember", "required"],
    ["an end before the start", (input) => Object.assign(input, { startsAt: inHours(10), endsAt: inHours(5) }), "endsAt", "out_of_range"],
    ["an end equal to the start", (input) => Object.assign(input, { startsAt: "2030-01-01T10:00:00.000Z", endsAt: "2030-01-01T05:00:00.000-05:00" }), "endsAt", "out_of_range"],
    ["an end that already passed", (input) => (input.endsAt = inHours(-1)), "endsAt", "out_of_range"],
    ["a date that is not a date", (input) => (input.startsAt = "mañana"), "startsAt", "invalid"],
    ["an outside link", (input) => (input.ctaRoute = "https://example.com/promo"), "ctaRoute", "invalid"],
    ["a link to another host in disguise", (input) => (input.ctaRoute = "//example.com"), "ctaRoute", "invalid"],
    ["an image that is a URL", (input) => (input.imageKey = "https://example.com/a.jpg"), "imageKey", "invalid"],
    ["an image path that climbs", (input) => (input.imageKey = "../secret.jpg"), "imageKey", "invalid"],
    ["a key nobody knows", (input) => (input.startAt = inHours(1)), "startAt", "unknown"],
    ["a status of its own", (input) => (input.status = "active"), "status", "unknown"],
    ["no audience", (input) => delete input.audience, "audience", "required"],
    ["an audience of no level", (input) => (input.audience = { levels: [] }), "audience.levels", "too_short"],
    ["a level that does not exist", (input) => (input.audience = { levels: ["oro"] }), "audience.levels.0", "invalid"],
    ["a store that does not exist", (input) => (input.audience = { storeIds: ["chapinero"] }), "audience.storeIds", "unknown"],
    ["a verification level that does not exist", (input) => (input.audience = { minVerificationLevel: 3 }), "audience.minVerificationLevel", "invalid"],
    ["joined within zero days", (input) => (input.audience = { joinedWithinDays: 0 }), "audience.joinedWithinDays", "out_of_range"],
    ["an audience condition nobody knows", (input) => (input.audience = { city: "bogota" }), "audience.city", "unknown"],
    ["a priority out of range", (input) => (input.priority = 1000), "priority", "out_of_range"],
  ];

  it.each(refusals)("refuses %s", async (_label, mutate, field, reason) => {
    const before = await countCampaigns(t);
    const input = campaignInput() as unknown as Record<string, unknown>;
    mutate(input);
    const res = await admin.post("/admin/campaigns", input);
    expect(res.status).toBe(400);
    expect(res.error?.code).toBe("validation_failed");
    expect(res.error?.fields).toMatchObject({ [field]: reason });
    expect(await countCampaigns(t)).toBe(before);
  });
});

describe("reading campaigns", () => {
  it("one by id, with who made it", async () => {
    const created = await create({ name: "Para leer" });
    const res = await admin.get<CampaignResponse>(`/admin/campaigns/${created.id}`);
    expect(res.status).toBe(200);
    expect(res.body.campaign).toEqual(created);
  });

  it("an id that is nobody's is 404, and one that is not an id is 400", async () => {
    const unknown = await admin.get(`/admin/campaigns/${crypto.randomUUID()}`);
    expect(unknown.status).toBe(404);
    expect(unknown.error?.code).toBe("not_found");

    const malformed = await admin.get("/admin/campaigns/42");
    expect(malformed.status).toBe(400);
    expect(malformed.error?.fields).toMatchObject({ "params.id": "invalid" });
  });

  it("the list holds every campaign, newest first", async () => {
    t.clock.advance(1000);
    const older = await create({ name: "La anterior" });
    t.clock.advance(1000);
    const newer = await create({ name: "La última" });
    const made = await makeCampaign(t, { name: "Sin autor" });

    const res = await admin.get<{ items: CampaignView[] }>("/admin/campaigns");
    expect(res.status).toBe(200);
    const ids = res.body.items.map((item) => item.id);
    expect(ids).toHaveLength(await countCampaigns(t));
    expect(ids.indexOf(newer.id)).toBeLessThan(ids.indexOf(older.id));
    expect(res.body.items.find((item) => item.id === newer.id)).toEqual(newer);
    // a campaign nobody signed (seeded) has no author and still lists
    expect(res.body.items.find((item) => item.id === made.id)).toMatchObject({ createdBy: null, status: "active" });
  });
});

describe("editing a campaign", () => {
  it("changes what was sent, keeps the rest and says which fields in the audit log", async () => {
    const other = await makeStaff(t, { role: "admin", name: "Otra Admin" });
    const otherClient = await staffClient(t, other.row.id, null);
    const created = await create({ name: "Antes", startsAt: inHours(1), endsAt: inHours(24) });

    const res = await otherClient.patch<CampaignResponse>(`/admin/campaigns/${created.id}`, {
      name: "Después",
      content: { es: { title: "Otro título", body: "Otro texto." } },
      audience: { minVerificationLevel: 1 },
      endsAt: inHours(72),
      maxImpressionsPerMember: 5,
      priority: 10,
      excludesControl: false,
      ctaRoute: "/menu",
    });
    expect(res.status).toBe(200);
    expect(res.body.campaign).toMatchObject({
      id: created.id,
      name: "Después",
      status: "draft",
      surface: "home_card",
      content: { es: { title: "Otro título", body: "Otro texto." } },
      audience: { minVerificationLevel: 1 },
      startsAt: created.startsAt,
      maxImpressionsPerMember: 5,
      priority: 10,
      excludesControl: false,
      ctaRoute: "/menu",
      // the author stays the author; the editor is in the audit log
      createdBy: { id: adminStaff.row.id },
    });
    expect(new Date(res.body.campaign.endsAt as string).getTime()).toBeGreaterThan(new Date(created.endsAt as string).getTime());

    const row = await t.db.selectFrom("campaigns").select(["updated_by", "created_by"]).where("id", "=", created.id).executeTakeFirstOrThrow();
    expect(row).toEqual({ updated_by: other.row.id, created_by: adminStaff.row.id });

    const log = await auditFor(t, created.id);
    expect(log.map((entry) => entry.action)).toEqual(["campaign.created", "campaign.updated"]);
    expect(log[1]).toMatchObject({ actor_id: other.row.id, actor_role: "admin", details: { status: "draft" } });
    expect([...(log[1]?.details.fields as string[])].sort()).toEqual(
      ["audience", "content", "ctaRoute", "endsAt", "excludesControl", "maxImpressionsPerMember", "name", "priority"].sort(),
    );
  });

  it("the same values sent again change nothing and are not audited", async () => {
    const created = await create({ audience: { levels: ["rumbo"], joinedWithinDays: 7 }, startsAt: inHours(2) });
    const res = await admin.patch<CampaignResponse>(`/admin/campaigns/${created.id}`, {
      name: created.name,
      // the same audience with its keys in another order
      audience: { joinedWithinDays: 7, levels: ["rumbo"] },
      content: created.content,
      startsAt: created.startsAt,
      endsAt: null,
      maxImpressionsPerMember: created.maxImpressionsPerMember,
    });
    expect(res.status).toBe(200);
    expect(res.body.campaign).toEqual(created);
    expect((await auditFor(t, created.id)).map((entry) => entry.action)).toEqual(["campaign.created"]);
  });

  it("a date can be taken away with null", async () => {
    const created = await create({ startsAt: inHours(1), endsAt: inHours(5) });
    const res = await admin.patch<CampaignResponse>(`/admin/campaigns/${created.id}`, { endsAt: null });
    expect(res.status).toBe(200);
    expect(res.body.campaign.endsAt).toBeNull();
    expect(res.body.campaign.startsAt).toBe(created.startsAt);
  });

  it("refuses a window that the change would make impossible", async () => {
    const created = await create({ startsAt: inHours(10), endsAt: inHours(20) });
    const url = `/admin/campaigns/${created.id}`;

    const endsBeforeStart = await admin.patch(url, { endsAt: inHours(5) });
    expect(endsBeforeStart.status).toBe(400);
    expect(endsBeforeStart.error?.fields).toMatchObject({ endsAt: "out_of_range" });

    const startsAfterEnd = await admin.patch(url, { startsAt: inHours(30) });
    expect(startsAfterEnd.status).toBe(400);
    expect(startsAfterEnd.error?.fields).toMatchObject({ endsAt: "out_of_range" });

    const alreadyOver = await admin.patch(url, { startsAt: null, endsAt: inHours(-2) });
    expect(alreadyOver.status).toBe(400);

    const after = await admin.get<CampaignResponse>(url);
    expect(after.body.campaign).toEqual(created);
    expect(await auditFor(t, created.id)).toHaveLength(1);
  });

  it("refuses an empty change, empty text, an unknown store and a status slipped in", async () => {
    const created = await create();
    const url = `/admin/campaigns/${created.id}`;

    const empty = await admin.patch(url, {});
    expect(empty.status).toBe(400);
    expect(empty.error?.fields).toMatchObject({ body: "required" });

    const blank = await admin.patch(url, { content: { es: { title: "Hola", body: "   " } } });
    expect(blank.status).toBe(400);
    expect(blank.error?.fields).toMatchObject({ "content.es.body": "too_short" });

    const store = await admin.patch(url, { audience: { storeIds: ["calle-93", "no-existe"] } });
    expect(store.status).toBe(400);
    expect(store.error?.fields).toMatchObject({ "audience.storeIds": "unknown" });

    // the status has its own route, with its own rules
    const status = await admin.patch(url, { status: "active" });
    expect(status.status).toBe(400);
    expect(status.error?.fields).toMatchObject({ status: "unknown" });

    expect((await admin.get<CampaignResponse>(url)).body.campaign).toEqual(created);
  });

  it("an active campaign can be corrected; an ended one is closed", async () => {
    const created = await create();
    expect((await setStatus(created.id, "active")).status).toBe(200);
    const fixed = await admin.patch<CampaignResponse>(`/admin/campaigns/${created.id}`, { content: { es: { title: "Corregido", body: "Sin la errata." } } });
    expect(fixed.status).toBe(200);
    expect(fixed.body.campaign).toMatchObject({ status: "active", content: { es: { title: "Corregido" } } });

    expect((await setStatus(created.id, "ended")).status).toBe(200);
    const closed = await admin.patch(`/admin/campaigns/${created.id}`, { name: "Otra vez" });
    expect(closed.status).toBe(409);
    expect(closed.error?.code).toBe("conflict");
  });

  it("an id that is nobody's is 404", async () => {
    const res = await admin.patch(`/admin/campaigns/${crypto.randomUUID()}`, { name: "Nada" });
    expect(res.status).toBe(404);
    expect(res.error?.code).toBe("not_found");
  });
});

describe("the status of a campaign", () => {
  it("goes draft, active, paused, active, ended, and each step is in the audit log", async () => {
    const created = await create();
    for (const status of ["active", "paused", "active", "ended"]) {
      const res = await setStatus(created.id, status);
      expect(res.status).toBe(200);
      expect(res.body.campaign.status).toBe(status);
    }
    const log = (await auditFor(t, created.id)).filter((entry) => entry.action === "campaign.status_changed");
    expect(log.map((entry) => entry.details)).toEqual([
      { from: "draft", to: "active" },
      { from: "active", to: "paused" },
      { from: "paused", to: "active" },
      { from: "active", to: "ended" },
    ]);
    expect(log.every((entry) => entry.actor_id === adminStaff.row.id && entry.actor_role === "admin")).toBe(true);
  });

  it("a draft can be thrown away without ever going live", async () => {
    const created = await create();
    const res = await setStatus(created.id, "ended");
    expect(res.status).toBe(200);
    expect(res.body.campaign.status).toBe("ended");
  });

  it("refuses the changes the life of a campaign does not have", async () => {
    const draft = await create();
    const pauseDraft = await setStatus(draft.id, "paused");
    expect(pauseDraft.status).toBe(409);
    expect(pauseDraft.error?.code).toBe("conflict");

    await setStatus(draft.id, "ended");
    for (const status of ["active", "paused"]) {
      const res = await setStatus(draft.id, status);
      expect(res.status, status).toBe(409);
      expect(res.error?.code).toBe("conflict");
    }
    expect((await admin.get<CampaignResponse>(`/admin/campaigns/${draft.id}`)).body.campaign.status).toBe("ended");
  });

  it("refuses a status that is not one, going back to draft, and an id that is nobody's", async () => {
    const created = await create();
    for (const body of [{ status: "draft" }, { status: "live" }, {}, { status: "active", note: "ya" }]) {
      const res = await admin.post(`/admin/campaigns/${created.id}/status`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
    }
    const unknown = await setStatus(crypto.randomUUID(), "active");
    expect(unknown.status).toBe(404);
    expect(await auditFor(t, created.id)).toHaveLength(1);
  });

  it("does not go live when its window is already over", async () => {
    const over = await makeCampaign(t, { status: "draft", startsAt: new Date(t.clock.now().getTime() - 48 * HOUR), endsAt: new Date(t.clock.now().getTime() - HOUR) });
    const res = await setStatus(over.id, "active");
    expect(res.status).toBe(409);
    expect(res.error).toMatchObject({ code: "conflict", fields: { endsAt: "out_of_range" } });
    const row = await t.db.selectFrom("campaigns").select("status").where("id", "=", over.id).executeTakeFirstOrThrow();
    expect(row.status).toBe("draft");

    // with the end moved on, it does
    expect((await admin.patch(`/admin/campaigns/${over.id}`, { endsAt: inHours(24) })).status).toBe(200);
    expect((await setStatus(over.id, "active")).status).toBe(200);
  });

  it("asked twice for the same status, it changes once", async () => {
    const created = await create();
    const first = await setStatus(created.id, "active");
    const second = await setStatus(created.id, "active");
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.campaign).toEqual(first.body.campaign);
    expect((await auditFor(t, created.id)).filter((entry) => entry.action === "campaign.status_changed")).toHaveLength(1);
  });

  it("eight activations at once are one change", async () => {
    const created = await create();
    const answers = await Promise.all(Array.from({ length: 8 }, () => setStatus(created.id, "active")));
    expect(answers.map((res) => res.status)).toEqual(Array(8).fill(200));
    expect(answers.every((res) => res.body.campaign.status === "active")).toBe(true);
    expect((await auditFor(t, created.id)).filter((entry) => entry.action === "campaign.status_changed")).toHaveLength(1);
  });

  it("a pause and an end at once leave it ended, with a log that tells a possible story", async () => {
    const created = await create();
    await setStatus(created.id, "active");
    const [pause, end] = await Promise.all([setStatus(created.id, "paused"), setStatus(created.id, "ended")]);
    expect(end.status).toBe(200);
    // the pause either came first (200) or found it ended (409); never anything else
    expect([200, 409]).toContain(pause.status);
    const row = await t.db.selectFrom("campaigns").select("status").where("id", "=", created.id).executeTakeFirstOrThrow();
    expect(row.status).toBe("ended");
    const steps = (await auditFor(t, created.id)).filter((entry) => entry.action === "campaign.status_changed").map((entry) => `${String(entry.details.from)}>${String(entry.details.to)}`);
    expect(steps).toEqual(pause.status === 200 ? ["draft>active", "active>paused", "paused>ended"] : ["draft>active", "active>ended"]);
  });
});

describe("who may touch campaigns", () => {
  it.each(["cashier", "store_lead"] as const)("a %s can neither read nor change them, and nothing is written", async (role) => {
    const person = await makeStaff(t, { role });
    const client = await staffClient(t, person.row.id, "calle-93");
    const existing = await create({ name: "Intacta" });
    const before = await countCampaigns(t);

    const answers = await Promise.all([
      client.get("/admin/campaigns"),
      client.get(`/admin/campaigns/${existing.id}`),
      client.post("/admin/campaigns", campaignInput()),
      client.patch(`/admin/campaigns/${existing.id}`, { name: "Cambiada" }),
      setStatus(existing.id, "active", client),
    ]);
    for (const res of answers) {
      expect(res.status).toBe(403);
      expect(res.error?.code).toBe("forbidden");
      expect(res.text).not.toContain("Intacta");
    }
    expect(await countCampaigns(t)).toBe(before);
    expect((await admin.get<CampaignResponse>(`/admin/campaigns/${existing.id}`)).body.campaign).toEqual(existing);
    expect(await auditFor(t, existing.id)).toHaveLength(1);
  });

  it("nobody without a staff session: not a visitor, not a member", async () => {
    const existing = await create({ name: "Intacta" });
    const before = await countCampaigns(t);
    const member = await memberClient(t, (await makeMember(t)).row.id);

    for (const client of [t.client(), member]) {
      const answers = await Promise.all([
        client.get("/admin/campaigns"),
        client.get(`/admin/campaigns/${existing.id}`),
        client.post("/admin/campaigns", campaignInput()),
        client.patch(`/admin/campaigns/${existing.id}`, { name: "Cambiada" }),
        setStatus(existing.id, "active", client),
      ]);
      for (const res of answers) {
        expect(res.status).toBe(401);
        expect(res.error?.code).toBe("unauthenticated");
      }
    }
    expect(await countCampaigns(t)).toBe(before);
    expect((await admin.get<CampaignResponse>(`/admin/campaigns/${existing.id}`)).body.campaign).toEqual(existing);
  });

  it("an admin who must still set a password is stopped first", async () => {
    const fresh = await makeStaff(t, { role: "admin", mustChangePassword: true });
    const client = await staffClient(t, fresh.row.id, null);
    const res = await client.post("/admin/campaigns", campaignInput());
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("password_change_required");
  });

  it("the admin needs no store and no campaigns flag to prepare a message", async () => {
    expect(await t.ctx.flags.get("campaigns")).toBe(false);
    const created = await create();
    expect((await setStatus(created.id, "active")).status).toBe(200);
  });
});

describe("the numbers of a campaign", () => {
  it("count impressions as they come and people once each, and leave test accounts out", async () => {
    const campaign = await makeCampaign(t, { name: "Con números", maxImpressionsPerMember: 5 });
    const quiet = await makeCampaign(t, { name: "Sin números" });
    const [ana, luis, marta] = await Promise.all([makeMember(t), makeMember(t), makeMember(t)]);
    const tester = await makeMember(t, { isTest: true });
    const record = (memberId: string, type: "shown" | "tapped" | "dismissed", campaignId = campaign.id) => recordCampaignEvent(t, { campaignId, memberId, type });

    // Ana saw it three times and tapped twice; Luis saw it once and closed it; Marta saw it once
    for (const type of ["shown", "shown", "shown", "tapped", "tapped"] as const) await record(ana!.row.id, type);
    for (const type of ["shown", "dismissed"] as const) await record(luis!.row.id, type);
    await record(marta!.row.id, "shown");
    // the test account did everything, many times
    for (const type of ["shown", "shown", "tapped", "dismissed"] as const) await record(tester.row.id, type);

    const expected = { membersShown: 3, shown: 5, tapped: 1, dismissed: 1 };
    const one = await admin.get<CampaignResponse>(`/admin/campaigns/${campaign.id}`);
    expect(one.body.campaign.stats).toEqual(expected);

    const list = await admin.get<{ items: CampaignView[] }>("/admin/campaigns");
    expect(list.body.items.find((item) => item.id === campaign.id)?.stats).toEqual(expected);
    // another campaign's numbers are its own
    expect(list.body.items.find((item) => item.id === quiet.id)?.stats).toEqual({ membersShown: 0, shown: 0, tapped: 0, dismissed: 0 });

    // the numbers travel with every answer about the campaign, also after a change
    const paused = await setStatus(campaign.id, "paused");
    expect(paused.body.campaign.stats).toEqual(expected);
    const edited = await admin.patch<CampaignResponse>(`/admin/campaigns/${campaign.id}`, { priority: 4 });
    expect(edited.body.campaign.stats).toEqual(expected);
  });

  it("carry no member with them: an answer about a campaign names nobody", async () => {
    const campaign = await makeCampaign(t);
    const member = await makeMember(t, { name: "Nombre Irrepetible" });
    await recordCampaignEvent(t, { campaignId: campaign.id, memberId: member.row.id, type: "shown" });
    const res = await admin.get(`/admin/campaigns/${campaign.id}`);
    expect(res.text).not.toContain(member.row.id);
    expect(res.text).not.toContain("Irrepetible");
  });
});
