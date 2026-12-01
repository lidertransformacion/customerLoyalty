import type { FastifyReply, FastifyRequest } from "fastify";

import type { StaffRole } from "@/src/contract/api";

import type { MemberRow } from "../db/types";
import { apiError } from "../lib/errors";
import { ipPrefix, shortUserAgent } from "../lib/ip";
import {
  clearSessionCookie,
  createSession,
  findSession,
  readSessionCookie,
  revokeSession,
  sessionCookie,
  type FoundSession,
  type SessionKind,
} from "../lib/session";
import type { Queryable } from "../db/tx";
import type { AppContext } from "./context";

/**
 * Who is calling. A session cookie becomes an `AuthedMember` or an `AuthedStaff`, or nothing.
 *
 * Routes registered through `http/route.ts` get the right check from the contract's `ROUTES`
 * table and never call these themselves. They are exported for the few routes that are public
 * but care whether somebody is signed in (logout, the staff password route).
 *
 * The answer is resolved once per request and remembered.
 */

export type AuthedMember = {
  id: string;
  sessionId: string;
  /** The member row as it was when the request arrived. Re-read it under the lock before acting on the balance. */
  row: MemberRow;
};

export type AuthedStaff = {
  id: string;
  sessionId: string;
  username: string;
  name: string;
  role: StaffRole;
  /** The store this session chose, or null. */
  storeId: string | null;
  /** The stores this person works at. Empty for an admin, who may choose any active store. */
  storeIds: string[];
  mustChangePassword: boolean;
  /** Their own cedula as the keyed hash, to refuse crediting themselves. */
  cedulaHmac: Buffer | null;
};

type AuthState = {
  member?: AuthedMember | null;
  staff?: AuthedStaff | null;
  /** Cookies to send again because the session's idle limit just moved. */
  refreshed?: string[];
  /** Cookies of sessions opened inside a transaction: set only once the handler has returned. */
  pending?: string[];
};

const states = new WeakMap<FastifyRequest, AuthState>();

function stateOf(request: FastifyRequest): AuthState {
  let state = states.get(request);
  if (!state) {
    state = {};
    states.set(request, state);
  }
  return state;
}

/** What is already known about the caller, without a query. For the request log. */
export function knownActor(request: FastifyRequest): { memberId?: string; staffId?: string; storeId?: string } {
  const state = states.get(request);
  return {
    ...(state?.member ? { memberId: state.member.id } : {}),
    ...(state?.staff ? { staffId: state.staff.id } : {}),
    ...(state?.staff?.storeId ? { storeId: state.staff.storeId } : {}),
  };
}

function ctxOf(request: FastifyRequest): AppContext {
  return request.server.ctx;
}

/* ---------- members ---------- */

/** The signed-in member, or null. A suspended member is told so; a deleted one is nobody. */
export async function optionalMember(request: FastifyRequest): Promise<AuthedMember | null> {
  const state = stateOf(request);
  if (state.member !== undefined) return state.member;
  const ctx = ctxOf(request);
  const token = readSessionCookie(request.headers.cookie, "member", ctx.env.cookieSecure);
  state.member = null;
  if (!token) return null;
  const now = ctx.clock();
  const session = await findSession(ctx.db, "member", token, now);
  if (!session?.member_id) return null;
  const row = await ctx.db.selectFrom("members").selectAll().where("id", "=", session.member_id).executeTakeFirst();
  if (!row || row.status === "deleted") return null;
  if (row.status === "suspended") throw apiError("account_suspended");
  if (session.slid) {
    (state.refreshed ??= []).push(sessionCookie("member", token, { secure: ctx.env.cookieSecure, expires: session.idle_expires_at, now }));
  }
  state.member = { id: row.id, sessionId: session.id, row };
  return state.member;
}

/** Throws `401 unauthenticated` without a live member session. */
export async function requireMember(request: FastifyRequest): Promise<AuthedMember> {
  const member = await optionalMember(request);
  if (!member) throw apiError("unauthenticated");
  return member;
}

/* ---------- staff ---------- */

