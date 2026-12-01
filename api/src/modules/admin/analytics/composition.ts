import { sql } from "kysely";

import { GENDERS, VERIFICATION_LEVELS, type AdminCompositionResponse, type Gender, type TasteQuestion } from "@/src/contract/api";
import { LEVELS, TIERS, levelHeld, type Level, type StampFamily, type Tier } from "@/src/data/rules";

import type { Queryable } from "../../../db/tx";
import { programStart, resolveRange, suppressAge, suppressGender, suppressTastes } from "../../../domain/analytics";
import { BUSINESS_TZ, businessDate } from "../../../lib/time";
import type { AdminRoutes } from "../shared";
import { analyticsAnswer, asOfQuery, assertStoreExists, endOf, scopeOf } from "./common";

/**
 * `GET /admin/analytics/members`: who the members are (the strip above Clientes, and Demografía).
 * Names nobody, so it writes no audit row. `scope.from` equals `scope.to`.
 *
 * Every count is of live (not deleted) non-test members created on or before `to`, by home store
 * when a store is chosen. The level is the one held now (`levelHeld`). The funnel and
 * `redeemedAmongPurchased` count visit days and delivered (not voided) redemptions up to `to`.
 *
 * DEMOGRAPHICS are whole programme and NOW, whatever `to` and `storeId` say: a count that moved with
 * either could be subtracted from another and give away one person's answer. For the same reason
 * they count every live account, test or not (30-Nov review, S3): an admin toggling one member's
 * test mark must not move a cell. They leave the server only through `suppressGender` / `suppressAge`. They are computed with the question off too (the
 * answers given before it was switched off still exist); `enabled` says whether it is on.
 */

async function levels(db: Queryable, asOf: string, storeId: string | null, now: Date): Promise<Record<Level, number>> {
  const scoped = (column: "m.id") =>
    sql<boolean>`${sql.ref(column)} IN (SELECT m.id FROM members m WHERE m.is_test = false AND m.status <> 'deleted'
      AND timezone(${BUSINESS_TZ}, m.created_at)::date <= ${asOf}::date
      ${storeId === null ? sql`` : sql`AND m.home_store_id = ${storeId}`})`;
  const members = await db.selectFrom("members as m").select(["m.id", "m.last_purchase_at"]).where(scoped("m.id")).execute();
  const stamps = await db
    .selectFrom("stamps as s")
    .innerJoin("members as m", "m.id", "s.member_id")
    .select(["s.member_id", "s.family"])
    .where("s.revoked_at", "is", null)
    .where(scoped("m.id"))
    .execute();
  const byMember = new Map<string, { family: StampFamily }[]>();
  for (const stamp of stamps) {
    const list = byMember.get(stamp.member_id);
    if (list) list.push({ family: stamp.family });
    else byMember.set(stamp.member_id, [{ family: stamp.family }]);
  }
  const counts = Object.fromEntries(LEVELS.map((level) => [level, 0])) as Record<Level, number>;
  for (const member of members) {
    counts[levelHeld(byMember.get(member.id) ?? [], member.last_purchase_at ? member.last_purchase_at.toISOString() : undefined, now)] += 1;
  }
  return counts;
}

/** Schema 7: the cards held now, same members as `levels`. */
async function tiers(db: Queryable, asOf: string, storeId: string | null): Promise<Record<Tier, number>> {
  const rows = await db
    .selectFrom("member_tiers as t")
    .innerJoin("members as m", "m.id", "t.member_id")
    .select(["t.tier", sql<number>`count(*)::int`.as("n")])
    .where("m.is_test", "=", false)
    .where("m.status", "<>", "deleted")
    .where(sql<boolean>`timezone(${BUSINESS_TZ}, m.created_at)::date <= ${asOf}::date`)
    .$if(storeId !== null, (query) => query.where("m.home_store_id", "=", storeId))
    .groupBy("t.tier")
    .execute();
  const counts = Object.fromEntries(TIERS.map((tier) => [tier, 0])) as Record<Tier, number>;
  for (const row of rows) counts[row.tier] = row.n;
  return counts;
}

