import { sql, type RawBuilder } from "kysely";

import {
  MEMBER_LIST_SORTS,
  type AdminMemberExportRequest,
  type AdminMemberListRequest,
  type AdminMemberListRow,
  type MemberListFilters,
  type MemberListSort,
  type RecencyBand,
  type VerificationLevel,
} from "@/src/contract/api";
import { MEMBER_EXPORT_MAX_ROWS, MEMBER_EXPORTS_PER_HOUR, RECENCY_BAND_DAYS, type Tier } from "@/src/data/rules";

import { withTransaction, type Queryable } from "../../db/tx";
import type { MemberRow } from "../../db/types";
import { ANALYTICS_STATEMENT_TIMEOUT, withAnalyticsSnapshot } from "../../domain/analytics";
import { nameWords } from "../../domain/members";
import { audit } from "../../lib/audit";
import { cedulaParts } from "../../lib/cedula";
import { toCsv } from "../../lib/csv";
import { apiError, pgCode } from "../../lib/errors";
import { BUSINESS_TZ, businessDate } from "../../lib/time";
import { DEFAULT_PAGE_SIZE, z, zCedulaInput, zIsoDate, zStoreId } from "../../lib/validate";
import { adminMemberRows, auditOrigin, requireReason, zReasonInput, type AdminRoutes } from "./shared";

/**
 * The whole member list of the panel (Clientes) and its CSV.
 *
 * One statement: `members` with three `LEFT JOIN LATERAL` aggregates (posted purchases and visit
 * days; delivered, not voided, redemptions; the ledger), the filters as `WHERE`. Deleted accounts
 * are never listed; test accounts only with `includeTest`. Keyset pages on `(sort key, id)`; the
 * cursor carries the sort and is refused with another one. `total` on the first page only.
 *
 * The level of a row is the one held now, folded in TypeScript by `adminMemberRows`. Contacts are
 * never returned, only whether there is a phone and an email; gender and birth year never appear.
 *
 * Both routes are POST so a name, a cedula or an email never travels in a URL, and both leave an
 * audit row that says how many rows and which filters were used, never a typed value.
 */

export const LIST_MAX_LIMIT = 200;
const CURSOR_MAX_LENGTH = 600;
const REDEMPTION_KINDS = sql`('redemption', 'redemption_release')`;
const RECENCY_BANDS = ["active", "at_risk", "dormant", "lost", "never"] as const satisfies readonly RecencyBand[];

const collapse = (value: string): string => value.replace(/\s+/g, " ").trim();

const zVerificationLevel = z.union([z.literal(0), z.literal(1), z.literal(2)]);

const filtersSchema: z.ZodType<MemberListFilters> = z.strictObject({
  q: z.string().max(200).optional(),
  cedula: zCedulaInput.optional(),
  email: z.string().max(254).optional(),
  homeStoreId: zStoreId.optional(),
  verificationLevels: z.array(zVerificationLevel).max(3).optional(),
  statuses: z.array(z.enum(["active", "suspended"])).max(2).optional(),
  activity: z.array(z.enum(RECENCY_BANDS)).max(5).optional(),
  joinedFrom: zIsoDate.optional(),
  joinedTo: zIsoDate.optional(),
  hasContact: z.boolean().optional(),
  hasRedeemed: z.boolean().optional(),
  minCerezas: z.number().int().min(0).max(100_000_000).optional(),
  includeTest: z.boolean().optional(),
});

const listBody: z.ZodType<AdminMemberListRequest> = z.strictObject({
  filters: filtersSchema.optional(),
  sort: z.enum(MEMBER_LIST_SORTS).optional(),
  limit: z.number().int().min(1).max(LIST_MAX_LIMIT).optional(),
  cursor: z.string().min(1).max(CURSOR_MAX_LENGTH).optional(),
});

const exportBody: z.ZodType<AdminMemberExportRequest> = z.strictObject({
  filters: filtersSchema.optional(),
  sort: z.enum(MEMBER_LIST_SORTS).optional(),
  reason: zReasonInput,
});

/* ------------------------------------------------------------------ */
/* Sorts                                                               */
/* ------------------------------------------------------------------ */

type SortDef = { key: RawBuilder<unknown>; type: RawBuilder<unknown>; desc: boolean };

