import type { IdentitySessionView } from "@/src/contract/api";
import { IDENTITY_ATTEMPTS_PER_DAY } from "@/src/data/rules";

import type { Queryable } from "../../db/tx";
import type { IdentitySessionRow, IdentitySessionStatusValue } from "../../db/types";
import { businessDate, endOfBusinessDate, startOfBusinessDate } from "../../lib/time";

/** Still at the provider: started, waiting for a decision, or waiting for the member to repeat a step. */
const OPEN: ReadonlySet<IdentitySessionStatusValue> = new Set(["created", "pending", "resubmission"]);

export function isOpen(row: Pick<IdentitySessionRow, "status">): boolean {
  return OPEN.has(row.status);
}

export function toSessionView(row: IdentitySessionRow): IdentitySessionView {
  return {
    id: row.id,
    // `created` is ours (the provider not called yet): the app sees a session on its way
    status: row.status === "created" ? "pending" : row.status,
    createdAt: row.created_at.toISOString(),
    decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
    reason: row.reason,
  };
}

export async function latestSession(db: Queryable, memberId: string): Promise<IdentitySessionRow | null> {
  return (await db.selectFrom("identity_sessions").selectAll().where("member_id", "=", memberId).orderBy("created_at", "desc").limit(1).executeTakeFirst()) ?? null;
}

export async function openSession(db: Queryable, memberId: string): Promise<IdentitySessionRow | null> {
  return (
    (await db
      .selectFrom("identity_sessions")
      .selectAll()
      .where("member_id", "=", memberId)
      .where("status", "in", ["created", "pending", "resubmission"])
      .orderBy("created_at", "desc")
      .executeTakeFirst()) ?? null
  );
}

/**
 * Checks started on today's Bogotá business day. A start the provider refused (no session was
 * created there, so nothing was charged) does not count.
 */
export async function attemptsToday(db: Queryable, memberId: string, now: Date): Promise<number> {
  const row = await db
    .selectFrom("identity_sessions")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("member_id", "=", memberId)
    .where("created_at", ">=", startOfBusinessDate(businessDate(now)))
    .where((eb) => eb.or([eb("status", "<>", "error"), eb("provider_session_id", "is not", null)]))
    .executeTakeFirst();
  return Number(row?.n ?? 0);
}

export function attemptsLeft(used: number): number {
  return Math.max(0, IDENTITY_ATTEMPTS_PER_DAY - used);
}

/** Seconds until the next Bogotá midnight, when the day's attempts come back. */
export function secondsToTomorrow(now: Date): number {
  return Math.max(1, Math.ceil((endOfBusinessDate(businessDate(now)).getTime() - now.getTime()) / 1000));
}
