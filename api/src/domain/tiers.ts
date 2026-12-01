import { sql } from "kysely";

import type {
  MemberTierView,
  MeTierResponse,
  StaffRef,
  TierConfigView,
  TierLevelView,
  TierMonthView,
  TierPerkView,
} from "@/src/contract/api";
import {
  TIERS,
  TIER_SERIES_MONTHS,
  nextTier,
  qualifiedTier,
  stepTier,
  tierRank,
  tierRule,
  tierWindowStart,
  type Tier,
  type TierActivity,
  type TierPerk,
  type TierRules,
} from "@/src/data/rules";

import type { Db } from "../db/client";
import { withMemberLock, type Queryable, type Trx } from "../db/tx";
import type { MemberRow, TierHistoryReason } from "../db/types";
import { businessDate } from "../lib/time";
import { staffRefs } from "./staff";

/**
 * The cards (schema 7): Café, Plata, Oro, Negra.
 *
 * The rules are `src/data/rules.ts` (`qualifiedTier`, `stepTier`, `tierBonus`); the numbers are the
 * version of `tier_configs` in force, which the admin changes from the panel. This file reads the
 * window, keeps `member_tiers` and `tier_history`, and builds the views.
 *
 * WHEN A MEMBER IS EVALUATED
 *   - `postPurchase`, inside the member lock: up at once, or the grace cleared (`reason: purchase`).
 *   - `reversePurchase`, inside the member lock: at most the grace starts (`reason: reversal`).
 *   - `evaluateDueTiers`, at boot and then every few minutes, once per member per business date
 *     (and again after a new version of the rules): the only door DOWN (`reason: daily`).
 * Every evaluation that changes something leaves a `tier_history` row with the window it read.
 */

export type TierConfig = TierRules & {
  version: number;
  proposal: boolean;
  note: string | null;
  createdAt: Date;
  createdBy: string | null;
};

/** The rules in force: the newest version. */
export async function currentTierConfig(db: Queryable): Promise<TierConfig> {
  const head = await db.selectFrom("tier_configs").selectAll().orderBy("version", "desc").limit(1).executeTakeFirstOrThrow();
  return tierConfigOf(db, head);
}

async function tierConfigOf(
  db: Queryable,
  head: { version: number; window_days: number; grace_days: number; proposal: boolean; note: string | null; created_at: Date; created_by: string | null },
): Promise<TierConfig> {
  const rows = await db.selectFrom("tier_config_levels").selectAll().where("version", "=", head.version).execute();
  const levels = TIERS.map((tier) => {
    const row = rows.find((level) => level.tier === tier);
    if (!row) throw new Error(`tier config ${head.version} has no ${tier}`);
    return {
      tier,
      minVisits: row.min_visits,
      minSpendCop: row.min_spend_cop,
      minStores: row.min_stores,
      multiplierPermille: row.multiplier_permille,
      perks: (row.perks ?? []).map((perk: TierPerk) => ({ icon: perk.icon, title: perk.title, body: perk.body ?? "", secret: perk.secret === true })),
    };
  });
  return {
    version: head.version,
    windowDays: head.window_days,
    graceDays: head.grace_days,
    levels,
    proposal: head.proposal,
    note: head.note,
    createdAt: head.created_at,
    createdBy: head.created_by,
  };
}

export async function tierConfigVersion(db: Queryable, version: number): Promise<TierConfig | null> {
  const head = await db.selectFrom("tier_configs").selectAll().where("version", "=", version).executeTakeFirst();
  return head ? tierConfigOf(db, head) : null;
}

export function tierConfigView(config: TierConfig, authors: ReadonlyMap<string, StaffRef>): TierConfigView {
  return {
    version: config.version,
    windowDays: config.windowDays,
    graceDays: config.graceDays,
    levels: config.levels.map((level) => ({ ...level, perks: level.perks.map((perk) => ({ ...perk })) })),
    note: config.note,
    proposal: config.proposal,
    createdAt: config.createdAt.toISOString(),
    createdBy: config.createdBy ? (authors.get(config.createdBy) ?? { id: config.createdBy, name: "" }) : null,
  };
}

