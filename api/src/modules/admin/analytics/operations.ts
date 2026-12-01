import { sql } from "kysely";

import type { AdminOperationsResponse, StaffOpsFlag, StaffOpsRow, StaffRole } from "@/src/contract/api";
import {
  CONCENTRATION_MIN_PURCHASES,
  CONCENTRATION_SHARE,
  OPS_KEYBOARD_REDEMPTIONS,
  OPS_MANY_VOIDS,
  OPS_UNFOLLOWED_SEARCHES,
  SEARCH_FOLLOW_UP_MINUTES,
} from "@/src/data/rules";

import { programStart, resolveRange } from "../../../domain/analytics";
import { counterName } from "../../../domain/views";
import { audit } from "../../../lib/audit";
import { BUSINESS_TZ, endOfBusinessDate, startOfBusinessDate } from "../../../lib/time";
import { loadRepeatPairs } from "../summary";
import { auditOrigin, type AdminRoutes } from "../shared";
import { analyticsAnswer, assertStoreExists, DEFAULT_RANGE_DAYS, rangeQuery, scopeOf } from "./common";

/**
 * `GET /admin/analytics/operations`: Operación, per staff member. It names people (staff, and a
 * member's first name in the concentration list), so every view writes
 * `admin.operations_viewed { from, to, storeId }` after the answer is computed.
 *
 * Per staff member, in the range (with a store: what happened at that store):
 *   purchases, amountCop, byQr, byCedula  posted purchases they registered (business date)
 *   reversals                             purchases they registered that were reversed
 *   redemptionsDelivered (AtCounter, ByKeyboard)  rewards they handed over that stand
 *   voids                                 redemptions they voided (date of the void)
 *   typedSearches, searchesWithoutFollowUp, idSeen, passwordResets   their audit rows
 * The rows: every active cashier and lead (of that store, when one is chosen), and anybody else
 * with something in the range. `adjustments` are the admin's and have no store: whole programme.
 */

type StaffCounts = Omit<StaffOpsRow, "staff" | "role" | "hasCedula" | "flags">;

const emptyCounts = (): StaffCounts => ({
  purchases: 0,
  amountCop: 0,
  byQr: 0,
  byCedula: 0,
  reversals: 0,
  redemptionsDelivered: 0,
  redemptionsAtCounter: 0,
  redemptionsByKeyboard: 0,
  voids: 0,
  typedSearches: 0,
  searchesWithoutFollowUp: 0,
  idSeen: 0,
  passwordResets: 0,
});