const SORTS: Record<MemberListSort, SortDef> = {
  created_desc: { key: sql`m.created_at`, type: sql`timestamptz`, desc: true },
  created_asc: { key: sql`m.created_at`, type: sql`timestamptz`, desc: false },
  name_asc: { key: sql`coalesce(m.name_folded, '')`, type: sql`text`, desc: false },
  cerezas_desc: { key: sql`m.cerezas`, type: sql`integer`, desc: true },
  last_purchase_desc: { key: sql`coalesce(m.last_purchase_at, '-infinity'::timestamptz)`, type: sql`timestamptz`, desc: true },
  purchases_desc: { key: sql`p.purchases`, type: sql`bigint`, desc: true },
  amount_desc: { key: sql`p.amount`, type: sql`bigint`, desc: true },
  redeemed_desc: { key: sql`l.redeemed`, type: sql`bigint`, desc: true },
};

type Cursor = { sort: MemberListSort; key: string; id: string };

function invalidCursor() {
  return apiError("validation_failed", { fields: { cursor: "invalid" } });
}

function encodeListCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify([cursor.sort, cursor.key, cursor.id]), "utf8").toString("base64url");
}

/** The cursor is ours (base64url JSON `[sort, key, id]`), for this sort. Anything else is `400 { cursor: "invalid" }`. */
function decodeListCursor(raw: string | undefined, sort: MemberListSort): Cursor | null {
  if (raw === undefined) return null;
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) throw invalidCursor();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor();
  }
  if (!Array.isArray(parsed) || parsed.length !== 3) throw invalidCursor();
  const [cursorSort, key, id] = parsed as unknown[];
  if (cursorSort !== sort || typeof key !== "string" || key.length > 200 || typeof id !== "string") throw invalidCursor();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw invalidCursor();
  return { sort, key, id };
}

/* ------------------------------------------------------------------ */
/* Filters                                                             */
/* ------------------------------------------------------------------ */

type Search = { by: "name" | "document" | "contact" | "none" };

/** The filters as SQL conditions, after the checks the schema cannot make. */
function conditions(filters: MemberListFilters, cedulaKey: Buffer, today: string): { where: RawBuilder<unknown>[]; search: Search } {
  const where: RawBuilder<unknown>[] = [sql`m.status <> 'deleted'`];
  const named = [filters.q, filters.cedula, filters.email].filter((value) => value !== undefined).length;
  if (named > 1) throw apiError("validation_failed", { fields: { filters: "invalid" } });
  let search: Search = { by: "none" };

  if (filters.q !== undefined) {
    const q = collapse(filters.q);
    if (q.length < 2) throw apiError("validation_failed", { fields: { "filters.q": "too_short" } });
    // a number in the name box is somebody's document: refused, never searched
    if (/\d/.test(q)) throw apiError("validation_failed", { fields: { "filters.q": "invalid" } });
    const words = nameWords(q);
    // nothing left that is a letter (`%`, `_`, punctuation): it names nobody
    if (words.length === 0) where.push(sql`false`);
    for (const word of words) {
      // lbt_fold leaves only a-z, 0-9 and single spaces: nothing in it is a LIKE wildcard
      where.push(sql`(lbt_fold(${word}) <> '' AND m.name_folded LIKE '%' || lbt_fold(${word}) || '%')`);
    }
    search = { by: "name" };
  }
  if (filters.cedula !== undefined) {
    const { hmac } = cedulaParts(cedulaKey, filters.cedula, "filters.cedula");
    where.push(sql`m.cedula_hmac = ${hmac}`);
    search = { by: "document" };
  }
  if (filters.email !== undefined) {
    const email = filters.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw apiError("validation_failed", { fields: { "filters.email": "invalid" } });
    where.push(sql`EXISTS (SELECT 1 FROM member_contacts c WHERE c.member_id = m.id AND c.kind = 'email' AND c.removed_at IS NULL AND c.value = ${email})`);
    search = { by: "contact" };
  }
  if (!filters.includeTest) where.push(sql`m.is_test = false`);
  if (filters.homeStoreId !== undefined) where.push(sql`m.home_store_id = ${filters.homeStoreId}`);
  if (filters.verificationLevels && filters.verificationLevels.length > 0) {
    where.push(sql`m.verification_level IN (${sql.join(filters.verificationLevels)})`);
  }
  if (filters.statuses && filters.statuses.length > 0) where.push(sql`m.status IN (${sql.join(filters.statuses)})`);
  if (filters.activity && filters.activity.length > 0) where.push(sql`${activityOf(today)} IN (${sql.join(filters.activity)})`);
  if (filters.joinedFrom !== undefined && filters.joinedTo !== undefined && filters.joinedFrom > filters.joinedTo) {
    throw apiError("validation_failed", { fields: { "filters.joinedFrom": "out_of_range" } });
  }
  if (filters.joinedFrom !== undefined) where.push(sql`timezone(${BUSINESS_TZ}, m.created_at)::date >= ${filters.joinedFrom}::date`);
  if (filters.joinedTo !== undefined) where.push(sql`timezone(${BUSINESS_TZ}, m.created_at)::date <= ${filters.joinedTo}::date`);
  if (filters.hasContact !== undefined) {
    const live = sql`EXISTS (SELECT 1 FROM member_contacts c WHERE c.member_id = m.id AND c.removed_at IS NULL)`;
    where.push(filters.hasContact ? live : sql`NOT ${live}`);
  }
  if (filters.hasRedeemed !== undefined) where.push(filters.hasRedeemed ? sql`r.redemptions > 0` : sql`r.redemptions = 0`);
  if (filters.minCerezas !== undefined) where.push(sql`m.cerezas >= ${filters.minCerezas}::int`);
  return { where, search };
}