export function registerCompositionRoute(routes: AdminRoutes): void {
  routes.handle("admin.composition", { query: asOfQuery }, async ({ query, ctx, now, request }) => {
    const resolved = resolveRange({ ...(query.to === undefined ? {} : { to: query.to }), ...(query.storeId === undefined ? {} : { storeId: query.storeId }) }, now, 1);
    const { to, storeId } = resolved;
    const enabled = await ctx.flags.get("profile_details");
    const tastesOn = await ctx.flags.get("taste_questions");

    return analyticsAnswer(ctx.db, request, "composition", async (trx): Promise<AdminCompositionResponse> => {
      await assertStoreExists(trx, storeId);
      const start = await programStart(trx);
      const scope = scopeOf({ from: to, to, storeId }, start, now);

      // one pass over the accounts in scope: status, verification, home store, funnel, coverage
      const accounts = await sql<{
        home_store_id: string | null;
        verification_level: number;
        status: "active" | "suspended";
        members: string;
        purchased: string;
        repeated: string;
        redeemed: string;
        phone: string;
        email: string;
        personalisation: string;
        marketing: string;
      }>`
        SELECT m.home_store_id, m.verification_level, m.status,
               count(*) AS members,
               count(*) FILTER (WHERE v.days >= 1) AS purchased,
               count(*) FILTER (WHERE v.days >= 2) AS repeated,
               count(*) FILTER (WHERE v.days >= 1 AND EXISTS (
                 SELECT 1 FROM redemptions r WHERE r.member_id = m.id AND r.status = 'consumed'
                    AND r.voided_at IS NULL AND r.consumed_at < ${endOf(to)})) AS redeemed,
               count(*) FILTER (WHERE EXISTS (SELECT 1 FROM member_contacts c WHERE c.member_id = m.id AND c.kind = 'phone' AND c.removed_at IS NULL)) AS phone,
               count(*) FILTER (WHERE EXISTS (SELECT 1 FROM member_contacts c WHERE c.member_id = m.id AND c.kind = 'email' AND c.removed_at IS NULL)) AS email,
               count(*) FILTER (WHERE EXISTS (SELECT 1 FROM member_consents_current k WHERE k.member_id = m.id
                 AND k.purpose = 'personalisation' AND k.granted)) AS personalisation,
               count(*) FILTER (WHERE EXISTS (SELECT 1 FROM member_consents_current k WHERE k.member_id = m.id
                 AND k.purpose IN ('marketing_whatsapp', 'marketing_email', 'marketing_sms') AND k.granted)) AS marketing
          FROM members m
          LEFT JOIN (SELECT member_id, count(*) AS days FROM analytics_visit_days
                      WHERE business_date <= ${to}::date GROUP BY member_id) v ON v.member_id = m.id
         WHERE m.is_test = false AND m.status <> 'deleted'
           AND timezone(${BUSINESS_TZ}, m.created_at)::date <= ${to}::date
           ${storeId === null ? sql`` : sql`AND m.home_store_id = ${storeId}`}
         GROUP BY m.home_store_id, m.verification_level, m.status
      `.execute(trx);

      let members = 0;
      const funnel = { registered: 0, purchased: 0, repeated: 0 };
      let redeemed = 0;
      const coverage = { phone: 0, email: 0, personalisation: 0, marketingAny: 0 };
      const byStatus = { active: 0, suspended: 0 };
      const byVerification = new Map<number, number>(VERIFICATION_LEVELS.map((level) => [level, 0]));
      const byHomeStore = new Map<string | null, number>();
      for (const row of accounts.rows) {
        const n = Number(row.members);
        members += n;
        funnel.registered += n;
        funnel.purchased += Number(row.purchased);
        funnel.repeated += Number(row.repeated);
        redeemed += Number(row.redeemed);
        coverage.phone += Number(row.phone);
        coverage.email += Number(row.email);
        coverage.personalisation += Number(row.personalisation);
        coverage.marketingAny += Number(row.marketing);
        byStatus[row.status] += n;
        byVerification.set(row.verification_level, (byVerification.get(row.verification_level) ?? 0) + n);
        byHomeStore.set(row.home_store_id, (byHomeStore.get(row.home_store_id) ?? 0) + n);
      }

      const stores = await trx.selectFrom("stores").select(["id", "sort_order"]).orderBy("sort_order").orderBy("id").execute();
      const order = new Map<string | null, number>(stores.map((store, index) => [store.id, index]));
      const homeStores = [...byHomeStore.entries()]
        .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b)))
        .map(([id, count]) => ({ storeId: id, members: count }));

      // demographics: whole programme, now, test accounts included (the test mark is a knob an admin turns)
      const live = await sql<{ members: string }>`SELECT count(*) AS members FROM members WHERE status <> 'deleted'`.execute(trx);
      const of = Number(live.rows[0]?.members ?? 0);
      const genders = await sql<{ gender: Gender; members: string }>`
        SELECT gender, count(*) AS members FROM members
         WHERE status <> 'deleted' AND gender IS NOT NULL GROUP BY gender
      `.execute(trx);
      const genderCounts = Object.fromEntries(GENDERS.map((gender) => [gender, 0])) as Record<Gender, number>;
      for (const row of genders.rows) genderCounts[row.gender] = Number(row.members);
      const years = await sql<{ year: number; members: string }>`
        SELECT birth_year AS year, count(*) AS members FROM members
         WHERE status <> 'deleted' AND birth_year IS NOT NULL GROUP BY birth_year
      `.execute(trx);
      const thisYear = Number(businessDate(now, BUSINESS_TZ).slice(0, 4));

      // tastes (schema 5): whole programme, now, every live account, like the demographics; added up only
      const tasteMembers = await sql<{ members: string }>`
        SELECT count(DISTINCT t.member_id) AS members FROM taste_answers t JOIN members m ON m.id = t.member_id WHERE m.status <> 'deleted'
      `.execute(trx);
      const tasteRespondents = await sql<{ question: TasteQuestion; members: string }>`
        SELECT t.question, count(DISTINCT t.member_id) AS members FROM taste_answers t JOIN members m ON m.id = t.member_id
         WHERE m.status <> 'deleted' GROUP BY t.question
      `.execute(trx);
      const tasteCounts = await sql<{ question: TasteQuestion; answer: string; members: string }>`
        SELECT t.question, t.answer, count(*) AS members FROM taste_answers t JOIN members m ON m.id = t.member_id
         WHERE m.status <> 'deleted' GROUP BY t.question, t.answer
      `.execute(trx);

      return {
        scope,
        members,
        byLevel: await levels(trx, to, storeId, now),
        byTier: await tiers(trx, to, storeId),
        byVerification: [...byVerification.entries()].map(([level, count]) => ({ level: level as (typeof VERIFICATION_LEVELS)[number], members: count })),
        byHomeStore: homeStores,
        byStatus,
        funnel,
        redeemedAmongPurchased: { numerator: redeemed, denominator: funnel.purchased },
        coverage,
        demographics: {
          enabled,
          gender: suppressGender(genderCounts, of),
          age: suppressAge(
            years.rows.map((row) => ({ year: Number(row.year), members: Number(row.members) })),
            of,
            thisYear,
          ),
        },
        tastes: suppressTastes({
          enabled: tastesOn,
          members: Number(tasteMembers.rows[0]?.members ?? 0),
          respondents: Object.fromEntries(tasteRespondents.rows.map((row) => [row.question, Number(row.members)])),
          counts: tasteCounts.rows.map((row) => ({ question: row.question, answer: row.answer, members: Number(row.members) })),
        }),
      };
    });
  });
}
