import type { FastifyRequest } from "fastify";

import type { AdminLedgerEntryView, AdminMemberRow, StaffRef } from "@/src/contract/api";
import { levelHeld, type StampFamily, type Tier } from "@/src/data/rules";

import type { Db } from "../../db/client";
import { withMemberLock, type Queryable, type Trx } from "../../db/tx";
import type { LedgerRow, MemberRow } from "../../db/types";
import { heldTiers } from "../../domain/tiers";
import { toLedgerEntryView, type StoreNames } from "../../domain/views";
import type { AuthedStaff } from "../../http/auth";
import { requestOrigin } from "../../http/auth";
import type { ModuleRoutes } from "../../http/route";
import { looksLikeCedula, type AuditActor } from "../../lib/audit";
import { maskCedula } from "../../lib/cedula";
import { apiError, isApiError } from "../../lib/errors";
import { z, zUuid } from "../../lib/validate";

/**
 * What every file of the admin module shares: who is acting (for the audit log), the member as
 * the panel lists them, the typed reason every correction carries, and a few schemas.
 */

export type AdminRoutes = ModuleRoutes<"admin">;

/** The shortest reason the panel accepts for an adjustment or a status change. */
export const REASON_MIN_LENGTH = 5;
/** `cereza_ledger.note` holds 280 characters. */
export const REASON_MAX_LENGTH = 280;

export const idParams = z.strictObject({ id: zUuid });

/** A typed reason as it arrives: bounded here, judged by `requireReason` so the refusal is `422 reason_required`. */
export const zReasonInput = z.string().max(REASON_MAX_LENGTH).default("");

/** The admin acting, as the audit log names them, with where the request came from. */
export function auditOrigin(staff: AuthedStaff, request: FastifyRequest): { actor: AuditActor; requestId: string; ipPrefix: string | null } {
  const origin = requestOrigin(request);
  return { actor: { type: "staff", id: staff.id, role: staff.role }, requestId: origin.requestId, ipPrefix: origin.ipPrefix };
}

/**
 * The reason somebody typed, trimmed. `422 reason_required` when it is missing or shorter than
 * five characters; `400 validation_failed` when it carries what looks like a cedula, because the
 * reason is stored on the ledger row and in the audit log, where no document number may live.
 */
export function requireReason(raw: string, field = "reason"): string {
  const reason = raw.replace(/\s+/g, " ").trim();
  if (reason.length < REASON_MIN_LENGTH) {
    throw apiError("reason_required", { fields: { [field]: reason.length === 0 ? "required" : "too_short" } });
  }
  if (looksLikeCedula(reason)) throw apiError("validation_failed", { fields: { [field]: "invalid" } });
  return reason;
}

/**
 * `403 self_redemption_blocked` when the member account has the acting staff member's own cedula
 * (30-Nov review, N3): nobody adjusts, restores or suspends their own account from the panel.
 */
export function assertNotOwnMember(staff: Pick<AuthedStaff, "cedulaHmac">, member: Pick<MemberRow, "cedula_hmac">): void {
  const own = staff.cedulaHmac;
  if (own && own.length === member.cedula_hmac.length && own.equals(member.cedula_hmac)) throw apiError("self_redemption_blocked");
}

/** A PATCH that names nothing changes nothing: say so instead of answering 200. */
export function requireSomeField(body: Record<string, unknown>): void {
  if (Object.values(body).every((value) => value === undefined)) throw apiError("validation_failed", { fields: { body: "required" } });
}

/**
 * `withMemberLock` for a member the admin named by id. A member that does not exist, or was
 * deleted, is `404 not_found` here: `member_not_found` is the counter's answer to a typed cedula.
 */
export async function withAdminMemberLock<T>(db: Db, memberId: string, work: (trx: Trx, member: MemberRow) => Promise<T>): Promise<T> {
  try {
    return await withMemberLock(db, memberId, work);
  } catch (error) {
    if (isApiError(error) && error.code === "member_not_found") throw apiError("not_found");
    throw error;
  }
}

type StampFace = { family: StampFamily };

/**
 * The member as a row of the panel. `level` is the level they hold today (`levelHeld`: one step
 * down after 90 days without a purchase), the same one their own app shows as current.
 */
export function toAdminMemberRow(member: MemberRow, stamps: readonly StampFace[], now: Date, tier: Tier = "cafe"): AdminMemberRow {
  const lastPurchaseAt = member.last_purchase_at ? member.last_purchase_at.toISOString() : null;
  return {
    id: member.id,
    name: member.name ?? "",
    cedulaMasked: maskCedula(member.cedula_last4),
    status: member.status,
    verificationLevel: member.verification_level,
    level: levelHeld(stamps, lastPurchaseAt ?? undefined, now),
    cerezas: member.cerezas,
    visits: member.visits,
    homeStoreId: member.home_store_id,
    lastPurchaseAt,
    createdAt: member.created_at.toISOString(),
    isTest: member.is_test,
    controlGroup: member.control_group,
    debt: member.debt,
    tier,
  };
}

/** Rows of the panel for many members, with their live stamps read in one query. */
export async function adminMemberRows(db: Queryable, members: readonly MemberRow[], now: Date): Promise<AdminMemberRow[]> {
  if (members.length === 0) return [];
  const stamps = await db
    .selectFrom("stamps")
    .select(["member_id", "family"])
    .where("member_id", "in", members.map((member) => member.id))
    .where("revoked_at", "is", null)
    .execute();
  const byMember = new Map<string, StampFace[]>();
  for (const stamp of stamps) {
    const list = byMember.get(stamp.member_id);
    if (list) list.push({ family: stamp.family });
    else byMember.set(stamp.member_id, [{ family: stamp.family }]);
  }
  const tiers = await heldTiers(db, members.map((member) => member.id));
  return members.map((member) => toAdminMemberRow(member, byMember.get(member.id) ?? [], now, tiers.get(member.id) ?? "cafe"));
}

/** One member as a row of the panel, read as they are now. Deleted accounts included: the books still name them by id. */
export async function adminMemberRow(db: Queryable, memberId: string, now: Date): Promise<AdminMemberRow> {
  const member = await db.selectFrom("members").selectAll().where("id", "=", memberId).executeTakeFirst();
  if (!member) throw apiError("not_found");
  const [row] = await adminMemberRows(db, [member], now);
  if (!row) throw apiError("not_found");
  return row;
}

/** A ledger row as the panel shows it: with who wrote it, when it was a person, and the typed reason. */
export function toAdminLedgerEntryView(row: LedgerRow, staff: ReadonlyMap<string, StaffRef>, names?: StoreNames): AdminLedgerEntryView {
  return {
    ...toLedgerEntryView(row, names),
    actor: row.actor_type === "staff" && row.actor_id ? (staff.get(row.actor_id) ?? { id: row.actor_id, name: "" }) : null,
    note: row.note,
  };
}
