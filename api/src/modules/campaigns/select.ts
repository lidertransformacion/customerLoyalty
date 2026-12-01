import { sql } from "kysely";

import type { CampaignAudience, CampaignCard } from "@/src/contract/api";
import { LEVEL_TIERS, type Tier } from "@/src/data/rules";

import type { Queryable } from "../../db/tx";
import type { MemberRow } from "../../db/types";
import { heldTier } from "../../domain/tiers";

/**
 * The seam between Home and campaigns: `GET /me/home` (me module) calls this to learn which
 * in-app message, if any, the member should see now.
 *
 * A campaign is shown when ALL of this holds:
 * - the `campaigns` flag is on and the account is active;
 * - its status is `active` and `now` is inside its dates (`startsAt <= now < endsAt`, either open);
 * - the member is not in the control group, unless the campaign says `excludesControl: false`;
 * - a Home card (`home_card`): the member has seen it fewer than `maxImpressionsPerMember` times
 *   (`campaign_events` of type `shown`) and has never dismissed it: closing it is an answer;
 * - a pop-up (`sheet`): neither the cap nor a dismissal stops it. It is the house's loud channel:
 *   it opens every time the app is opened (the app shows it once per opening, two seconds in)
 *   until the campaign ends or is paused;
 * - the audience matches: card held (schema 7; a stored `levels` is read as cards, `LEVEL_TIERS`),
 *   home store, verification level, days since joining.
 *
 * When several fit, one wins, always the same one: highest `priority`, then the oldest, then the
 * lowest id. The content comes in the member's language, with Spanish as the fallback.
 *
 * It runs on every Home load, so it is kept cheap: no query at all while the flag is off; one
 * indexed query otherwise (`campaigns_live` for the campaigns, `campaign_events_cap` for the
 * member's own events), and a second one for the stamps only when a candidate asks for a level.
 */

/** More live campaigns than this at once is not a pilot; the query stays bounded whatever happens. */
const MAX_CANDIDATES = 50;

const DAY_MS = 86_400_000;

type Candidate = {
  id: string;
  surface: CampaignCard["surface"];
  content: { es: CampaignCard["content"]; en?: CampaignCard["content"] };
  cta_route: string | null;
  image_key: string | null;
  audience: CampaignAudience;
};

export async function selectCampaignForMember(
  db: Queryable,
  member: MemberRow,
  options: { now: Date; campaignsEnabled: boolean },
): Promise<CampaignCard | null> {
  if (!options.campaignsEnabled || member.status !== "active") return null;
  const { now } = options;

  let query = db
    .selectFrom("campaigns as c")
    .select(["c.id", "c.surface", "c.content", "c.cta_route", "c.image_key", "c.audience"])
    .where("c.status", "=", "active")
    .where((eb) => eb.or([eb("c.starts_at", "is", null), eb("c.starts_at", "<=", now)]))
    .where((eb) => eb.or([eb("c.ends_at", "is", null), eb("c.ends_at", ">", now)]))
    // a pop-up comes back on every opening until it ends; a Home card keeps its cap and its «no»
    .where(
      sql<boolean>`(c.surface = 'sheet' OR (SELECT count(*) FROM campaign_events e WHERE e.member_id = ${member.id} AND e.campaign_id = c.id AND e.type = 'shown') < c.max_impressions_per_member)`,
    )
    .where(sql<boolean>`(c.surface = 'sheet' OR NOT EXISTS (SELECT 1 FROM campaign_events e WHERE e.member_id = ${member.id} AND e.campaign_id = c.id AND e.type = 'dismissed'))`)
    .orderBy("c.priority", "desc")
    .orderBy("c.created_at", "asc")
    .orderBy("c.id", "asc")
    .limit(MAX_CANDIDATES);
  if (member.control_group) query = query.where("c.excludes_control", "=", false);

  const candidates: Candidate[] = await query.execute();
  if (candidates.length === 0) return null;

  // the card costs a query, so it is read once and only if a candidate asks
  let tier: Tier | undefined;
  const heldLevel = async (): Promise<Tier> => {
    tier ??= (await heldTier(db, member)).tier;
    return tier;
  };

  for (const candidate of candidates) {
    if (!(await audienceMatches(candidate.audience, member, now, heldLevel))) continue;
    return {
      id: candidate.id,
      surface: candidate.surface,
      content: candidate.content[member.locale] ?? candidate.content.es,
      ctaRoute: candidate.cta_route,
      imageKey: candidate.image_key,
    };
  }
  return null;
}

/** Every condition present must hold; an empty audience is every member. */
async function audienceMatches(audience: CampaignAudience, member: MemberRow, now: Date, heldCard: () => Promise<Tier>): Promise<boolean> {
  // the cheap conditions first: most mismatches never read the card
  if (audience.storeIds !== undefined && (member.home_store_id === null || !audience.storeIds.includes(member.home_store_id))) return false;
  if (audience.minVerificationLevel !== undefined && member.verification_level < audience.minVerificationLevel) return false;
  if (audience.joinedWithinDays !== undefined && now.getTime() - member.created_at.getTime() > audience.joinedWithinDays * DAY_MS) return false;
  if (audience.levels === undefined && audience.tiers === undefined) return true;
  const tier = await heldCard();
  if (audience.tiers !== undefined && !audience.tiers.includes(tier)) return false;
  // a campaign stored before schema 7 names levels: Rumbo is Café, Travesía Plata, Origen Oro and Negra
  if (audience.levels !== undefined && !audience.levels.some((level) => LEVEL_TIERS[level].includes(tier))) return false;
  return true;
}