/** The signed-in staff member, or null. A deactivated account is nobody. */
export async function optionalStaff(request: FastifyRequest): Promise<AuthedStaff | null> {
  const state = stateOf(request);
  if (state.staff !== undefined) return state.staff;
  const ctx = ctxOf(request);
  const token = readSessionCookie(request.headers.cookie, "staff", ctx.env.cookieSecure);
  state.staff = null;
  if (!token) return null;
  const now = ctx.clock();
  const session = await findSession(ctx.db, "staff", token, now);
  if (!session?.staff_id) return null;
  const row = await ctx.db.selectFrom("staff_users").selectAll().where("id", "=", session.staff_id).executeTakeFirst();
  if (!row || !row.active) return null;
  if (session.slid) {
    (state.refreshed ??= []).push(sessionCookie("staff", token, { secure: ctx.env.cookieSecure, expires: session.idle_expires_at, now }));
  }
  const stores = await ctx.db.selectFrom("staff_stores").select("store_id").where("staff_id", "=", row.id).execute();
  state.staff = {
    id: row.id,
    sessionId: session.id,
    username: row.username,
    name: row.name,
    role: row.role,
    storeId: session.store_id,
    storeIds: stores.map((store) => store.store_id),
    mustChangePassword: row.must_change_password,
    cedulaHmac: row.cedula_hmac,
  };
  return state.staff;
}

export type StaffRequirement = {
  /** Allow a person who still has to set their own password. */
  beforePasswordChange?: boolean;
};

/**
 * Throws `401 unauthenticated` without a live staff session, `403 forbidden` when the role is not
 * one of `roles`, and `403 password_change_required` while the first password is pending.
 */
export async function requireStaff(
  request: FastifyRequest,
  roles: readonly StaffRole[],
  requirement: StaffRequirement = {},
): Promise<AuthedStaff> {
  const staff = await optionalStaff(request);
  if (!staff) throw apiError("unauthenticated");
  if (!roles.includes(staff.role)) throw apiError("forbidden");
  if (staff.mustChangePassword && !requirement.beforePasswordChange) throw apiError("password_change_required");
  return staff;
}

/** May this person work at that store? An admin may at any; everybody else only at their own. */
export function staffMayWorkAt(staff: Pick<AuthedStaff, "role" | "storeIds">, storeId: string): boolean {
  return staff.role === "admin" || staff.storeIds.includes(storeId);
}

/**
 * The store this staff session acts at. Throws `409 store_required` when none was chosen and
 * `403 store_scope` when the person no longer works there or the store was closed.
 */
export async function requireStore(request: FastifyRequest, staff: AuthedStaff): Promise<string> {
  if (!staff.storeId) throw apiError("store_required");
  if (!staffMayWorkAt(staff, staff.storeId)) throw apiError("store_scope");
  const store = await ctxOf(request)
    .db.selectFrom("stores")
    .select(["id", "active"])
    .where("id", "=", staff.storeId)
    .executeTakeFirst();
  if (!store?.active) throw apiError("store_scope");
  return store.id;
}

/* ---------- opening and closing sessions ---------- */

/** Adds one `Set-Cookie` to the answer, keeping the ones already there. */
export function appendCookie(reply: FastifyReply, cookie: string): void {
  const existing = reply.getHeader("set-cookie");
  const list = existing === undefined ? [] : Array.isArray(existing) ? existing.map(String) : [String(existing)];
  reply.header("set-cookie", [...list, cookie]);
}

/**
 * Sends the session cookie again when this request slid the idle limit. The browser keeps a
 * cookie only until the `Expires` it was given at sign-in, so without this an active member would
 * be signed out 90 days after signing in, however often they came. `http/route.ts` calls it for
 * every member and staff route; a handler never needs to.
 */
export function refreshSessionCookies(request: FastifyRequest, reply: FastifyReply): void {
  const state = states.get(request);
  if (!state?.refreshed) return;
  for (const cookie of state.refreshed) appendCookie(reply, cookie);
  delete state.refreshed;
}

/**
 * Sets the cookies of the sessions this request opened inside a transaction. `http/route.ts`
 * calls it once the handler has RETURNED, so a sign-in whose transaction rolled back (or whose
 * handler refused afterwards) answers without a cookie for a session that does not exist.
 */
export function commitSessionCookies(request: FastifyRequest, reply: FastifyReply): void {
  const state = states.get(request);
  if (!state?.pending) return;
  for (const cookie of state.pending) appendCookie(reply, cookie);
  delete state.pending;
}

/**
 * The cookie of a session just created. With no `db` the row is already committed and the cookie
 * goes out at once. With a `db` (the caller's transaction, which may still roll back) it waits in
 * the request until the handler returns: see `commitSessionCookies`.
 */
