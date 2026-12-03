import type { HomeNews, HomeSection, LedgerKind, RedemptionNews } from "@/src/contract/api";
import type { Flags } from "@/src/contract/flags";
import { COUNTER_TOKEN_REFRESH_SECONDS, LEVELS, levelFor, tierRank, type RewardId, type Tier } from "@/src/data/rules";

import type { Queryable } from "../../db/tx";
import type { LedgerRow, StampRow } from "../../db/types";
import { findMemberById } from "../../domain/members";
import { homePicks } from "../../domain/picks";
import { activeRedemption, settleRedemptions, welcomeAvailable } from "../../domain/redemptions";
import { liveStamps } from "../../domain/stamps";
import { memberTierView } from "../../domain/tiers";
import { currentConsents, demographicsConsent, memberViewFrom, rewardViews, storeNames, toLedgerEntryView, toRedemptionView, toStampView } from "../../domain/views";
import type { Handler } from "../../http/route";
import { decodeCursor, pageOf } from "../../lib/cursor";
import { apiError } from "../../lib/errors";
import { DEFAULT_PAGE_SIZE } from "../../lib/validate";
import { selectCampaignForMember } from "../campaigns/select";
import { tasteAnswerViews } from "./profile";

/** Home in one round trip, the older ledger pages, and the counter QR. All reads. */

/** How many ledger rows Home carries; the rest come from `GET /me/ledger`. */
const HOME_LEDGER_ROWS = 50;

/** The house order of Home (Monday: the same for everybody). */
const HOUSE_SECTIONS: readonly HomeSection[] = ["card", "courtesy", "rewards", "picks", "roasts", "wallet", "logbook", "events", "ledger"];

/** A section whose feature is switched off is not sent at all. */
function sectionsFor(flags: Flags): HomeSection[] {
  return HOUSE_SECTIONS.filter((section) => section !== "wallet" || flags.wallet);
}

/** One page of the member's ledger, newest first, strictly older than `before` when it is given. */
async function ledgerPage(db: Queryable, memberId: string, limit: number, before: string | null): Promise<{ rows: LedgerRow[]; nextCursor: string | null }> {
  let query = db.selectFrom("cereza_ledger").selectAll().where("member_id", "=", memberId);
  if (before !== null) query = query.where("id", "<", before);
  const rows = await query.orderBy("id", "desc").limit(limit + 1).execute();
  return pageOf(rows, limit, (row) => [row.id]);
}

/** What a purchase and its stamps add. A reversal is their negative. */
const EARNING_KINDS: ReadonlySet<LedgerKind> = new Set<LedgerKind>(["purchase", "grain_bonus", "prepaid_bonus", "tier_bonus", "stamp_bonus"]);

/**
 * What happened after the ledger row the app last saw, or null when nothing did.
 * - `earned`: cerezas from purchases and stamps since then. A purchase registered AND reversed
 *   inside the window nets to nothing (nobody should see cerezas pour in that are already gone);
 *   the reversal of an older purchase is not news and takes nothing off. What they paid toward a
 *   debt (`debt_repayment`, 0003) is taken off too: it never reached the balance. Never negative.
 * - `stamps`: the live stamps whose bonus row is in the window.
 * - `levelUp`: the earned level, when those stamps are what lifted it.
 * - `tierUp` (schema 7): the highest card a purchase in the window lifted the member to, unless a
 *   reversal in the same window undid that purchase.
 * - `redeemedAtCounter` (0002): one item per `redemption` row whose redemption a cashier started
 *   at the till; the phone shows the receipt ("¿No lo pediste? Dilo ahora en la barra").
 * - `voided` (0002): one item per `redemption_release` row of a redemption a lead or the admin
 *   voided: the cerezas came back.
 *   A redemption made AND voided inside the window is in neither list: nothing to tell.
 *   Both lists are always sent, empty when nothing happened.
 */
