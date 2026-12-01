import type { FastifyPluginAsync } from "fastify";
import { sql } from "kysely";

import type { MemberEventType } from "@/src/contract/api";

import { withMemberLock, type Trx } from "../../db/tx";
import type { CampaignEventsTable } from "../../db/types";
import { hasConsent } from "../../domain/views";
import { moduleRoutes } from "../../http/route";
import { eventsRequest, isCampaignEvent } from "./schemas";

/**
 * Usage and campaign events from the app, in batches: `POST /me/events`, always 202 for a
 * well-formed batch.
 *
 * Two kinds of event arrive together and are kept under different rules:
 *
 * - CAMPAIGN events (`campaign_shown`, `campaign_tapped`, `campaign_dismissed`) are always
 *   stored, in `campaign_events` as `shown | tapped | dismissed`: the impression cap and the
 *   numbers of a campaign are counted from them. They need no consent because they say nothing
 *   about the member's tastes, only that a message of the house was drawn.
 * - USAGE events (`app_open`, `item_view`…) are stored, in `member_events`, only while the
 *   `events_capture` flag is on AND the member's `personalisation` consent is granted at the
 *   moment they arrive. Otherwise they are dropped, silently: the answer is the same.
 *
 * What the answer says. `accepted` is how many events of the batch were well formed and taken
 * in, which for a 202 is all of them. It deliberately does not say how many became rows: the
 * same batch sent twice gets the same answer, and the number tells nothing about the member's
 * consent, about a campaign that no longer exists or about ids other phones have used.
 *
 * Sent twice, counted once. Each event carries an id made on the phone; both tables hold it
 * under a unique key and the insert is `ON CONFLICT (event_id) DO NOTHING`.
 *
 * The phone's clock is not trusted, and not punished either: `at` is clamped to the 24 hours
 * before the server's `now`. An event from the future happened now; one older than a day
 * happened a day ago.
 *
 * Bounded, because a signed-in phone can call this as often as it likes:
 * `USAGE_EVENTS_PER_DAY` usage rows per member per 24 hours, and
 * `CAMPAIGN_EVENTS_PER_KIND` rows per member, campaign and kind. What goes over is dropped.
 */

const DAY_MS = 86_400_000;

/** How far back `at` may reach (the contract: "clamps it to the last 24 hours"). */
export const EVENT_MAX_AGE_MS = DAY_MS;

/** Usage rows one member can add in 24 hours. An afternoon of browsing the menu is a few hundred. */
export const USAGE_EVENTS_PER_DAY = 2000;

/** Rows per member, campaign and kind: the largest cap a campaign can have (`max_impressions_per_member <= 20`). */
export const CAMPAIGN_EVENTS_PER_KIND = 20;

type CampaignEventKind = CampaignEventsTable["type"];

type UsageRow = {
  id: string;
  type: MemberEventType;
  surface: string | null;
  itemId: string | null;
  section: string | null;
  storeId: string | null;
  props: Record<string, string | number | boolean>;
  at: Date;
};

type CampaignEventRow = { id: string; campaignId: string; kind: CampaignEventKind; at: Date };

function clampAt(at: string, now: Date): Date {
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return now;
  return new Date(Math.min(now.getTime(), Math.max(now.getTime() - EVENT_MAX_AGE_MS, time)));
}