/** Days since the last visit day, as of `today`, in the bands of `RECENCY_BAND_DAYS`. */
function activityOf(today: string): RawBuilder<RecencyBand> {
  return sql<RecencyBand>`(CASE
    WHEN p.last_day IS NULL THEN 'never'
    WHEN ${today}::date - p.last_day <= ${RECENCY_BAND_DAYS.active}::int THEN 'active'
    WHEN ${today}::date - p.last_day <= ${RECENCY_BAND_DAYS.atRisk}::int THEN 'at_risk'
    WHEN ${today}::date - p.last_day <= ${RECENCY_BAND_DAYS.dormant}::int THEN 'dormant'
    ELSE 'lost' END)`;
}

const FROM = sql`
  members m
  LEFT JOIN LATERAL (
    SELECT count(*) AS purchases, coalesce(sum(p.amount_cop), 0)::bigint AS amount,
           count(DISTINCT p.business_date) AS visit_days, max(p.business_date) AS last_day
      FROM purchases p WHERE p.member_id = m.id AND p.status = 'posted') p ON true
  LEFT JOIN LATERAL (
    SELECT count(*) AS redemptions, coalesce(sum(r.value_cop), 0)::bigint AS value
      FROM redemptions r WHERE r.member_id = m.id AND r.status = 'consumed' AND r.voided_at IS NULL) r ON true
  LEFT JOIN LATERAL (
    SELECT coalesce(sum(l.delta) FILTER (WHERE l.kind NOT IN ${REDEMPTION_KINDS}), 0)::bigint AS earned,
           coalesce(-sum(l.delta) FILTER (WHERE l.kind IN ${REDEMPTION_KINDS}), 0)::bigint AS redeemed
      FROM cereza_ledger l WHERE l.member_id = m.id) l ON true`;

type ListedRow = MemberRow & {
  purchases: string;
  amount: string;
  visit_days: string;
  redemptions: string;
  value: string;
  earned: string;
  redeemed: string;
  has_phone: boolean;
  has_email: boolean;
  activity: RecencyBand;
  sort_key: string;
};

async function selectRows(db: Queryable, where: RawBuilder<unknown>[], sort: MemberListSort, today: string, after: Cursor | null, limit: number): Promise<ListedRow[]> {
  const def = SORTS[sort];
  const keyset = after
    ? def.desc
      ? sql`(${def.key}, m.id) < (${after.key}::${def.type}, ${after.id}::uuid)`
      : sql`(${def.key}, m.id) > (${after.key}::${def.type}, ${after.id}::uuid)`
    : null;
  const all = keyset ? [...where, keyset] : where;
  const direction = def.desc ? sql`DESC` : sql`ASC`;
  try {
    const result = await sql<ListedRow>`
      SELECT m.*, p.purchases, p.amount, p.visit_days, r.redemptions, r.value, l.earned, l.redeemed,
             EXISTS (SELECT 1 FROM member_contacts c WHERE c.member_id = m.id AND c.kind = 'phone' AND c.removed_at IS NULL) AS has_phone,
             EXISTS (SELECT 1 FROM member_contacts c WHERE c.member_id = m.id AND c.kind = 'email' AND c.removed_at IS NULL) AS has_email,
             ${activityOf(today)} AS activity,
             (${def.key})::text AS sort_key
        FROM ${FROM}
       WHERE ${sql.join(all, sql` AND `)}
       ORDER BY ${def.key} ${direction}, m.id ${direction}
       LIMIT ${limit}::int
    `.execute(db);
    return result.rows;
  } catch (error) {
    // a cursor key that does not read back as its type was not made here
    if (after && /^22/.test(pgCode(error) ?? "")) throw invalidCursor();
    throw error;
  }
}