async function newsSince(db: Queryable, memberId: string, since: string, stamps: readonly StampRow[]): Promise<HomeNews | null> {
  const rows = await db
    .selectFrom("cereza_ledger")
    .select(["kind", "delta", "purchase_id", "stamp_id", "redemption_id", "store_id", "created_at"])
    .where("member_id", "=", memberId)
    .where("id", ">", since)
    .orderBy("id")
    .execute();
  if (rows.length === 0) return null;

  const earning = rows.filter((row) => EARNING_KINDS.has(row.kind));
  const purchasesInWindow = new Set(earning.map((row) => row.purchase_id).filter((id): id is string => id !== null));
  let earned = 0;
  for (const row of earning) earned += row.delta;
  for (const row of rows) {
    if (row.kind === "reversal" && row.purchase_id !== null && purchasesInWindow.has(row.purchase_id)) earned += row.delta;
    // what those purchases paid toward a debt never reached the balance (0003)
    if (row.kind === "debt_repayment" && row.purchase_id !== null && purchasesInWindow.has(row.purchase_id)) earned += row.delta;
  }

  const newStampIds = new Set(rows.filter((row) => row.kind === "stamp_bonus" && row.stamp_id !== null).map((row) => row.stamp_id));
  const fresh = stamps.filter((stamp) => newStampIds.has(stamp.id));
  const before = levelFor(stamps.filter((stamp) => !newStampIds.has(stamp.id)));
  const after = levelFor(stamps);

  const redemptionRows = rows.filter((row) => (row.kind === "redemption" || row.kind === "redemption_release") && row.redemption_id !== null);
  const redemptionIds = [...new Set(redemptionRows.map((row) => row.redemption_id as string))];
  const redemptions = redemptionIds.length
    ? await db.selectFrom("redemptions").select(["id", "reward_id", "cost", "initiated_by", "voided_at"]).where("id", "in", redemptionIds).execute()
    : [];
  const byId = new Map(redemptions.map((redemption) => [redemption.id, redemption]));
  const spentInWindow = new Set(redemptionRows.filter((row) => row.kind === "redemption").map((row) => row.redemption_id));
  const returnedInWindow = new Set(redemptionRows.filter((row) => row.kind === "redemption_release").map((row) => row.redemption_id));
  const redeemedAtCounter: RedemptionNews[] = [];
  const voided: RedemptionNews[] = [];
  for (const row of redemptionRows) {
    const redemption = byId.get(row.redemption_id as string);
    if (!redemption) continue;
    const item: RedemptionNews = {
      redemptionId: redemption.id,
      rewardId: redemption.reward_id as RewardId,
      cost: redemption.cost,
      storeId: row.store_id,
      at: row.created_at.toISOString(),
    };
    if (row.kind === "redemption" && redemption.initiated_by === "counter" && !returnedInWindow.has(redemption.id)) redeemedAtCounter.push(item);
    // a release of a hold (cancelled, expired) is not a void: only a row the void wrote
    if (row.kind === "redemption_release" && redemption.voided_at !== null && !spentInWindow.has(redemption.id)) voided.push(item);
  }

  const reversedInWindow = new Set(rows.filter((row) => row.kind === "reversal" && row.purchase_id !== null).map((row) => row.purchase_id as string));
  const upsFrom = [...purchasesInWindow].filter((id) => !reversedInWindow.has(id));
  const ups = upsFrom.length
    ? await db.selectFrom("tier_history").select(["to_tier"]).where("member_id", "=", memberId).where("kind", "=", "up").where("purchase_id", "in", upsFrom).execute()
    : [];
  const tierUp = ups.reduce<Tier | null>((best, row) => (best === null || tierRank(row.to_tier) > tierRank(best) ? row.to_tier : best), null);

  return {
    earned: Math.max(0, earned),
    // sent only when a card went up: news without one keeps its schema-6 shape
    ...(tierUp ? { tierUp } : {}),
    stamps: fresh.map(toStampView),
    levelUp: LEVELS.indexOf(after) > LEVELS.indexOf(before) ? after : null,
    redeemedAtCounter,
    voided,
  };
}

