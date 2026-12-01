import { sql } from "kysely";

import type { CampaignStats, CampaignView, StaffRef } from "@/src/contract/api";

import type { Queryable } from "../../db/tx";
import type { CampaignRow } from "../../db/types";
import { staffRefs } from "../../domain/staff";

/**
 * A campaign as the admin panel sees it, with its numbers.
 *
 * The numbers come from `campaign_events`, which `POST /me/events` fills:
 * - `shown`: impressions, every time it was drawn.
 * - `membersShown`, `tapped`, `dismissed`: people, each counted once however often they did it.
 * Test accounts are left out, as they are of every summary.
 */

export const NO_STATS: CampaignStats = { membersShown: 0, shown: 0, tapped: 0, dismissed: 0 };

/** The numbers of the given campaigns (all of them when `ids` is omitted), in one grouped query. */
export async function campaignStats(db: Queryable, ids?: readonly string[]): Promise<Map<string, CampaignStats>> {
  const stats = new Map<string, CampaignStats>();
  if (ids && ids.length === 0) return stats;
  let query = db
    .selectFrom("campaign_events as e")
    .innerJoin("members as m", "m.id", "e.member_id")
    .where("m.is_test", "=", false)
    .select([
      "e.campaign_id as campaign_id",
      sql<number>`(count(*) FILTER (WHERE e.type = 'shown'))::int`.as("shown"),
      sql<number>`(count(DISTINCT e.member_id) FILTER (WHERE e.type = 'shown'))::int`.as("members_shown"),
      sql<number>`(count(DISTINCT e.member_id) FILTER (WHERE e.type = 'tapped'))::int`.as("tapped"),
      sql<number>`(count(DISTINCT e.member_id) FILTER (WHERE e.type = 'dismissed'))::int`.as("dismissed"),
    ])
    .groupBy("e.campaign_id");
  if (ids) query = query.where("e.campaign_id", "in", [...ids]);
  for (const row of await query.execute()) {
    stats.set(row.campaign_id, {
      membersShown: row.members_shown,
      shown: row.shown,
      tapped: row.tapped,
      dismissed: row.dismissed,
    });
  }
  return stats;
}

export function toCampaignView(row: CampaignRow, stats: CampaignStats, createdBy: StaffRef | null): CampaignView {
  return {
    id: row.id,
    name: row.name,
    surface: row.surface,
    status: row.status,
    content: row.content,
    ctaRoute: row.cta_route,
    imageKey: row.image_key,
    audience: row.audience,
    startsAt: row.starts_at ? row.starts_at.toISOString() : null,
    endsAt: row.ends_at ? row.ends_at.toISOString() : null,
    maxImpressionsPerMember: row.max_impressions_per_member,
    priority: row.priority,
    excludesControl: row.excludes_control,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    createdBy,
    stats,
  };
}

/** Views of many rows: the numbers in one query, the authors in another. */
export async function campaignViews(db: Queryable, rows: readonly CampaignRow[]): Promise<CampaignView[]> {
  if (rows.length === 0) return [];
  const [stats, authors] = await Promise.all([
    campaignStats(db, rows.map((row) => row.id)),
    staffRefs(db, rows.map((row) => row.created_by)),
  ]);
  return rows.map((row) => toCampaignView(row, stats.get(row.id) ?? NO_STATS, row.created_by ? (authors.get(row.created_by) ?? null) : null));
}

export async function campaignView(db: Queryable, row: CampaignRow): Promise<CampaignView> {
  const [view] = await campaignViews(db, [row]);
  return view as CampaignView;
}
