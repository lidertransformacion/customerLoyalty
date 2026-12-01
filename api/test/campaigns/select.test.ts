import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { CampaignResponse, CampaignView } from "@/src/contract/api";
import { STAMPS_FOR_TRAVESIA } from "@/src/data/rules";

import { withMemberLock } from "../../src/db/tx";
import type { MemberRow } from "../../src/db/types";
import { grantStamp } from "../../src/domain/stamps";
import { selectCampaignForMember } from "../../src/modules/campaigns/select";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeCampaign, makeMember, makeStaff, memberClient, staffClient } from "../helpers/factories";
import { recordCampaignEvent } from "./helpers";

/**
 * Which message a member sees: `selectCampaignForMember`, the function `GET /me/home` calls.
 * Every test starts with no campaigns, so what comes back is the one the test made.
 */

let t: TestApp;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(t.clock.now().getTime() - ms);
const ahead = (ms: number) => new Date(t.clock.now().getTime() + ms);

/** The member row as it is now, the way a request would carry it. */
async function fresh(memberId: string): Promise<MemberRow> {
  return t.db.selectFrom("members").selectAll().where("id", "=", memberId).executeTakeFirstOrThrow();
}

async function pick(memberId: string, options: { campaignsEnabled?: boolean; now?: Date } = {}) {
  return selectCampaignForMember(t.db, await fresh(memberId), { now: options.now ?? t.clock.now(), campaignsEnabled: options.campaignsEnabled ?? true });
}

async function setMember(memberId: string, values: Partial<Pick<MemberRow, "control_group" | "locale" | "home_store_id" | "status">>): Promise<void> {
  await t.db.updateTable("members").set(values).where("id", "=", memberId).execute();
}

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

beforeEach(async () => {
  await sql`DELETE FROM campaign_events`.execute(t.db);
  await sql`DELETE FROM campaigns`.execute(t.db);
});

describe("when there is a message to show", () => {
  it("returns the card of an active campaign, as the app draws it", async () => {
    const member = await makeMember(t);
    const campaign = await makeCampaign(t, {
      surface: "sheet",
      content: { es: { kicker: "Nuevo", title: "Lote de Huila", body: "Pregunta en la barra.", ctaLabel: "Ver la carta" } },
      ctaRoute: "/menu",
    });
    expect(await pick(member.row.id)).toEqual({
      id: campaign.id,
      surface: "sheet",
      content: { kicker: "Nuevo", title: "Lote de Huila", body: "Pregunta en la barra.", ctaLabel: "Ver la carta" },
      ctaRoute: "/menu",
      imageKey: null,
    });
  });

  it("returns nothing while the campaigns flag is off, and nothing when there is none", async () => {
    const member = await makeMember(t);
    expect(await pick(member.row.id)).toBeNull();
    await makeCampaign(t);
    expect(await pick(member.row.id, { campaignsEnabled: false })).toBeNull();
    expect(await pick(member.row.id)).not.toBeNull();
  });

  it("speaks the member's language, and Spanish when there is no translation", async () => {
    const member = await makeMember(t);
    await setMember(member.row.id, { locale: "en" });
    const translated = await makeCampaign(t, { priority: 5, content: { es: { title: "Hola", body: "Texto." }, en: { title: "Hello", body: "Text." } } });
    expect((await pick(member.row.id))?.content).toEqual({ title: "Hello", body: "Text." });

    await t.db.updateTable("campaigns").set({ status: "ended" }).where("id", "=", translated.id).execute();
    await makeCampaign(t, { content: { es: { title: "Solo español", body: "Texto." } } });
    expect((await pick(member.row.id))?.content).toEqual({ title: "Solo español", body: "Texto." });

    await setMember(member.row.id, { locale: "es" });
    expect((await pick(member.row.id))?.content.title).toBe("Solo español");
  });
});

