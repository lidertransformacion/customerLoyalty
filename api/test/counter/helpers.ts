import { randomInt } from "node:crypto";

import type { EnforcedStaffRole, IdentifiedBy, RegisterPurchaseResponse } from "@/src/contract/api";

import type { AuditLogRow, MemberRow } from "../../src/db/types";
import type { RequestOptions, TestApp, TestClient, TestResponse } from "../helpers/app";
import { makeMemberRef, makeStaff, randomReceipt, staffClient, type StaffOptions, type TestStaff } from "../helpers/factories";

/** Helpers only the counter tests use. */

/** A person behind a till: the staff row and a browser already signed in at a store. */
export type Till = { staff: TestStaff; id: string; storeId: string; client: TestClient };

export async function till(t: TestApp, role: EnforcedStaffRole = "cashier", options: StaffOptions & { storeId?: string } = {}): Promise<Till> {
  const { storeId = "calle-93", ...rest } = options;
  const staff = await makeStaff(t, { role, storeIds: role === "admin" ? [] : [storeId], ...rest });
  return { staff, id: staff.row.id, storeId, client: await staffClient(t, staff.row.id, storeId) };
}

/** A new browser for the same person, for after the clock moved past the life of the first session. */
export async function again(t: TestApp, who: Till): Promise<Till> {
  return { ...who, client: await staffClient(t, who.id, who.storeId) };
}

/** The reference this till would hold after resolving that member. */
export function refFor(t: TestApp, who: Till, memberId: string, identifiedBy: IdentifiedBy = "qr"): string {
  return makeMemberRef(t, { memberId, staffId: who.id, storeId: who.storeId, identifiedBy });
}

export type PurchaseBody = { memberRef?: string; receiptRef?: string; amountCop?: number; grainAmountCop?: number };

/** Registers a purchase through the route: COP 50.000 on a fresh receipt unless told otherwise. */
export function register(
  t: TestApp,
  who: Till,
  memberId: string,
  body: PurchaseBody = {},
  options: RequestOptions = {},
): Promise<TestResponse<RegisterPurchaseResponse>> {
  return who.client.post<RegisterPurchaseResponse>(
    "/counter/purchases",
    { memberRef: refFor(t, who, memberId), receiptRef: randomReceipt(), amountCop: 50_000, ...body },
    { idempotencyKey: true, ...options },
  );
}

export async function memberRow(t: TestApp, memberId: string): Promise<MemberRow> {
  return t.db.selectFrom("members").selectAll().where("id", "=", memberId).executeTakeFirstOrThrow();
}

export async function audits(t: TestApp, action: string, where: { targetId?: string; actorId?: string } = {}): Promise<AuditLogRow[]> {
  let query = t.db.selectFrom("audit_log").selectAll().where("action", "=", action);
  if (where.targetId) query = query.where("target_id", "=", where.targetId);
  if (where.actorId) query = query.where("actor_id", "=", where.actorId);
  return query.orderBy("id").execute();
}

/** The whole audit log as text, to search for what must never be in it. */
export async function auditText(t: TestApp): Promise<string> {
  return JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute());
}

export async function ledgerRows(t: TestApp, memberId: string): Promise<number> {
  const row = await t.db.selectFrom("cereza_ledger").select((eb) => eb.fn.countAll<string>().as("n")).where("member_id", "=", memberId).executeTakeFirstOrThrow();
  return Number(row.n);
}

/**
 * Moves the app's clock to the next noon in Bogotá (17:00 UTC; Colombia has no summer time).
 * Tests about business days and fifteen-minute windows then never straddle midnight, whatever
 * the hour they run at. Moving on by whole days, or by minutes, keeps them there.
 */
export function standAtNoon(t: TestApp): void {
  const now = t.clock.now();
  const noon = new Date(now);
  noon.setUTCHours(17, 0, 0, 0);
  if (noon.getTime() <= now.getTime()) noon.setUTCDate(noon.getUTCDate() + 1);
  t.clock.advance(noon.getTime() - now.getTime());
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** A made-up word of letters only, capitalised, to make a name nobody else in the test database has. */
export function randomTag(length = 7): string {
  const letters = "bcdfghjklmnpqrstvwxz";
  let tag = "";
  for (let index = 0; index < length; index += 1) tag += letters[randomInt(letters.length)];
  return tag[0]?.toUpperCase() + tag.slice(1);
}
