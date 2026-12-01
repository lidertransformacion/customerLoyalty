import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { CampaignCard, EventsResponse, HomeDocument } from "@/src/contract/api";

import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeCampaign, makeMember, memberClient, setFlag } from "../helpers/factories";

/**
 * The whole loop on the member's side, through the real app: `GET /me/home` (me module) asks
 * `selectCampaignForMember` for the message, the phone reports what it did with it through
 * `POST /me/events`, and the next Home answers accordingly.
 *
 * This file crosses into the `me` module on purpose: it is the seam between the two.
 */

let t: TestApp;

async function campaignOnHome(phone: TestClient): Promise<CampaignCard | null> {
  const res = await phone.get<HomeDocument>("/me/home");
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  expect(res.body).toHaveProperty("campaign");
  return res.body.campaign;
}

function report(phone: TestClient, campaignId: string, type: "campaign_shown" | "campaign_tapped" | "campaign_dismissed") {
  return phone.post<EventsResponse>("/me/events", { events: [{ id: crypto.randomUUID(), type, at: t.clock.now().toISOString(), campaignId }] });
}

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

afterEach(async () => {
  await setFlag(t, "campaigns", false);
  await t.db.updateTable("campaigns").set({ status: "ended" }).execute();
});

describe("the message on Home", () => {
  it("is there only while the campaigns flag is on", async () => {
    const member = await makeMember(t);
    const phone = await memberClient(t, member.row.id);
    const campaign = await makeCampaign(t, { content: { es: { title: "Lote nuevo", body: "Pregunta en la barra." } }, ctaRoute: "/menu" });

    expect(await campaignOnHome(phone)).toBeNull();
    await setFlag(t, "campaigns", true);
    expect(await campaignOnHome(phone)).toEqual({
      id: campaign.id,
      surface: "home_card",
      content: { title: "Lote nuevo", body: "Pregunta en la barra." },
      ctaRoute: "/menu",
      imageKey: null,
    });
    await setFlag(t, "campaigns", false);
    expect(await campaignOnHome(phone)).toBeNull();
  });

  it("goes away once the phone has reported it as many times as the cap allows", async () => {
    await setFlag(t, "campaigns", true);
    const member = await makeMember(t);
    const phone = await memberClient(t, member.row.id);
    const campaign = await makeCampaign(t, { maxImpressionsPerMember: 2 });

    expect((await campaignOnHome(phone))?.id).toBe(campaign.id);
    expect((await report(phone, campaign.id, "campaign_shown")).status).toBe(202);
    expect((await campaignOnHome(phone))?.id).toBe(campaign.id);
    expect((await report(phone, campaign.id, "campaign_shown")).status).toBe(202);
    expect(await campaignOnHome(phone)).toBeNull();

    // another member's Home still has it
    const other = await memberClient(t, (await makeMember(t)).row.id);
    expect((await campaignOnHome(other))?.id).toBe(campaign.id);
  });

  it("goes away for good once the member closes it, and the next one takes its place", async () => {
    await setFlag(t, "campaigns", true);
    const member = await makeMember(t);
    const phone = await memberClient(t, member.row.id);
    const first = await makeCampaign(t, { priority: 9, maxImpressionsPerMember: 10 });
    const second = await makeCampaign(t, { priority: 1, surface: "sheet" });

    expect((await campaignOnHome(phone))?.id).toBe(first.id);
    await report(phone, first.id, "campaign_shown");
    await report(phone, first.id, "campaign_dismissed");
    expect(await campaignOnHome(phone)).toMatchObject({ id: second.id, surface: "sheet" });
  });

  it("is never there for the control group", async () => {
    await setFlag(t, "campaigns", true);
    const member = await makeMember(t);
    await t.db.updateTable("members").set({ control_group: true }).where("id", "=", member.row.id).execute();
    const phone = await memberClient(t, member.row.id);
    await makeCampaign(t);
    expect(await campaignOnHome(phone)).toBeNull();
  });
});
