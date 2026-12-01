import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

import type { AdminTierConfigResponse, AdminTierOverviewResponse, TierMemberRow } from "@/src/contract/api";
import {
  TIERS,
  TIER_NEAR_SHARE,
  TIER_NOTE_MAX,
  TIER_PERK_BODY_MAX,
  TIER_PERK_ICONS,
  TIER_PERK_TITLE_MAX,
  TIER_PERKS_MAX,
  checkTierRules,
  nextTier,
  tierCloseness,
  tierRule,
  tierWindowStart,
  type Tier,
  type TierActivity,
  type TierRules,
} from "@/src/data/rules";

import { withSavepoint, withTransaction, type Queryable } from "../../db/tx";
import { currentTierConfig, meTier, tierActivities, tierConfigAuthors, tierConfigView } from "../../domain/tiers";
import { requestOrigin } from "../../http/auth";
import { moduleRoutes, type Handler } from "../../http/route";
import { audit, looksLikeCedula } from "../../lib/audit";
import { maskCedula } from "../../lib/cedula";
import { apiError, isUniqueViolation } from "../../lib/errors";
import { businessDate } from "../../lib/time";

/**
 * The cards (schema 7): the member's «Tu tarjeta», and the panel's Gestión → Tarjetas and the
 * lists of Clientes. The rules live in `src/data/rules.ts`, the evaluation in `domain/tiers.ts`.
 */

/** How many members each list of the panel shows. */
const LIST_MAX = 50;

const tierEnum = z.enum(TIERS as unknown as [Tier, ...Tier[]]);

const perk = z.strictObject({
  icon: z.enum(TIER_PERK_ICONS),
  title: z.string().max(TIER_PERK_TITLE_MAX * 2),
  body: z.string().max(TIER_PERK_BODY_MAX * 2),
  secret: z.boolean(),
});

const level = z.strictObject({
  tier: tierEnum,
  minVisits: z.number().int(),
  minSpendCop: z.number().int(),
  minStores: z.number().int(),
  multiplierPermille: z.number().int(),
  perks: z.array(perk).max(TIER_PERKS_MAX * 2),
});

const setBody = z.strictObject({
  windowDays: z.number().int(),
  graceDays: z.number().int(),
  levels: z.array(level).max(TIERS.length * 2),
  note: z.string().max(TIER_NOTE_MAX * 2),
  proposal: z.boolean().optional(),
});

async function configAnswer(db: Queryable): Promise<AdminTierConfigResponse> {
  const config = await currentTierConfig(db);
  const versions = await db.selectFrom("tier_configs").selectAll().orderBy("version", "desc").limit(20).execute();
  const authors = await tierConfigAuthors(db, [config.createdBy, ...versions.map((row) => row.created_by)]);
  return {
    config: tierConfigView(config, authors),
    versions: versions.map((row) => ({
      version: row.version,
      note: row.note,
      proposal: row.proposal,
      createdAt: row.created_at.toISOString(),
      createdBy: row.created_by ? (authors.get(row.created_by) ?? { id: row.created_by, name: "" }) : null,
    })),
  };
}

/** `GET /me/tier` */
const mine: Handler<"tiers.mine"> = async ({ member, ctx, now }) => {
  const row = await ctx.db.selectFrom("members").select(["id", "created_at"]).where("id", "=", member.id).executeTakeFirstOrThrow();
  return meTier(ctx.db, row, now);
};

/** `GET /admin/tiers`: names nobody but the admins who changed it; no audit row. */
const config: Handler<"tiers.config"> = async ({ ctx }) => configAnswer(ctx.db);

/**
 * `PUT /admin/tiers`: a new version of the whole set. Refused, with every field that is wrong, when
 * the thresholds do not strictly increase from Plata to Negra (`not_increasing`), a number is out
 * of its bounds, or a perk has no title. Two admins saving at once: the second gets `409 conflict`
 * and reloads. Members are evaluated against it by the next run of the daily evaluation (minutes).
 */