async function storeUsage(trx: Trx, memberId: string, rows: UsageRow[], now: Date): Promise<void> {
  // how much of today's allowance is left; the count stops at the allowance, so it stays cheap
  const used = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM (
      SELECT 1 FROM member_events WHERE member_id = ${memberId} AND occurred_at > ${new Date(now.getTime() - DAY_MS)} LIMIT ${USAGE_EVENTS_PER_DAY}
    ) AS recent`.execute(trx);
  const room = USAGE_EVENTS_PER_DAY - (used.rows[0]?.n ?? 0);
  if (room <= 0) return;
  await trx
    .insertInto("member_events")
    .values(
      rows.slice(0, room).map((row) => ({
        event_id: row.id,
        member_id: memberId,
        type: row.type,
        surface: row.surface,
        item_id: row.itemId,
        section: row.section,
        store_id: row.storeId,
        props: JSON.stringify(row.props),
        occurred_at: row.at,
        created_at: now,
      })),
    )
    .onConflict((conflict) => conflict.column("event_id").doNothing())
    .execute();
}

async function storeCampaignEvents(trx: Trx, memberId: string, rows: CampaignEventRow[], now: Date): Promise<void> {
  // only campaigns that exist and were ever published: a draft was never drawn on anybody's phone
  const campaignIds = [...new Set(rows.map((row) => row.campaignId))];
  const published = await trx.selectFrom("campaigns").select("id").where("id", "in", campaignIds).where("status", "!=", "draft").execute();
  const known = new Set(published.map((row) => row.id));
  let fresh = rows.filter((row) => known.has(row.campaignId));
  if (fresh.length === 0) return;

  // a replay brings ids that are already here: they must not use up the room of new ones
  const stored = await trx.selectFrom("campaign_events").select("event_id").where("event_id", "in", fresh.map((row) => row.id)).execute();
  const already = new Set(stored.map((row) => row.event_id));
  fresh = fresh.filter((row) => !already.has(row.id));
  if (fresh.length === 0) return;

  const counts = await trx
    .selectFrom("campaign_events")
    .select(["campaign_id", "type", sql<number>`count(*)::int`.as("n")])
    .where("member_id", "=", memberId)
    .where("campaign_id", "in", [...new Set(fresh.map((row) => row.campaignId))])
    .groupBy(["campaign_id", "type"])
    .execute();
  const taken = new Map<string, number>(counts.map((row) => [`${row.campaign_id}:${row.type}`, row.n]));

  const toStore = fresh.filter((row) => {
    const key = `${row.campaignId}:${row.kind}`;
    const count = taken.get(key) ?? 0;
    if (count >= CAMPAIGN_EVENTS_PER_KIND) return false;
    taken.set(key, count + 1);
    return true;
  });
  if (toStore.length === 0) return;

  await trx
    .insertInto("campaign_events")
    .values(toStore.map((row) => ({ event_id: row.id, campaign_id: row.campaignId, member_id: memberId, type: row.kind, occurred_at: row.at, created_at: now })))
    .onConflict((conflict) => conflict.column("event_id").doNothing())
    .execute();
}

export const eventsModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "events");

  // POST /me/events
  routes.handle("events.ingest", { body: eventsRequest }, async ({ member, body, ctx, now }) => {
    const accepted = body.events.length;
    const seen = new Set<string>();
    const usage: UsageRow[] = [];
    const campaign: CampaignEventRow[] = [];

    for (const event of body.events) {
      const id = event.id.toLowerCase();
      if (seen.has(id)) continue; // the same id twice in one batch is one event
      seen.add(id);
      const at = clampAt(event.at, now);
      if (isCampaignEvent(event)) {
        campaign.push({ id, campaignId: event.campaignId.toLowerCase(), kind: event.type.slice("campaign_".length) as CampaignEventKind, at });
      } else {
        usage.push({
          id,
          type: event.type,
          surface: event.surface ?? null,
          itemId: event.itemId ?? null,
          section: event.section ?? null,
          storeId: event.storeId ?? null,
          props: event.props ?? {},
          at,
        });
      }
    }

    const captureOn = usage.length > 0 && (await ctx.flags.get("events_capture"));
    // nothing that could become a row: no lock, no transaction
    if (!captureOn && campaign.length === 0) return { accepted };

    await withMemberLock(ctx.db, member.id, async (trx) => {
      // the consent in force now, read under the lock: a withdrawal that landed first wins
      if (captureOn && (await hasConsent(trx, member.id, "personalisation"))) await storeUsage(trx, member.id, usage, now);
      if (campaign.length > 0) await storeCampaignEvents(trx, member.id, campaign, now);
    });
    return { accepted };
  });
};

export default eventsModule;