describe("status and dates", () => {
  it.each(["draft", "paused", "ended"] as const)("a %s campaign is never shown", async (status) => {
    const member = await makeMember(t);
    await makeCampaign(t, { status });
    expect(await pick(member.row.id)).toBeNull();
  });

  it("is shown from its start until its end, and not a moment outside", async () => {
    const member = await makeMember(t);
    const now = t.clock.now();
    const campaign = await makeCampaign(t, { startsAt: new Date(now.getTime() + HOUR), endsAt: new Date(now.getTime() + 2 * HOUR) });
    const at = (ms: number) => pick(member.row.id, { now: new Date(now.getTime() + ms) });

    expect(await at(0)).toBeNull();
    expect(await at(HOUR - 1)).toBeNull();
    expect((await at(HOUR))?.id).toBe(campaign.id);
    expect((await at(2 * HOUR - 1))?.id).toBe(campaign.id);
    expect(await at(2 * HOUR)).toBeNull();
    expect(await at(3 * HOUR)).toBeNull();
  });

  it("with only a start or only an end, the other side is open", async () => {
    const member = await makeMember(t);
    const started = await makeCampaign(t, { startsAt: ago(DAY), priority: 2 });
    expect((await pick(member.row.id))?.id).toBe(started.id);
    expect((await pick(member.row.id, { now: ahead(365 * DAY) }))?.id).toBe(started.id);

    await t.db.updateTable("campaigns").set({ status: "ended" }).where("id", "=", started.id).execute();
    const ending = await makeCampaign(t, { endsAt: ahead(DAY) });
    expect((await pick(member.row.id))?.id).toBe(ending.id);
    expect(await pick(member.row.id, { now: ahead(2 * DAY) })).toBeNull();
  });
});

describe("the audience", () => {
  it("home store: only members of one of the stores", async () => {
    const atCalle93 = await makeMember(t, { homeStoreId: "calle-93" });
    const atUsaquen = await makeMember(t, { homeStoreId: "usaquen" });
    const nowhere = await makeMember(t);
    const campaign = await makeCampaign(t, { audience: { storeIds: ["calle-93", "zona-g"] } });

    expect((await pick(atCalle93.row.id))?.id).toBe(campaign.id);
    expect(await pick(atUsaquen.row.id)).toBeNull();
    expect(await pick(nowhere.row.id)).toBeNull();
  });

  it("verification level: at least the one asked for", async () => {
    const seen = await makeMember(t, { verificationLevel: 1 });
    const unseen = await makeMember(t);
    const campaign = await makeCampaign(t, { audience: { minVerificationLevel: 1 } });

    expect((await pick(seen.row.id))?.id).toBe(campaign.id);
    expect(await pick(unseen.row.id)).toBeNull();
  });

  it("joined within N days", async () => {
    const recent = await makeMember(t);
    const old = await makeMember(t);
    await sql`UPDATE members SET created_at = ${ago(10 * DAY)} WHERE id = ${old.row.id}`.execute(t.db);
    const campaign = await makeCampaign(t, { audience: { joinedWithinDays: 7 } });

    expect((await pick(recent.row.id))?.id).toBe(campaign.id);
    expect(await pick(old.row.id)).toBeNull();
    // the same member, asked while still inside the seven days
    expect((await pick(old.row.id, { now: new Date(ago(10 * DAY).getTime() + 6 * DAY) }))?.id).toBe(campaign.id);
  });

  it("level, stored before schema 7: read as the card the member holds (Rumbo = Café, Travesía = Plata, Origen = Oro and Negra)", async () => {
    const rumbo = await makeMember(t);
    const travesia = await makeMember(t);
    // stamps no longer decide the level: a Café member with many stamps is still «rumbo» to an old campaign
    await withMemberLock(t.db, rumbo.row.id, async (trx) => {
      for (let index = 0; index < STAMPS_FOR_TRAVESIA; index += 1) {
        const family = index % 2 === 0 ? "place" : "method";
        await grantStamp(trx, { memberId: rumbo.row.id, family, key: `${family}:prueba-${index}`, now: t.clock.now() });
      }
    });
    await t.db.updateTable("member_tiers").set({ tier: "plata" }).where("member_id", "=", travesia.row.id).execute();
    const forTravesia = await makeCampaign(t, { audience: { levels: ["travesia", "origen"] }, priority: 5 });
    const forRumbo = await makeCampaign(t, { audience: { levels: ["rumbo"] } });

    expect((await pick(travesia.row.id))?.id).toBe(forTravesia.id);
    expect((await pick(rumbo.row.id))?.id).toBe(forRumbo.id);
  });

  it("tiers (schema 7): the card the member holds", async () => {
    const oro = await makeMember(t);
    const cafe = await makeMember(t);
    await t.db.updateTable("member_tiers").set({ tier: "oro" }).where("member_id", "=", oro.row.id).execute();
    const forOro = await makeCampaign(t, { audience: { tiers: ["oro", "negra"] }, priority: 9 });

    expect((await pick(oro.row.id))?.id).toBe(forOro.id);
    expect((await pick(cafe.row.id))?.id).not.toBe(forOro.id);
  });

  it("every condition present must hold", async () => {
    const both = await makeMember(t, { homeStoreId: "calle-93", verificationLevel: 1 });
    const storeOnly = await makeMember(t, { homeStoreId: "calle-93" });
    const levelOnly = await makeMember(t, { homeStoreId: "usaquen", verificationLevel: 1 });
    const campaign = await makeCampaign(t, { audience: { storeIds: ["calle-93"], minVerificationLevel: 1, levels: ["rumbo"], joinedWithinDays: 30 } });

    expect((await pick(both.row.id))?.id).toBe(campaign.id);
    expect(await pick(storeOnly.row.id)).toBeNull();
    expect(await pick(levelOnly.row.id)).toBeNull();
  });
});

