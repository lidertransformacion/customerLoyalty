import type { CampaignInput } from "@/src/contract/api";

import type { AuditLogRow } from "../../src/db/types";
import type { TestApp } from "../helpers/app";

/** Helpers only the campaigns tests use. */

/** A campaign as the admin form would send it: valid, for everybody, with no dates. */
export function campaignInput(overrides: Partial<CampaignInput> = {}): CampaignInput {
  return {
    name: "Bienvenida de noviembre",
    surface: "home_card",
    content: { es: { title: "Un filtrado nuevo", body: "Llegó un lote de Huila. Pregunta por él en la barra." } },
    audience: {},
    maxImpressionsPerMember: 3,
    ...overrides,
  };
}

/** The audit rows about one campaign, oldest first. */
export function auditFor(t: TestApp, campaignId: string): Promise<AuditLogRow[]> {
  return t.db.selectFrom("audit_log").selectAll().where("target_type", "=", "campaign").where("target_id", "=", campaignId).orderBy("id").execute();
}

/** One row of `campaign_events`, as `POST /me/events` would leave it. */
export async function recordCampaignEvent(
  t: TestApp,
  input: { campaignId: string; memberId: string; type: "shown" | "tapped" | "dismissed"; at?: Date },
): Promise<void> {
  await t.db
    .insertInto("campaign_events")
    .values({ event_id: crypto.randomUUID(), campaign_id: input.campaignId, member_id: input.memberId, type: input.type, occurred_at: input.at ?? t.clock.now() })
    .execute();
}

export async function countCampaigns(t: TestApp): Promise<number> {
  const row = await t.db.selectFrom("campaigns").select((eb) => eb.fn.countAll<string>().as("n")).executeTakeFirstOrThrow();
  return Number(row.n);
}