export async function tierConfigAuthors(db: Queryable, ids: readonly (string | null)[]): Promise<Map<string, StaffRef>> {
  return staffRefs(db, ids);
}

/* ---------- the window ---------- */

/** Visits (distinct business dates), spend and distinct stores of posted purchases between two business dates. */
export async function tierActivity(db: Queryable, memberId: string, from: string, to: string): Promise<TierActivity> {
  const row = await db
    .selectFrom("purchases")
    .select([
      sql<number>`count(DISTINCT business_date)::int`.as("visits"),
      sql<number>`coalesce(sum(amount_cop), 0)::int`.as("spend"),
      sql<number>`count(DISTINCT store_id)::int`.as("stores"),
    ])
    .where("member_id", "=", memberId)
    .where("status", "=", "posted")
    .where("business_date", ">=", from)
    .where("business_date", "<=", to)
    .executeTakeFirstOrThrow();
  return { visits: row.visits, spendCop: row.spend, stores: row.stores };
}

/** The same, for every member with a purchase in the window. */
export async function tierActivities(db: Queryable, from: string, to: string): Promise<Map<string, TierActivity>> {
  const rows = await db
    .selectFrom("purchases")
    .select([
      "member_id",
      sql<number>`count(DISTINCT business_date)::int`.as("visits"),
      sql<number>`coalesce(sum(amount_cop), 0)::int`.as("spend"),
      sql<number>`count(DISTINCT store_id)::int`.as("stores"),
    ])
    .where("status", "=", "posted")
    .where("business_date", ">=", from)
    .where("business_date", "<=", to)
    .groupBy("member_id")
    .execute();
  return new Map(rows.map((row) => [row.member_id, { visits: row.visits, spendCop: row.spend, stores: row.stores }]));
}

