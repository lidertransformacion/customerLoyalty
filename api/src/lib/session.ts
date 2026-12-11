import crypto from "node:crypto";

import type { Queryable } from "../db/tx";
import type { SessionRow } from "../db/types";
import { addDays, addHours } from "./time";

/**
 * Opaque server-side sessions.
 *
 * The cookie carries 32 random bytes and nothing else; the database keeps only their SHA-256,
 * so a dump of `sessions` cannot be replayed. Closing a session is one UPDATE, effective at once
 * (logout, password change, counter reset, suspension). No JWT, no signing key to rotate.
 *
 * Cookies are HttpOnly, SameSite=Lax, Path=/. Over https they are also Secure and carry the
 * `__Host-` prefix (the browser then refuses any Domain attribute and any non-secure overwrite).
 * On `http://localhost` they use a plain name without Secure, because Safari drops Secure
 * cookies on plain http even for localhost.
 *
 * Members and staff have separate cookies, so a barista's phone can hold both.
 */

export type SessionKind = "member" | "staff";

export const SESSION_TTL = {
  member: { idleDays: 90, absoluteDays: 365 },
  staff: { idleHours: 12, absoluteDays: 14 },
} as const;

/** `last_seen_at` is refreshed at most this often, so reads do not become writes. */
const TOUCH_EVERY_MS = 5 * 60 * 1000;

const BASE_NAMES: Record<SessionKind, string> = { member: "lbt_session", staff: "lbt_staff" };

export function sessionCookieName(kind: SessionKind, secure: boolean): string {
  return secure ? `__Host-${BASE_NAMES[kind]}` : BASE_NAMES[kind];
}

/* ---------- tokens ---------- */

export function newSessionToken(): { token: string; hash: Buffer } {
  const token = crypto.randomBytes(32).toString("base64url");
  return { token, hash: hashSessionToken(token) };
}

export function hashSessionToken(token: string): Buffer {
  return crypto.createHash("sha256").update(token, "utf8").digest();
}

/** A token of ours is 43 base64url characters; anything else is not worth a query. */
export function looksLikeSessionToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}

/* ---------- cookies ---------- */

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    // first one wins: a browser sends the most specific cookie first
    if (name && !(name in cookies)) cookies[name] = value.replace(/^"|"$/g, "");
  }
  return cookies;
}

export function readSessionCookie(header: string | undefined, kind: SessionKind, secure: boolean): string | null {
  const value = parseCookies(header)[sessionCookieName(kind, secure)];
  return value && looksLikeSessionToken(value) ? value : null;
}

export function sessionCookie(kind: SessionKind, token: string, options: { secure: boolean; expires: Date; now: Date }): string {
  const maxAge = Math.max(0, Math.floor((options.expires.getTime() - options.now.getTime()) / 1000));
  return [
    `${sessionCookieName(kind, options.secure)}=${token}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    `Expires=${options.expires.toUTCString()}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(options.secure ? ["Secure"] : []),
  ].join("; ");
}