/** `GET /me/home[?since=<ledgerId>]`. */
export const home: Handler<"me.home"> = async ({ member, query, ctx, now }) => {
  // a hold whose time ran out gives its cerezas back before anything is read
  await settleRedemptions(ctx.db, member.id, now);

  const db = ctx.db;
  const flags = await ctx.flags.all();
  const row = await findMemberById(db, member.id);
  if (!row) throw apiError("unauthenticated");

  const [stamps, contacts, consents, ledger, held, tasteAnswers, campaign, demographics, names, tier, welcome] = await Promise.all([
    liveStamps(db, member.id),
    // phone, then email: the order of `buildMemberView`
    db.selectFrom("member_contacts").selectAll().where("member_id", "=", member.id).where("removed_at", "is", null).orderBy("kind", "desc").orderBy("created_at").execute(),
    currentConsents(db, member.id),
    ledgerPage(db, member.id, HOME_LEDGER_ROWS, null),
    activeRedemption(db, member.id, now),
    tasteAnswerViews(db, member.id),
    // the campaigns module decides; with the flag off it answers null
    selectCampaignForMember(db, row, { now, campaignsEnabled: flags.campaigns }),
    // the optional details' consent: without it `profileDetails.consent` reads as never answered
    demographicsConsent(db, member.id),
    storeNames(db),
    memberTierView(db, row, now),
    welcomeAvailable(db, member.id),
  ]);
  const news = query.since === undefined ? null : await newsSince(db, member.id, query.since, stamps);
  // schema 5: the member's own picks, from their answers and the hour, when they allowed it;
  // schema 6: a fresh AI profile first, when `ai_recommendations` is on
  const mine = await homePicks({ memberId: member.id, answers: tasteAnswers, consent: consents.personalisation.granted, flags, now, db });

  return {
    member: memberViewFrom(
      row,
      {
        stamps,
        contacts,
        consents,
        lastLedgerId: ledger.rows[0]?.id ?? null,
        tasteAnswers: tasteAnswers.length,
        activeRedemptionId: held?.id ?? null,
        welcomeAvailable: welcome,
        demographicsConsent: demographics,
        tier,
      },
      { now, flags },
    ),
    ledger: ledger.rows.map((entry) => toLedgerEntryView(entry, names)),
    ledgerCursor: ledger.nextCursor,
    stamps: stamps.map(toStampView),
    rewards: rewardViews(row, { now, flags, hasActiveRedemption: held !== null, welcomeAvailable: welcome }),
    activeRedemption: held ? toRedemptionView(held) : null,
    sections: sectionsFor(flags),
    // without personal picks the app falls back to its own house picks; roasts and greeting are the app's
    picks: mine.picks,
    roasts: [],
    greeting: null,
    campaign,
    tasteAnswers,
    news,
    personalised: mine.personalised,
    serverTime: now.toISOString(),
  };
};

/** `GET /me/ledger?limit=&cursor=`: the ledger, newest first, a page at a time. `ledgerCursor` of Home continues here. */
export const ledger: Handler<"me.ledger"> = async ({ member, query, ctx, now }) => {
  await settleRedemptions(ctx.db, member.id, now);
  const after = decodeCursor(query.cursor, ["string"]);
  // the cursor is ours, but it comes back through the client: it must still be a ledger id
  if (after && !/^\d{1,18}$/.test(after[0])) throw apiError("validation_failed", { fields: { "query.cursor": "invalid" } });
  const page = await ledgerPage(ctx.db, member.id, query.limit ?? DEFAULT_PAGE_SIZE, after ? after[0] : null);
  const names = await storeNames(ctx.db);
  return { items: page.rows.map((entry) => toLedgerEntryView(entry, names)), nextCursor: page.nextCursor };
};

/** `GET /me/counter-token`: a fresh signed QR. Stateless; the app asks again every minute while the sheet is open. */
export const counterToken: Handler<"me.counterToken"> = async ({ member, ctx, now }) => {
  const issued = ctx.tokens.issueCounterToken(member.id, now);
  return { token: issued.token, expiresAt: issued.expiresAt.toISOString(), refreshAfterSeconds: COUNTER_TOKEN_REFRESH_SECONDS };
};