async function countRows(db: Queryable, where: RawBuilder<unknown>[]): Promise<number> {
  const result = await sql<{ n: string }>`SELECT count(*) AS n FROM ${FROM} WHERE ${sql.join(where, sql` AND `)}`.execute(db);
  return Number(result.rows[0]?.n ?? 0);
}

async function toListRows(db: Queryable, rows: ListedRow[], now: Date): Promise<AdminMemberListRow[]> {
  const base = new Map((await adminMemberRows(db, rows, now)).map((member) => [member.id, member]));
  return rows.map((row) => {
    const found = base.get(row.id);
    if (!found) throw apiError("internal");
    // `visits` is a purchase count: the list carries `purchases` and `visitDays` instead
    const { visits: _visits, ...member } = found;
    return {
      ...member,
      purchases: Number(row.purchases),
      purchaseAmountCop: Number(row.amount),
      visitDays: Number(row.visit_days),
      cerezasEarned: Number(row.earned),
      cerezasRedeemed: Number(row.redeemed),
      redemptions: Number(row.redemptions),
      redeemedValueCop: Number(row.value),
      topUpsCop: null,
      hasPhone: row.has_phone,
      hasEmail: row.has_email,
      activity: row.activity,
    };
  });
}

/** The names of the filters that were used, for the audit row. Never their values. */
function usedFilterNames(filters: MemberListFilters): string[] {
  return Object.entries(filters)
    .filter(([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0))
    .map(([key]) => key)
    .sort();
}

/* ------------------------------------------------------------------ */
/* The CSV                                                             */
/* ------------------------------------------------------------------ */

const CSV_HEADERS = [
  "ID",
  "Nombre",
  "Cédula",
  "Sede",
  "Nivel",
  "Verificación",
  "Estado",
  "Cerezas",
  "Compras",
  "Valor compras",
  "Días de visita",
  "Última compra",
  "Canjes",
  "Cerezas canjeadas",
  "Valor canjeado",
  "Tiene celular",
  "Tiene correo",
  "Inscrito",
];

// schema 7: the «Nivel» column carries the card the member holds
const TIER_LABEL: Record<Tier, string> = { cafe: "Café", plata: "Plata", oro: "Oro", negra: "Negra" };
const STATUS_LABEL: Record<string, string> = { active: "Activo", suspended: "Suspendido" };
const yesNo = (value: boolean) => (value ? "Sí" : "No");
const dateOf = (iso: string | null) => (iso === null ? null : businessDate(new Date(iso), BUSINESS_TZ));

function csvRow(row: AdminMemberListRow, storeNames: ReadonlyMap<string, string>): (string | number | null)[] {
  return [
    row.id,
    row.name,
    row.cedulaMasked,
    row.homeStoreId === null ? null : (storeNames.get(row.homeStoreId) ?? row.homeStoreId),
    TIER_LABEL[row.tier ?? "cafe"],
    row.verificationLevel satisfies VerificationLevel,
    STATUS_LABEL[row.status] ?? row.status,
    row.cerezas,
    row.purchases,
    row.purchaseAmountCop,
    row.visitDays,
    dateOf(row.lastPurchaseAt),
    row.redemptions,
    row.cerezasRedeemed,
    row.redeemedValueCop,
    yesNo(row.hasPhone),
    yesNo(row.hasEmail),
    dateOf(row.createdAt),
  ];
}

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

export function registerMemberListRoutes(routes: AdminRoutes): void {
  routes.handle("admin.listMembers", { body: listBody }, async ({ staff, body, ctx, now, request }) => {
    const filters = body.filters ?? {};
    const sort = body.sort ?? "created_desc";
    const limit = body.limit ?? DEFAULT_PAGE_SIZE;
    const after = decodeListCursor(body.cursor, sort);
    const today = businessDate(now, BUSINESS_TZ);
    const { where, search } = conditions(filters, ctx.env.cedulaHmacKey, today);

    const { result, tookMs } = await withAnalyticsSnapshot(ctx.db, async (trx) => {
      const fetched = await selectRows(trx, where, sort, today, after, limit + 1);
      const page = fetched.slice(0, limit);
      const last = page[page.length - 1];
      const nextCursor = fetched.length > limit && last ? encodeListCursor({ sort, key: last.sort_key, id: last.id }) : null;
      const total = after ? null : await countRows(trx, where);
      return { items: await toListRows(trx, page, now), nextCursor, total };
    });
    request.log.info({ view: "members_list", tookMs }, "member list answered");

    const only = search.by === "document" || search.by === "contact" ? (result.total === 1 ? result.items[0] : undefined) : undefined;
    await audit(ctx.db, {
      ...auditOrigin(staff, request),
      action: "admin.members_listed",
      ...(only ? { target: { type: "member" as const, id: only.id } } : {}),
      details: { results: result.items.length, by: search.by, filters: usedFilterNames(filters), sort, page: after ? "next" : "first" },
    });
    return { ...result, tookMs };
  });

  routes.handle("admin.exportMembers", { body: exportBody }, async ({ staff, body, ctx, now, request }) => {
    const reason = requireReason(body.reason);
    const filters = body.filters ?? {};
    const sort = body.sort ?? "created_desc";
    const today = businessDate(now, BUSINESS_TZ);
    const { where, search } = conditions(filters, ctx.env.cedulaHmacKey, today);

    // At most MEMBER_EXPORTS_PER_HOUR per admin per hour, counted from the audit log itself. The
    // count, the export and its audit line are one step per admin (the admin's own row is locked
    // first), so twenty requests at once cannot all read "nine so far" (30-Nov review, N1).
    const result = await withTransaction(ctx.db, async (trx) => {
      await trx.selectFrom("staff_users").select("id").where("id", "=", staff.id).forNoKeyUpdate().executeTakeFirst();
      const hourAgo = new Date(now.getTime() - 3_600_000);
      const recent = await trx
        .selectFrom("audit_log")
        .select(["at"])
        .where("actor_id", "=", staff.id)
        .where("action", "=", "admin.members_exported")
        .where("at", ">", hourAgo)
        .orderBy("at")
        .execute();
      if (recent.length >= MEMBER_EXPORTS_PER_HOUR) {
        const oldest = recent[recent.length - MEMBER_EXPORTS_PER_HOUR]?.at ?? now;
        throw apiError("rate_limited", { retryAfter: Math.max(1, Math.ceil((oldest.getTime() + 3_600_000 - now.getTime()) / 1000)) });
      }

      await sql`SELECT set_config('statement_timeout', ${ANALYTICS_STATEMENT_TIMEOUT}, true)`.execute(trx);
      const fetched = await selectRows(trx, where, sort, today, null, MEMBER_EXPORT_MAX_ROWS + 1);
      const rows = await toListRows(trx, fetched.slice(0, MEMBER_EXPORT_MAX_ROWS), now);
      const stores = await trx.selectFrom("stores").select(["id", "name"]).execute();
      const truncated = fetched.length > MEMBER_EXPORT_MAX_ROWS;
      await audit(trx, {
        ...auditOrigin(staff, request),
        action: "admin.members_exported",
        at: now,
        details: { rows: rows.length, truncated, reason, by: search.by, filters: usedFilterNames(filters), sort },
      });
      return { rows, truncated, storeNames: new Map(stores.map((store) => [store.id, store.name])) };
    }).catch((error: unknown) => {
      if (pgCode(error) === "57014") throw apiError("unavailable", { retryAfter: 5, cause: error });
      throw error;
    });

    const csv = toCsv(CSV_HEADERS, result.rows.map((row) => csvRow(row, result.storeNames)));
    return { filename: `brujula-clientes-${today}.csv`, csv, rows: result.rows.length, truncated: result.truncated };
  });
}