export function registerOperationsRoute(routes: AdminRoutes): void {
  routes.handle("admin.operations", { query: rangeQuery }, async ({ staff, query, ctx, now, request }) => {
    const range = resolveRange(query, now, DEFAULT_RANGE_DAYS);
    const { storeId, from, to } = range;
    const startAt = startOfBusinessDate(from, BUSINESS_TZ);
    const endAt = endOfBusinessDate(to, BUSINESS_TZ);
    /** `AND <column> = storeId` when a store is chosen. */
    const atStore = (column: string) => (storeId === null ? sql`` : sql`AND ${sql.ref(column)} = ${storeId}`);

    const answer = await analyticsAnswer(ctx.db, request, "operations", async (trx): Promise<AdminOperationsResponse> => {
      await assertStoreExists(trx, storeId);
      const start = await programStart(trx);
      const scope = scopeOf(range, start, now);
      const counts = new Map<string, StaffCounts>();
      const countsOf = (id: string): StaffCounts => {
        let entry = counts.get(id);
        if (!entry) {
          entry = emptyCounts();
          counts.set(id, entry);
        }
        return entry;
      };

      const purchases = await sql<{ staff_id: string; purchases: string; amount: string; by_qr: string; by_cedula: string; reversals: string }>`
        SELECT p.staff_id,
               count(*) FILTER (WHERE p.status = 'posted') AS purchases,
               coalesce(sum(p.amount_cop) FILTER (WHERE p.status = 'posted'), 0) AS amount,
               count(*) FILTER (WHERE p.status = 'posted' AND p.identified_by = 'qr') AS by_qr,
               count(*) FILTER (WHERE p.status = 'posted' AND p.identified_by = 'cedula') AS by_cedula,
               count(*) FILTER (WHERE p.status = 'reversed') AS reversals
          FROM purchases p JOIN members m ON m.id = p.member_id
         WHERE m.is_test = false AND p.business_date BETWEEN ${from}::date AND ${to}::date
           ${atStore("p.store_id")}
         GROUP BY p.staff_id
      `.execute(trx);
      for (const row of purchases.rows) {
        const c = countsOf(row.staff_id);
        c.purchases = Number(row.purchases);
        c.amountCop = Number(row.amount);
        c.byQr = Number(row.by_qr);
        c.byCedula = Number(row.by_cedula);
        c.reversals = Number(row.reversals);
      }

      const handovers = await sql<{ staff_id: string; delivered: string; at_counter: string; by_keyboard: string }>`
        SELECT r.consumed_by AS staff_id,
               count(*) AS delivered,
               count(*) FILTER (WHERE r.initiated_by = 'counter') AS at_counter,
               count(*) FILTER (WHERE r.presence_input = 'keyboard') AS by_keyboard
          FROM redemptions r JOIN members m ON m.id = r.member_id
         WHERE m.is_test = false AND r.status = 'consumed' AND r.voided_at IS NULL AND r.consumed_by IS NOT NULL
           AND r.consumed_at >= ${startAt} AND r.consumed_at < ${endAt}
           ${atStore("r.consumed_store_id")}
         GROUP BY r.consumed_by
      `.execute(trx);
      for (const row of handovers.rows) {
        const c = countsOf(row.staff_id);
        c.redemptionsDelivered = Number(row.delivered);
        c.redemptionsAtCounter = Number(row.at_counter);
        c.redemptionsByKeyboard = Number(row.by_keyboard);
      }

      const voids = await sql<{ staff_id: string; voids: string }>`
        SELECT r.voided_by AS staff_id, count(*) AS voids
          FROM redemptions r JOIN members m ON m.id = r.member_id
         WHERE m.is_test = false AND r.voided_by IS NOT NULL
           AND r.voided_at >= ${startAt} AND r.voided_at < ${endAt}
           ${atStore("r.consumed_store_id")}
         GROUP BY r.voided_by
      `.execute(trx);
      for (const row of voids.rows) countsOf(row.staff_id).voids = Number(row.voids);

      // what the audit log says each person did at the counter
      const actions = await sql<{ staff_id: string; searches: string; unfollowed: string; id_seen: string; resets: string }>`
        SELECT s.actor_id AS staff_id,
               count(*) FILTER (WHERE s.action = 'counter.member_searched') AS searches,
               count(*) FILTER (WHERE s.action = 'counter.member_searched'
                 AND jsonb_typeof(s.details -> 'memberIds') = 'array' AND jsonb_array_length(s.details -> 'memberIds') > 0
                 AND NOT EXISTS (
                   SELECT 1 FROM audit_log f
                    WHERE f.actor_id = s.actor_id AND f.action = 'counter.member_resolved'
                      AND f.at >= s.at AND f.at <= s.at + make_interval(mins => ${SEARCH_FOLLOW_UP_MINUTES}::int)
                      AND f.target_id IS NOT NULL AND s.details -> 'memberIds' @> to_jsonb(f.target_id))) AS unfollowed,
               count(*) FILTER (WHERE s.action = 'member.id_seen') AS id_seen,
               count(*) FILTER (WHERE s.action = 'member.password_reset_issued') AS resets
          FROM audit_log s
         WHERE s.actor_type = 'staff' AND s.actor_id IS NOT NULL
           AND s.action IN ('counter.member_searched', 'member.id_seen', 'member.password_reset_issued')
           AND s.at >= ${startAt} AND s.at < ${endAt}
           ${atStore("s.store_id")}
         GROUP BY s.actor_id
      `.execute(trx);
      for (const row of actions.rows) {
        const c = countsOf(row.staff_id);
        c.typedSearches = Number(row.searches);
        c.searchesWithoutFollowUp = Number(row.unfollowed);
        c.idSeen = Number(row.id_seen);
        c.passwordResets = Number(row.resets);
      }

      const repeatPairs = await loadRepeatPairs(trx, { from, to, storeId });

      // one cashier registered 80% or more of a member's purchases (5 or more)
      const concentrated = await sql<{ staff_id: string; member_id: string; member_name: string | null; by_staff: string; total: string; redemptions: string }>`
        WITH pairs AS (
          SELECT p.member_id, p.staff_id, count(*) AS by_staff,
                 sum(count(*)) OVER (PARTITION BY p.member_id) AS total
            FROM purchases p JOIN members m ON m.id = p.member_id
           WHERE m.is_test = false AND p.status = 'posted' AND p.business_date BETWEEN ${from}::date AND ${to}::date
             ${atStore("p.store_id")}
           GROUP BY p.member_id, p.staff_id)
        SELECT pairs.staff_id, pairs.member_id, m.name AS member_name, pairs.by_staff, pairs.total,
               (SELECT count(*) FROM redemptions r
                 WHERE r.member_id = pairs.member_id AND r.consumed_by = pairs.staff_id AND r.status = 'consumed'
                   AND r.voided_at IS NULL AND r.consumed_at >= ${startAt} AND r.consumed_at < ${endAt}) AS redemptions
          FROM pairs JOIN members m ON m.id = pairs.member_id
         WHERE pairs.total >= ${CONCENTRATION_MIN_PURCHASES}::int AND pairs.by_staff >= ${CONCENTRATION_SHARE}::float8 * pairs.total
         ORDER BY pairs.by_staff DESC, pairs.total DESC, pairs.member_id
      `.execute(trx);

      const adjustments = await sql<{ n: string; net: string }>`
        SELECT count(*) AS n, coalesce(sum(l.delta), 0) AS net
          FROM cereza_ledger l JOIN members m ON m.id = l.member_id
         WHERE m.is_test = false AND l.kind = 'adjustment' AND l.created_at >= ${startAt} AND l.created_at < ${endAt}
      `.execute(trx);

      // what members owe because reversals came up short, now, whole programme
      const owing = await sql<{ members: string; cerezas: string }>`
        SELECT count(*) AS members, coalesce(sum(m.debt), 0) AS cerezas
          FROM members m WHERE m.is_test = false AND m.status <> 'deleted' AND m.debt > 0
      `.execute(trx);

      // who gets a row: active cashiers and leads (of the store), and anybody with something to show
      let roster = trx
        .selectFrom("staff_users as s")
        .select(["s.id", "s.name", "s.role", sql<boolean>`s.cedula_hmac IS NOT NULL`.as("has_cedula")])
        .where((eb) => {
          const active = eb.and([
            eb("s.active", "=", true),
            eb("s.role", "in", ["cashier", "store_lead"]),
            ...(storeId === null ? [] : [eb.exists(eb.selectFrom("staff_stores as ss").select("ss.staff_id").whereRef("ss.staff_id", "=", "s.id").where("ss.store_id", "=", storeId))]),
          ]);
          const named = [...counts.keys(), ...repeatPairs.map((pair) => pair.staff.id), ...concentrated.rows.map((row) => row.staff_id)];
          return named.length > 0 ? eb.or([active, eb("s.id", "in", named)]) : active;
        });
      roster = roster.orderBy("s.name").orderBy("s.id");
      const people = await roster.execute();

      const inRepeat = new Set(repeatPairs.map((pair) => pair.staff.id));
      const inConcentration = new Set(concentrated.rows.map((row) => row.staff_id));
      const byStaff: StaffOpsRow[] = people.map((person) => {
        const c = counts.get(person.id) ?? emptyCounts();
        const role = person.role as StaffRole;
        const flags: StaffOpsFlag[] = [];
        if (inRepeat.has(person.id)) flags.push("repeat_member");
        if (inConcentration.has(person.id)) flags.push("single_cashier_member");
        if (c.voids >= OPS_MANY_VOIDS) flags.push("many_voids");
        if (c.searchesWithoutFollowUp >= OPS_UNFOLLOWED_SEARCHES && c.searchesWithoutFollowUp * 2 >= c.typedSearches) flags.push("searches_without_follow_up");
        if (c.redemptionsByKeyboard >= OPS_KEYBOARD_REDEMPTIONS) flags.push("keyboard_redemptions");
        if ((role === "cashier" || role === "store_lead") && !person.has_cedula) flags.push("no_cedula_on_file");
        return { staff: { id: person.id, name: person.name }, role, hasCedula: person.has_cedula, ...c, flags };
      });
      const names = new Map(people.map((person) => [person.id, person.name]));

      return {
        scope,
        byStaff,
        repeatPairs,
        concentration: concentrated.rows.map((row) => ({
          staff: { id: row.staff_id, name: names.get(row.staff_id) ?? "" },
          memberId: row.member_id,
          memberFirstName: counterName(row.member_name).firstName,
          purchasesByStaff: Number(row.by_staff),
          purchasesTotal: Number(row.total),
          redemptionsByStaff: Number(row.redemptions),
        })),
        adjustments: { count: Number(adjustments.rows[0]?.n ?? 0), netCerezas: Number(adjustments.rows[0]?.net ?? 0) },
        outstandingDebt: { members: Number(owing.rows[0]?.members ?? 0), cerezas: Number(owing.rows[0]?.cerezas ?? 0) },
      };
    });

    await audit(ctx.db, {
      ...auditOrigin(staff, request),
      action: "admin.operations_viewed",
      storeId,
      details: { from, to, storeId },
    });
    return answer;
  });
}