const setConfig: Handler<"tiers.setConfig"> = async ({ staff, body, ctx, now, request }) => {
  const note = body.note.replace(/\s+/g, " ").trim();
  const fields: Record<string, string> = {};
  if (note.length < 3) fields.note = note.length === 0 ? "required" : "too_short";
  else if (note.length > TIER_NOTE_MAX) fields.note = "too_long";
  else if (looksLikeCedula(note)) fields.note = "invalid";
  const rules: TierRules = {
    windowDays: body.windowDays,
    graceDays: body.graceDays,
    levels: body.levels.map((item) => ({
      ...item,
      perks: item.perks.map((p) => ({ icon: p.icon, title: p.title.replace(/\s+/g, " ").trim(), body: p.body.replace(/\s+/g, " ").trim(), secret: p.secret })),
    })),
  };
  for (const issue of checkTierRules(rules)) fields[issue.path] = issue.issue;
  if (Object.keys(fields).length > 0) throw apiError("validation_failed", { fields });

  const previous = await currentTierConfig(ctx.db);
  const version = previous.version + 1;
  await withTransaction(ctx.db, async (trx) => {
    try {
      await withSavepoint(trx, () =>
        trx
          .insertInto("tier_configs")
          .values({ version, window_days: rules.windowDays, grace_days: rules.graceDays, proposal: body.proposal ?? false, note, created_by: staff.id, created_at: now })
          .execute(),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw apiError("conflict", { message: "Another admin saved the cards a moment ago; reload and try again." });
      throw error;
    }
    await trx
      .insertInto("tier_config_levels")
      .values(
        rules.levels.map((item) => ({
          version,
          tier: item.tier,
          min_visits: item.minVisits,
          min_spend_cop: item.minSpendCop,
          min_stores: item.minStores,
          multiplier_permille: item.multiplierPermille,
          perks: JSON.stringify(item.perks),
        })),
      )
      .execute();
    await audit(trx, {
      action: "tier.config_changed",
      actor: { type: "staff", id: staff.id, role: staff.role },
      target: { type: "tier_config", id: String(version) },
      ...requestOrigin(request),
      at: now,
      details: {
        version,
        previousVersion: previous.version,
        proposal: body.proposal ?? false,
        reason: note,
        windowDays: rules.windowDays,
        graceDays: rules.graceDays,
        thresholds: rules.levels.map((item) => ({ tier: item.tier, minVisits: item.minVisits, minSpendCop: item.minSpendCop, minStores: item.minStores, multiplierPermille: item.multiplierPermille, perks: item.perks.length })),
      },
    });
  });
  return configAnswer(ctx.db);
};

/**
 * `GET /admin/tiers/overview`: the cards held now by live non-test members (test accounts behave
 * the same but stay out of the numbers), «Cerca de subir» (every condition of the next card at
 * `TIER_NEAR_SHARE` or more of it, best first) and «En riesgo de bajar» (in grace, soonest first).
 * The two lists name members (test ones too, marked): audited.
 */
const overview: Handler<"tiers.overview"> = async ({ staff, ctx, now, request }) => {
  const rules = await currentTierConfig(ctx.db);
  const today = businessDate(now);
  const from = tierWindowStart(today, rules.windowDays);
  const [states, activities] = await Promise.all([
    ctx.db
      .selectFrom("member_tiers as t")
      .innerJoin("members as m", "m.id", "t.member_id")
      .select(["m.id", "m.name", "m.cedula_last4", "m.is_test", "t.tier", "t.grace_until"])
      .where("m.status", "<>", "deleted")
      .execute(),
    tierActivities(ctx.db, from, today),
  ]);

  const byTier = Object.fromEntries(TIERS.map((tier) => [tier, 0])) as Record<Tier, number>;
  let members = 0;
  const near: TierMemberRow[] = [];
  const atRisk: TierMemberRow[] = [];
  const empty: TierActivity = { visits: 0, spendCop: 0, stores: 0 };
  for (const state of states) {
    if (!state.is_test) {
      byTier[state.tier] += 1;
      members += 1;
    }
    const activity = activities.get(state.id) ?? empty;
    const row = (extra: Pick<TierMemberRow, "target" | "closeness" | "graceUntil">): TierMemberRow => ({
      id: state.id,
      name: state.name ?? "",
      cedulaMasked: maskCedula(state.cedula_last4),
      tier: state.tier,
      activity,
      isTest: state.is_test,
      ...extra,
    });
    if (state.grace_until !== null) atRisk.push(row({ target: null, closeness: null, graceUntil: state.grace_until }));
    const above = nextTier(state.tier);
    if (above) {
      const closeness = tierCloseness(activity, tierRule(rules, above));
      if (closeness >= TIER_NEAR_SHARE) near.push(row({ target: above, closeness: Math.round(closeness * 1000) / 1000, graceUntil: null }));
    }
  }
  near.sort((a, b) => (b.closeness ?? 0) - (a.closeness ?? 0) || b.activity.spendCop - a.activity.spendCop);
  atRisk.sort((a, b) => (a.graceUntil ?? "").localeCompare(b.graceUntil ?? ""));
  const answer: AdminTierOverviewResponse = {
    asOf: today,
    configVersion: rules.version,
    members,
    byTier,
    near: near.slice(0, LIST_MAX),
    atRisk: atRisk.slice(0, LIST_MAX),
  };
  await audit(ctx.db, {
    action: "admin.tiers_viewed",
    actor: { type: "staff", id: staff.id, role: staff.role },
    ...requestOrigin(request),
    at: now,
    details: { near: answer.near.length, atRisk: answer.atRisk.length, memberIds: [...answer.near, ...answer.atRisk].map((item) => item.id) },
  });
  return answer;
};

export const tiersModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "tiers");
  routes.handle("tiers.mine", {}, mine); // GET /me/tier
  routes.handle("tiers.config", {}, config); // GET /admin/tiers
  routes.handle("tiers.setConfig", { body: setBody }, setConfig); // PUT /admin/tiers
  routes.handle("tiers.overview", {}, overview); // GET /admin/tiers/overview
};

export default tiersModule;