export function clearSessionCookie(kind: SessionKind, secure: boolean): string {
  return [
    `${sessionCookieName(kind, secure)}=`,
    "Path=/",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

/* ---------- storage ---------- */

export type NewSession =
  | { kind: "member"; memberId: string; ipPrefix?: string | null; userAgent?: string | null }
  | { kind: "staff"; staffId: string; storeId?: string | null; ipPrefix?: string | null; userAgent?: string | null };

export type CreatedSession = { id: string; token: string; expiresAt: Date };

export function sessionExpiry(kind: SessionKind, now: Date): { idle: Date; absolute: Date } {
  if (kind === "member") {
    return { idle: addDays(now, SESSION_TTL.member.idleDays), absolute: addDays(now, SESSION_TTL.member.absoluteDays) };
  }
  return { idle: addHours(now, SESSION_TTL.staff.idleHours), absolute: addDays(now, SESSION_TTL.staff.absoluteDays) };
}

/** Inserts the session and returns the raw token, which exists only in this return value and in the cookie. */
export async function createSession(db: Queryable, input: NewSession, now: Date): Promise<CreatedSession> {
  const { token, hash } = newSessionToken();
  const { idle, absolute } = sessionExpiry(input.kind, now);
  const row = await db
    .insertInto("sessions")
    .values({
      token_hash: hash,
      subject_type: input.kind,
      member_id: input.kind === "member" ? input.memberId : null,
      staff_id: input.kind === "staff" ? input.staffId : null,
      store_id: input.kind === "staff" ? (input.storeId ?? null) : null,
      created_at: now,
      last_seen_at: now,
      idle_expires_at: idle,
      absolute_expires_at: absolute,
      ip_prefix: input.ipPrefix ?? null,
      user_agent: input.userAgent ?? null,
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { id: row.id, token, expiresAt: idle };
}

/** `slid`: this look pushed the idle limit back, so the cookie should be sent again with the new expiry. */
export type FoundSession = SessionRow & { slid: boolean };

/**
 * The live session behind a token, or null. A session is live when it is not revoked and neither
 * its idle nor its absolute limit has passed. Seeing it slides the idle limit (at most every five minutes).
 */
export async function findSession(db: Queryable, kind: SessionKind, token: string, now: Date): Promise<FoundSession | null> {
  if (!looksLikeSessionToken(token)) return null;
  const session = await db
    .selectFrom("sessions")
    .selectAll()
    .where("token_hash", "=", hashSessionToken(token))
    .where("subject_type", "=", kind)
    .executeTakeFirst();
  if (!session || session.revoked_at) return null;
  if (session.idle_expires_at <= now || session.absolute_expires_at <= now) return null;

  if (now.getTime() - session.last_seen_at.getTime() >= TOUCH_EVERY_MS) {
    const { idle } = sessionExpiry(kind, now);
    const slid = idle < session.absolute_expires_at ? idle : session.absolute_expires_at;
    await db
      .updateTable("sessions")
      .set({ last_seen_at: now, idle_expires_at: slid })
      .where("id", "=", session.id)
      .where("revoked_at", "is", null)
      .execute();
    return { ...session, last_seen_at: now, idle_expires_at: slid, slid: true };
  }
  return { ...session, slid: false };
}

export async function revokeSession(db: Queryable, sessionId: string, reason: string, now: Date): Promise<void> {
  await db
    .updateTable("sessions")
    .set({ revoked_at: now, revoked_reason: reason })
    .where("id", "=", sessionId)
    .where("revoked_at", "is", null)
    .execute();
  // schema 15: the phones registered under this session stop getting pushes with it
  await db
    .updateTable("push_devices")
    .set({ revoked_at: now, revoked_reason: pushRevokedReason(reason) })
    .where("session_id", "=", sessionId)
    .where("revoked_at", "is", null)
    .execute();
}

/** `push_devices.revoked_reason` is lower case and underscores (0015); a session's reason already is. */
function pushRevokedReason(reason: string): string {
  const clean = reason.toLowerCase().replace(/[^a-z_]/g, "_").slice(0, 64);
  return clean === "" ? "session_closed" : clean;
}

/**
 * Closes every live session of a member or a staff member, optionally sparing the current one.
 * Returns how many. Schema 15: a member's push devices are revoked with them (but those registered
 * under the spared session, which stays signed in).
 */
export async function revokeAllSessions(
  db: Queryable,
  subject: { memberId: string } | { staffId: string },
  reason: string,
  now: Date,
  exceptSessionId?: string,
): Promise<number> {
  let query = db.updateTable("sessions").set({ revoked_at: now, revoked_reason: reason }).where("revoked_at", "is", null);
  query = "memberId" in subject ? query.where("member_id", "=", subject.memberId) : query.where("staff_id", "=", subject.staffId);
  if (exceptSessionId) query = query.where("id", "<>", exceptSessionId);
  const result = await query.executeTakeFirst();
  // schema 15: a member's phones go with their sessions (all of them, or all but the one spared)
  if ("memberId" in subject) {
    let devices = db
      .updateTable("push_devices")
      .set({ revoked_at: now, revoked_reason: pushRevokedReason(reason) })
      .where("member_id", "=", subject.memberId)
      .where("revoked_at", "is", null);
    if (exceptSessionId) devices = devices.where((eb) => eb.or([eb("session_id", "is", null), eb("session_id", "<>", exceptSessionId)]));
    await devices.execute();
  }
  return Number(result.numUpdatedRows);
}