/** `YYYY-MM` of the month `back` months before the month of `today`. */
export function monthBefore(today: string, back: number): string {
  const [y, m] = today.split("-").map(Number);
  const index = (y ?? 1970) * 12 + ((m ?? 1) - 1) - back;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** Visits and spend per month for the last `months` months, oldest first, empty months as zeros. */
export async function tierSeries(db: Queryable, memberId: string, today: string, months = TIER_SERIES_MONTHS): Promise<TierMonthView[]> {
  const first = monthBefore(today, months - 1);
  const rows = await db
    .selectFrom("purchases")
    .select([
      sql<string>`to_char(business_date, 'YYYY-MM')`.as("month"),
      sql<number>`count(DISTINCT business_date)::int`.as("visits"),
      sql<number>`coalesce(sum(amount_cop), 0)::int`.as("spend"),
    ])
    .where("member_id", "=", memberId)
    .where("status", "=", "posted")
    .where("business_date", ">=", `${first}-01`)
    .where("business_date", "<=", today)
    .groupBy(sql`to_char(business_date, 'YYYY-MM')`)
    .execute();
  const byMonth = new Map(rows.map((row) => [row.month, row]));
  const series: TierMonthView[] = [];
  for (let back = months - 1; back >= 0; back -= 1) {
    const month = monthBefore(today, back);
    const row = byMonth.get(month);
    series.push({ month, visits: row?.visits ?? 0, spendCop: row?.spend ?? 0 });
  }
  return series;
}

/* ---------- the state ---------- */

export type HeldTier = { tier: Tier; since: Date; graceUntil: string | null };

/** The card a member holds (Café since the account's creation if the row is somehow missing). */
export async function heldTier(db: Queryable, member: Pick<MemberRow, "id" | "created_at">): Promise<HeldTier> {
  const row = await db.selectFrom("member_tiers").select(["tier", "since", "grace_until"]).where("member_id", "=", member.id).executeTakeFirst();
  return row ? { tier: row.tier, since: row.since, graceUntil: row.grace_until } : { tier: "cafe", since: member.created_at, graceUntil: null };
}

/** Cards held by many members at once. */
export async function heldTiers(db: Queryable, memberIds: readonly string[]): Promise<Map<string, Tier>> {
  if (memberIds.length === 0) return new Map();
  const rows = await db.selectFrom("member_tiers").select(["member_id", "tier"]).where("member_id", "in", [...new Set(memberIds)]).execute();
  return new Map(rows.map((row) => [row.member_id, row.tier]));
}

export type TierEvaluation = {
  before: Tier;
  after: Tier;
  graceUntil: string | null;
  change: "up" | "down" | "grace_started" | "grace_cleared" | null;
  activity: TierActivity;
  config: TierConfig;
};

/**
 * Evaluates one member, INSIDE `withMemberLock` (two purchases at once take turns here, so a
 * threshold is crossed once). Only `reason: "daily"` may step down; `purchase` and `reversal`
 * move up, start or clear the grace. `daily` also marks the business date as evaluated.
 */
export async function evaluateTier(
  trx: Trx,
  member: Pick<MemberRow, "id" | "created_at">,
  input: { now: Date; reason: Exclude<TierHistoryReason, "signup" | "migration">; purchaseId?: string | null; config?: TierConfig },
): Promise<TierEvaluation> {
  const config = input.config ?? (await currentTierConfig(trx));
  const today = businessDate(input.now);
  let state = await trx.selectFrom("member_tiers").selectAll().where("member_id", "=", member.id).forUpdate().executeTakeFirst();
  if (!state) {
    state = await trx
      .insertInto("member_tiers")
      .values({ member_id: member.id, tier: "cafe", since: member.created_at })
      .returningAll()
      .executeTakeFirstOrThrow();
  }
  const activity = await tierActivity(trx, member.id, tierWindowStart(today, config.windowDays), today);
  const qualified = qualifiedTier(activity, config);
  const step = stepTier({ tier: state.tier, graceUntil: state.grace_until }, qualified, today, config, { allowDown: input.reason === "daily" });

  const daily = input.reason === "daily";
  if (step.change !== null || daily) {
    await trx
      .updateTable("member_tiers")
      .set({
        tier: step.tier,
        grace_until: step.graceUntil,
        ...(step.tier !== state.tier ? { since: input.now } : {}),
        ...(daily ? { evaluated_on: today, config_version: config.version, evaluated_at: input.now } : {}),
      })
      .where("member_id", "=", member.id)
      .execute();
  }
  if (step.change !== null) {
    await trx
      .insertInto("tier_history")
      .values({
        member_id: member.id,
        kind: step.change,
        from_tier: state.tier,
        to_tier: step.tier,
        grace_until: step.graceUntil,
        reason: input.reason,
        purchase_id: input.purchaseId ?? null,
        visits: activity.visits,
        spend_cop: activity.spendCop,
        stores: activity.stores,
        config_version: config.version,
        at: input.now,
      })
      .execute();
  }
  return { before: state.tier, after: step.tier, graceUntil: step.graceUntil, change: step.change, activity, config };
}

/**
 * The daily run: every live member not evaluated on today's business date, or evaluated with an
 * older version of the rules. One short transaction per member, under its lock. Safe to run twice
 * at once (the second finds the member already evaluated today and skips it).
 */
export async function evaluateDueTiers(db: Db, now: Date, options: { limit?: number } = {}): Promise<{ evaluated: number; changed: number }> {
  const today = businessDate(now);
  const config = await currentTierConfig(db);
  const due = await db
    .selectFrom("member_tiers as t")
    .innerJoin("members as m", "m.id", "t.member_id")
    .select("t.member_id")
    .where("m.status", "<>", "deleted")
    .where((eb) => eb.or([eb("t.evaluated_on", "is", null), eb("t.evaluated_on", "<", today), eb("t.config_version", "is", null), eb("t.config_version", "<", config.version)]))
    .orderBy("t.member_id")
    .limit(options.limit ?? 5000)
    .execute();
  let evaluated = 0;
  let changed = 0;
  for (const { member_id: memberId } of due) {
    try {
      const result = await withMemberLock(db, memberId, async (trx, member) => {
        const again = await trx.selectFrom("member_tiers").select(["evaluated_on", "config_version"]).where("member_id", "=", memberId).executeTakeFirst();
        if (again && again.evaluated_on === today && again.config_version === config.version) return null;
        return evaluateTier(trx, member, { now, reason: "daily", config });
      });
      if (result) {
        evaluated += 1;
        if (result.change !== null) changed += 1;
      }
    } catch {
      // a member deleted in between, or a lock lost to the counter: the next run tries again
    }
  }
  return { evaluated, changed };
}

export type TierJobs = { start: () => void; stop: () => void };

/** Runs `evaluateDueTiers` at boot and every ten minutes in this process. */
export function createTierJobs(db: Db, clock: () => Date, log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void }): TierJobs {
  let timer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const result = await evaluateDueTiers(db, clock());
      if (result.evaluated > 0) log.info(result, "tiers evaluated");
    } catch (error) {
      log.warn({ err: error }, "tier evaluation skipped");
    } finally {
      running = false;
    }
  };
  return {
    start: () => {
      if (timer) return;
      void tick();
      timer = setInterval(() => void tick(), 10 * 60_000);
      timer.unref();
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}

/* ---------- the member's views ---------- */

/** What the member's app shows of their card. Reads the window live; the card itself is the stored one. */
export async function memberTierView(db: Queryable, member: Pick<MemberRow, "id" | "created_at">, now: Date, given?: TierConfig): Promise<MemberTierView> {
  const config = given ?? (await currentTierConfig(db));
  const today = businessDate(now);
  const from = tierWindowStart(today, config.windowDays);
  const [held, activity, series] = await Promise.all([heldTier(db, member), tierActivity(db, member.id, from, today), tierSeries(db, member.id, today)]);
  const rule = tierRule(config, held.tier);
  const above = nextTier(held.tier);
  const nextRule = above ? tierRule(config, above) : null;
  return {
    current: held.tier,
    since: held.since.toISOString(),
    graceUntil: held.graceUntil,
    qualified: qualifiedTier(activity, config),
    multiplierPermille: rule.multiplierPermille,
    window: { days: config.windowDays, from, to: today },
    activity,
    next: nextRule
      ? { tier: nextRule.tier, minVisits: nextRule.minVisits, minSpendCop: nextRule.minSpendCop, minStores: nextRule.minStores, multiplierPermille: nextRule.multiplierPermille }
      : null,
    keep: { minVisits: rule.minVisits, minSpendCop: rule.minSpendCop, minStores: rule.minStores },
    series,
    graceDays: config.graceDays,
  };
}

/**
 * The perks as a member holding `held` may see them: a secret perk of a card above theirs is sent
 * locked, without its title and text (the server never sends them, so no screen can show them).
 */
export function perksFor(perks: readonly TierPerk[], tier: Tier, held: Tier): TierPerkView[] {
  const reached = tierRank(held) >= tierRank(tier);
  return perks.map((perk) =>
    perk.secret && !reached
      ? { icon: "surprise", title: null, body: null, secret: true, locked: true }
      : { icon: perk.icon, title: perk.title, body: perk.body, secret: perk.secret, locked: false },
  );
}

export function tierLevelViews(config: TierRules, held: Tier): TierLevelView[] {
  return config.levels.map((level) => ({
    tier: level.tier,
    minVisits: level.minVisits,
    minSpendCop: level.minSpendCop,
    minStores: level.minStores,
    multiplierPermille: level.multiplierPermille,
    perks: perksFor(level.perks, level.tier, held),
  }));
}

export async function meTier(db: Queryable, member: Pick<MemberRow, "id" | "created_at">, now: Date): Promise<MeTierResponse> {
  const config = await currentTierConfig(db);
  const tier = await memberTierView(db, member, now, config);
  return { tier, levels: tierLevelViews(config, tier.current), windowDays: config.windowDays, graceDays: config.graceDays, configVersion: config.version };
}