function sendSessionCookie(request: FastifyRequest, reply: FastifyReply, cookie: string, db: Queryable | undefined): void {
  if (db === undefined) appendCookie(reply, cookie);
  else (stateOf(request).pending ??= []).push(cookie);
}

/**
 * Creates the session row and sets the cookie. `db` may be the transaction that just created or
 * verified the account, so a failed commit leaves no session behind, and no cookie either.
 */
export async function openMemberSession(request: FastifyRequest, reply: FastifyReply, memberId: string, db?: Queryable): Promise<string> {
  const ctx = ctxOf(request);
  const now = ctx.clock();
  const session = await createSession(
    db ?? ctx.db,
    { kind: "member", memberId, ipPrefix: ipPrefix(request.ip), userAgent: shortUserAgent(request.headers["user-agent"]) },
    now,
  );
  sendSessionCookie(request, reply, sessionCookie("member", session.token, { secure: ctx.env.cookieSecure, expires: session.expiresAt, now }), db);
  return session.id;
}

export async function openStaffSession(
  request: FastifyRequest,
  reply: FastifyReply,
  staffId: string,
  storeId: string | null,
  db?: Queryable,
): Promise<string> {
  const ctx = ctxOf(request);
  const now = ctx.clock();
  const session = await createSession(
    db ?? ctx.db,
    { kind: "staff", staffId, storeId, ipPrefix: ipPrefix(request.ip), userAgent: shortUserAgent(request.headers["user-agent"]) },
    now,
  );
  sendSessionCookie(request, reply, sessionCookie("staff", session.token, { secure: ctx.env.cookieSecure, expires: session.expiresAt, now }), db);
  return session.id;
}

/** The live session behind this browser's cookie of that kind, if there is one. */
export async function cookieSession(db: Queryable, request: FastifyRequest, kind: SessionKind, now: Date): Promise<FoundSession | null> {
  const token = readSessionCookie(request.headers.cookie, kind, ctxOf(request).env.cookieSecure);
  return token ? findSession(db, kind, token, now) : null;
}

/**
 * A browser that signs in again does not leave its previous session alive behind the new cookie:
 * the one it carried (somebody else's on a shared phone, or the same person's) is closed with
 * reason `replaced`. Call it in the transaction that opens the new session, members and staff alike.
 */
export async function retireCookieSession(db: Queryable, request: FastifyRequest, kind: SessionKind, now: Date): Promise<void> {
  const previous = await cookieSession(db, request, kind, now);
  if (previous) await revokeSession(db, previous.id, "replaced", now);
}

/**
 * Revokes the session behind the cookie, if any, and clears the cookie either way. Returns the
 * session it closed, or null when nobody was signed in (never a throw for that). `db` may be the
 * caller's transaction, so the audit row of a sign-out commits with the revocation.
 */
export async function endSession(
  request: FastifyRequest,
  reply: FastifyReply,
  kind: SessionKind,
  options: { reason?: string; db?: Queryable } = {},
): Promise<FoundSession | null> {
  const ctx = ctxOf(request);
  appendCookie(reply, clearSessionCookie(kind, ctx.env.cookieSecure));
  const state = stateOf(request);
  // the cookie was just cleared: do not send a refreshed copy of it after that
  delete state.refreshed;
  const now = ctx.clock();
  const db = options.db ?? ctx.db;
  const session = await cookieSession(db, request, kind, now);
  if (!session) return null;
  await revokeSession(db, session.id, options.reason ?? "logout", now);
  if (kind === "member") state.member = null;
  else state.staff = null;
  return session;
}

/** `endSession` for callers that only want to know who was signed in: the member or staff id, or null. */
export async function closeSession(request: FastifyRequest, reply: FastifyReply, kind: SessionKind, reason = "logout"): Promise<string | null> {
  const session = await endSession(request, reply, kind, { reason });
  if (!session) return null;
  return kind === "member" ? session.member_id : session.staff_id;
}

/** Where the request came from, reduced for storage: the audit log and consent rows take these. */
export function requestOrigin(request: FastifyRequest): { requestId: string; ipPrefix: string | null; userAgent: string | null } {
  return { requestId: request.id, ipPrefix: ipPrefix(request.ip), userAgent: shortUserAgent(request.headers["user-agent"]) };
}