describe("the cap of times per member", () => {
  it("stops after the member has seen it as many times as the cap says", async () => {
    const member = await makeMember(t);
    const other = await makeMember(t);
    const campaign = await makeCampaign(t, { maxImpressionsPerMember: 2 });

    expect((await pick(member.row.id))?.id).toBe(campaign.id);
    await recordCampaignEvent(t, { campaignId: campaign.id, memberId: member.row.id, type: "shown" });
    expect((await pick(member.row.id))?.id).toBe(campaign.id);
    await recordCampaignEvent(t, { campaignId: campaign.id, memberId: member.row.id, type: "shown" });
    expect(await pick(member.row.id)).toBeNull();

    // somebody else's impressions are somebody else's
    expect((await pick(other.row.id))?.id).toBe(campaign.id);
  });

  it("a tap does not count against the cap", async () => {
    const member = await makeMember(t);
    const campaign = await makeCampaign(t, { maxImpressionsPerMember: 2 });
    await recordCampaignEvent(t, { campaignId: campaign.id, memberId: member.row.id, type: "shown" });
    await recordCampaignEvent(t, { campaignId: campaign.id, memberId: member.row.id, type: "tapped" });
    await recordCampaignEvent(t, { campaignId: campaign.id, memberId: member.row.id, type: "tapped" });
    expect((await pick(member.row.id))?.id).toBe(campaign.id);
  });

  it("a message the member closed does not come back, whatever is left of the cap", async () => {
    const member = await makeMember(t);
    const other = await makeMember(t);
    const campaign = await makeCampaign(t, { maxImpressionsPerMember: 10 });
    await recordCampaignEvent(t, { campaignId: campaign.id, memberId: member.row.id, type: "shown" });
    await recordCampaignEvent(t, { campaignId: campaign.id, memberId: member.row.id, type: "dismissed" });
    expect(await pick(member.row.id)).toBeNull();
    expect((await pick(other.row.id))?.id).toBe(campaign.id);
  });

  it("when the first choice is used up, the next one that fits is shown", async () => {
    const member = await makeMember(t);
    const first = await makeCampaign(t, { priority: 10, maxImpressionsPerMember: 1 });
    const second = await makeCampaign(t, { priority: 1 });
    expect((await pick(member.row.id))?.id).toBe(first.id);
    await recordCampaignEvent(t, { campaignId: first.id, memberId: member.row.id, type: "shown" });
    expect((await pick(member.row.id))?.id).toBe(second.id);
  });
});

describe("the control group", () => {
  it("never gets a campaign, unless the campaign says it is for them too", async () => {
    const control = await makeMember(t);
    const treated = await makeMember(t);
    await setMember(control.row.id, { control_group: true });

    const usual = await makeCampaign(t, { priority: 5 });
    expect(await pick(control.row.id)).toBeNull();
    expect((await pick(treated.row.id))?.id).toBe(usual.id);

    // a notice for everybody (a change of opening hours): `excludesControl: false`
    const notice = await makeCampaign(t, { excludesControl: false });
    expect((await pick(control.row.id))?.id).toBe(notice.id);
    expect((await pick(treated.row.id))?.id).toBe(usual.id);
  });

  it("an account that is not active gets none", async () => {
    const member = await makeMember(t, { status: "suspended" });
    await makeCampaign(t);
    expect(await pick(member.row.id)).toBeNull();
  });
});

