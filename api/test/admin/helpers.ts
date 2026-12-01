import type { AuditLogRow, StaffRow } from "../../src/db/types";
import type { TestApp, TestClient } from "../helpers/app";
import { makeStaff, staffClient, type StaffOptions } from "../helpers/factories";

/**
 * Helpers only the admin tests use: an admin already signed in, and reading the books back
 * (the audit log, a member's ledger) to check what a request really left behind.
 */

export type SignedInAdmin = { client: TestClient; row: StaffRow };

/** An admin with a password and a live session. The panel needs no store, so the session has none. */
export async function signedInAdmin(t: TestApp, options: Omit<StaffOptions, "role"> = {}): Promise<SignedInAdmin> {
  const person = await makeStaff(t, { ...options, role: "admin" });
  return { client: await staffClient(t, person.row.id, null), row: person.row };
}

/** Audit rows of one action, oldest first. */
export function auditRows(t: TestApp, action: string): Promise<AuditLogRow[]> {
  return t.db.selectFrom("audit_log").selectAll().where("action", "=", action).orderBy("id").execute();
}

export async function auditCount(t: TestApp, action?: string): Promise<number> {
  let query = t.db.selectFrom("audit_log").select((eb) => eb.fn.countAll<string>().as("n"));
  if (action) query = query.where("action", "=", action);
  return Number((await query.executeTakeFirstOrThrow()).n);
}

/** The whole audit log as one string: for "this value must not be anywhere in it". */
export async function auditText(t: TestApp): Promise<string> {
  return JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute());
}

export async function balanceOf(t: TestApp, memberId: string): Promise<number> {
  return (await t.db.selectFrom("members").select("cerezas").where("id", "=", memberId).executeTakeFirstOrThrow()).cerezas;
}

export function ledgerOf(t: TestApp, memberId: string) {
  return t.db.selectFrom("cereza_ledger").selectAll().where("member_id", "=", memberId).orderBy("id").execute();
}

/** `1.234.567.890`, the way a person types a cedula. */
export function dotted(cedula: string): string {
  return `${cedula.slice(0, 1)}.${cedula.slice(1, 4)}.${cedula.slice(4, 7)}.${cedula.slice(7)}`;
}
