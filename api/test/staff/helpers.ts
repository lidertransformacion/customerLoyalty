import type { StaffSessionResponse } from "@/src/contract/api";

import { withTransaction } from "../../src/db/tx";
import type { AuditLogRow, SessionRow } from "../../src/db/types";
import { issueSetupCode } from "../../src/domain/staff";
import type { RequestOptions, TestApp, TestClient, TestResponse } from "../helpers/app";

/** Helpers only the staff-session tests use. */

export function login(client: TestClient, body: Record<string, unknown>, options: RequestOptions = {}): Promise<TestResponse<StaffSessionResponse>> {
  return client.post<StaffSessionResponse>("/staff/auth/login", body, options);
}

export function setPassword(client: TestClient, body: Record<string, unknown>, options: RequestOptions = {}): Promise<TestResponse<StaffSessionResponse>> {
  return client.post<StaffSessionResponse>("/staff/auth/password", body, options);
}

export function whoAmI(client: TestClient): Promise<TestResponse<StaffSessionResponse>> {
  return client.get<StaffSessionResponse>("/staff/me");
}

/** The setup code an admin would hand over, issued by the same function the admin module calls. */
export async function setupCodeFor(t: TestApp, staffId: string, at: Date = t.clock.now()): Promise<string> {
  const issued = await withTransaction(t.db, (trx) => issueSetupCode(trx, staffId, { passwordPepper: t.env.passwordPepper }, at));
  return issued.code;
}

export async function sessionsOf(t: TestApp, staffId: string): Promise<SessionRow[]> {
  return t.db.selectFrom("sessions").selectAll().where("staff_id", "=", staffId).orderBy("created_at").execute();
}

export async function liveSessionsOf(t: TestApp, staffId: string): Promise<SessionRow[]> {
  return (await sessionsOf(t, staffId)).filter((session) => session.revoked_at === null);
}

export async function audits(t: TestApp, action: string, where: { targetId?: string; actorId?: string } = {}): Promise<AuditLogRow[]> {
  let query = t.db.selectFrom("audit_log").selectAll().where("action", "=", action);
  if (where.targetId) query = query.where("target_id", "=", where.targetId);
  if (where.actorId) query = query.where("actor_id", "=", where.actorId);
  return query.orderBy("id").execute();
}

export const MINUTE = 60_000;