describe("when several fit", () => {
  it("the highest priority wins", async () => {
    const member = await makeMember(t);
    await makeCampaign(t, { name: "baja", priority: 1 });
    const high = await makeCampaign(t, { name: "alta", priority: 9 });
    await makeCampaign(t, { name: "media", priority: 5 });
    expect((await pick(member.row.id))?.id).toBe(high.id);
  });

  it("on a tie the oldest wins, and the answer is the same every time", async () => {
    const member = await makeMember(t);
    const made = [];
    for (let index = 0; index < 4; index += 1) {
      const campaign = await makeCampaign(t, { name: `empate ${index}`, priority: 3 });
      await sql`UPDATE campaigns SET created_at = ${ago((10 - index) * HOUR)} WHERE id = ${campaign.id}`.execute(t.db);
      made.push(campaign);
    }
    const answers = new Set<string | undefined>();
    for (let round = 0; round < 5; round += 1) answers.add((await pick(member.row.id))?.id);
    expect([...answers]).toEqual([made[0]?.id]);
  });

  it("two made at the same instant still give one stable answer: the lowest id", async () => {
    const member = await makeMember(t);
    const a = await makeCampaign(t, { priority: 3 });
    const b = await makeCampaign(t, { priority: 3 });
    const instant = ago(HOUR);
    await sql`UPDATE campaigns SET created_at = ${instant} WHERE id IN (${a.id}, ${b.id})`.execute(t.db);
    const expected = [a.id, b.id].sort()[0];
    for (let round = 0; round < 3; round += 1) expect((await pick(member.row.id))?.id).toBe(expected);
  });

  it("a campaign that does not fit the member never hides one that does", async () => {
    const member = await makeMember(t, { homeStoreId: "calle-93" });
    await makeCampaign(t, { priority: 9, audience: { storeIds: ["usaquen"] } });
    await makeCampaign(t, { priority: 8, status: "paused" });
    await makeCampaign(t, { priority: 7, endsAt: ahead(HOUR), startsAt: ahead(HOUR / 2) });
    const fits = await makeCampaign(t, { priority: 1 });
    expect((await pick(member.row.id))?.id).toBe(fits.id);
  });
});

describe("from the panel to the phone", () => {
  let admin: TestClient;

  beforeAll(async () => {
    const staff = await makeStaff(t, { role: "admin" });
    admin = await staffClient(t, staff.row.id, null);
  });

  it("a campaign made in the panel reaches the member only once it is activated, stops when paused, and counts what the phone reports", async () => {
    const member = await makeMember(t);
    const phone = await memberClient(t, member.row.id);
    const created = await admin.post<CampaignResponse>("/admin/campaigns", {
      name: "De punta a punta",
      surface: "home_card",
      content: { es: { title: "Hola", body: "Un mensaje." } },
      audience: {},
      maxImpressionsPerMember: 2,
    });
    expect(created.status).toBe(201);
    const id = created.body.campaign.id;
    const setStatus = (status: string) => admin.post(`/admin/campaigns/${id}/status`, { status });
    const report = (type: string) => phone.post("/me/events", { events: [{ id: crypto.randomUUID(), type, at: t.clock.now().toISOString(), campaignId: id }] });

    expect(await pick(member.row.id)).toBeNull();
    await setStatus("active");
    expect((await pick(member.row.id))?.id).toBe(id);
    await setStatus("paused");
    expect(await pick(member.row.id)).toBeNull();
    await setStatus("active");

    expect((await report("campaign_shown")).status).toBe(202);
    expect((await pick(member.row.id))?.id).toBe(id);
    expect((await report("campaign_tapped")).status).toBe(202);
    expect((await report("campaign_shown")).status).toBe(202);
    // the cap of two is reached
    expect(await pick(member.row.id)).toBeNull();

    const view = await admin.get<CampaignResponse>(`/admin/campaigns/${id}`);
    expect(view.body.campaign.stats).toEqual({ membersShown: 1, shown: 2, tapped: 1, dismissed: 0 });

    await setStatus("ended");
    expect(await pick(member.row.id)).toBeNull();
    const list = await admin.get<{ items: CampaignView[] }>("/admin/campaigns");
    expect(list.body.items.find((item) => item.id === id)).toMatchObject({ status: "ended", stats: { membersShown: 1, shown: 2, tapped: 1, dismissed: 0 } });
  });

  it("an edit to a live campaign is what the next Home load shows", async () => {
    const member = await makeMember(t);
    const campaign = await makeCampaign(t, { content: { es: { title: "Con errata", body: "Texto." } } });
    expect((await pick(member.row.id))?.content.title).toBe("Con errata");
    const res = await admin.patch(`/admin/campaigns/${campaign.id}`, { content: { es: { title: "Sin errata", body: "Texto." } }, audience: { minVerificationLevel: 1 } });
    expect(res.status).toBe(200);
    // the audience changed too: this member no longer fits
    expect(await pick(member.row.id)).toBeNull();
    const seen = await makeMember(t, { verificationLevel: 1 });
    expect((await pick(seen.row.id))?.content.title).toBe("Sin errata");
  });
});
