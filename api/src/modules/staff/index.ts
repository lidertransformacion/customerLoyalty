import type { FastifyPluginAsync } from "fastify";

import type { StaffSessionResponse } from "@/src/contract/api";

import { withTransaction } from "../../db/tx";
import type { StaffRow } from "../../db/types";
import { redeemSetupCodeResult } from "../../domain/staff";
import { endSession, openStaffSession, optionalStaff, refreshSessionCookies, requestOrigin, retireCookieSession } from "../../http/auth";
import { moduleRoutes, type HandlerInput } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError, invalidField } from "../../lib/errors";
import { assertPasswordAcceptable } from "../../lib/password";
import { beginAttempt, clearThrottle, throttleSubject } from "../../lib/ratelimit";
import { revokeAllSessions } from "../../lib/session";
import { isSetupBody, loginBody, passwordBody, setStoreBody, type ChangePasswordBody, type SetupPasswordBody } from "./schemas";
import { chooseStore, storesFor, toStaffView, type StaffFace } from "./view";

/**
 * Staff sessions: sign-in, sign-out, first password with a setup code, password change, choosing the store.
 *
 * The door (`http/route.ts`) has already checked the per-IP limit, CSRF, the session and the role
 * of the two signed-in routes, and the body. What is decided here:
 *
 * - Sign-in is throttled per (username, client network) with `beginAttempt` BEFORE the hash, and
 *   answers one `401 invalid_credentials` for a wrong password, an unknown username, a
 *   deactivated account and an account that has no password yet. An unknown username still
 *   costs a hash (`verifyDummy`), so the clock tells nothing either.
 * - The first password comes with the one-time setup code an admin handed over
 *   (`redeemSetupCodeResult`). Every refusal is `400 reset_code_invalid`, and a wrong guess stays
 *   counted on the account because the transaction that counted it commits before the refusal.
 * - A session works at one store: the one asked for at sign-in, the only one the person has, or
 *   the one chosen later with `PUT /staff/me/store`. Only stores the person works at; any active
 *   store for an admin (`storesFor`). Anything else is `403 store_scope`.
 * - Every session opened, closed or moved, and every password set, writes its audit row in the
 *   transaction that did it.
 */

function faceOf(row: StaffRow): StaffFace {
  return { id: row.id, username: row.username, name: row.name, role: row.role, mustChangePassword: row.must_change_password };
}

/** `POST /staff/auth/password`, signed in: the current password, then the new one. Other sessions are closed. */
async function changePassword(input: HandlerInput<"staff.password">, body: ChangePasswordBody): Promise<StaffSessionResponse> {
  const { ctx, now, request, reply } = input;
  const staff = await optionalStaff(request);
  // a public route: the door did not look at the session, so the slid cookie is sent from here
  refreshSessionCookies(request, reply);
  if (!staff) throw apiError("unauthenticated");

  // judged before anything is hashed: these two answers say nothing about the current password.
  // A staff member whose own cedula is on file (so they cannot credit themselves) may not build the password from it.
  assertPasswordAcceptable(body.newPassword, { account: { key: ctx.env.cedulaHmacKey, hmac: staff.cedulaHmac } });
  if (body.newPassword.normalize("NFC") === body.currentPassword.normalize("NFC")) throw invalidField("newPassword");

  // a stolen session gets no more guesses at the password than a stranger at the sign-in form
  const subject = throttleSubject(ctx.env.cedulaHmacKey, "password_change", "staff", staff.id);
  await beginAttempt(ctx.db, subject, "password_change", now);
  const row = await ctx.db.selectFrom("staff_users").select(["id", "password_hash"]).where("id", "=", staff.id).executeTakeFirst();
  const ok = row?.password_hash ? await ctx.hasher.verify(body.currentPassword, row.password_hash) : await ctx.hasher.verifyDummy(body.currentPassword);
  if (!ok) throw apiError("invalid_credentials");
  await clearThrottle(ctx.db, subject);

  const passwordHash = await ctx.hasher.hash(body.newPassword);
  await withTransaction(ctx.db, async (trx) => {
    await trx
      .updateTable("staff_users")
      .set({ password_hash: passwordHash, must_change_password: false, password_changed_at: now })
      .where("id", "=", staff.id)
      .execute();
    const sessionsClosed = await revokeAllSessions(trx, { staffId: staff.id }, "password_changed", now, staff.sessionId);
    await audit(trx, {
      action: "staff.password_changed",
      actor: { type: "staff", id: staff.id, role: staff.role },
      target: { type: "staff", id: staff.id },
      storeId: staff.storeId,
      ...requestOrigin(request),
      details: { method: "change", sessionsClosed },
    });
  });
  const stores = await storesFor(ctx.db, staff);
  return { staff: toStaffView({ ...staff, mustChangePassword: false }, staff.storeId, stores) };
}

/** `POST /staff/auth/password`, not signed in: the first password, with the setup code. Signs in. */
async function firstPassword(input: HandlerInput<"staff.password">, body: SetupPasswordBody): Promise<StaffSessionResponse> {
  const { ctx, now, request, reply } = input;
  // before the code is looked at: a password the policy refuses must not burn the code
  assertPasswordAcceptable(body.newPassword);

  const origin = requestOrigin(request);
  const subject = throttleSubject(ctx.env.cedulaHmacKey, "staff_setup", body.username, origin.ipPrefix);
  await beginAttempt(ctx.db, subject, "staff_setup", now);

  // hashed before the transaction: it takes tens of milliseconds and must not hold the row lock.
  // Every attempt pays for it, right code or wrong, so the clock says nothing about the code.
  const passwordHash = await ctx.hasher.hash(body.newPassword);
  const keys = { passwordPepper: ctx.env.passwordPepper };

  const signedIn = await withTransaction(ctx.db, async (trx) => {
    // locked, so two guesses cannot both be "the fifth" and one code cannot open two sessions
    const row = await trx.selectFrom("staff_users").selectAll().where("username", "=", body.username).forUpdate().executeTakeFirst();
    if (!row || !row.active) return null;
    if (!(await redeemSetupCodeResult(trx, row, body.setupCode, keys, now))) {
      // returned, not thrown: the count of wrong guesses must be committed with this line
      await audit(trx, {
        action: "staff.login_failed",
        actor: { type: "staff", id: null },
        target: { type: "staff", id: row.id },
        ...origin,
        details: { method: "setup_code" },
      });
      return null;
    }

    await trx
      .updateTable("staff_users")
      .set({ password_hash: passwordHash, must_change_password: false, password_changed_at: now, last_login_at: now })
      .where("id", "=", row.id)
      .execute();
    // the admin closed them when the code was issued; nothing older than this password survives it
    const sessionsClosed = await revokeAllSessions(trx, { staffId: row.id }, "password_set", now);
    await retireCookieSession(trx, request, "staff", now);

    const face: StaffFace = { ...faceOf(row), mustChangePassword: false };
    const stores = await storesFor(trx, face);
    const choice = chooseStore(stores, undefined);
    const storeId = choice.allowed ? choice.storeId : null;
    const actor = { type: "staff", id: row.id, role: row.role } as const;
    await audit(trx, {
      action: "staff.password_changed",
      actor,
      target: { type: "staff", id: row.id },
      storeId,
      ...origin,
      details: { method: "setup_code", sessionsClosed },
    });
    const sessionId = await openStaffSession(request, reply, row.id, storeId, trx);
    await audit(trx, { action: "staff.login", actor, target: { type: "session", id: sessionId }, storeId, ...origin, details: { method: "setup_code" } });
    return { face, storeId, stores };
  });

  if (!signedIn) throw apiError("reset_code_invalid");
  await clearThrottle(ctx.db, subject);
  return { staff: toStaffView(signedIn.face, signedIn.storeId, signedIn.stores) };
}

export const staffModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "staff");

  // POST /staff/auth/login
  routes.handle("staff.login", { body: loginBody }, async ({ body, ctx, now, request, reply }) => {
    const origin = requestOrigin(request);
    const subject = throttleSubject(ctx.env.cedulaHmacKey, "staff_login", body.username, origin.ipPrefix);
    await beginAttempt(ctx.db, subject, "staff_login", now);

    const row = await ctx.db.selectFrom("staff_users").selectAll().where("username", "=", body.username).executeTakeFirst();
    // deactivated, or still waiting for its first password: nobody can sign in to it
    const hash = row?.active ? row.password_hash : null;
    const ok = hash ? await ctx.hasher.verify(body.password, hash) : await ctx.hasher.verifyDummy(body.password);
    if (!row || !hash || !ok) {
      // the attempt stays counted. No username in the line: people type passwords in that box.
      await audit(ctx.db, {
        action: "staff.login_failed",
        actor: { type: "staff", id: null },
        ...(row ? { target: { type: "staff", id: row.id } as const } : {}),
        ...origin,
        details: { method: "password" },
      });
      throw apiError("invalid_credentials");
    }
    await clearThrottle(ctx.db, subject);

    const face = faceOf(row);
    const stores = await storesFor(ctx.db, face);
    const choice = chooseStore(stores, body.storeId);
    // said only to somebody who proved the password
    if (!choice.allowed) throw apiError("store_scope");

    const rehashed = ctx.hasher.needsRehash(hash) ? await ctx.hasher.hash(body.password) : null;
    await withTransaction(ctx.db, async (trx) => {
      await retireCookieSession(trx, request, "staff", now);
      await trx
        .updateTable("staff_users")
        .set({ last_login_at: now, ...(rehashed ? { password_hash: rehashed } : {}) })
        .where("id", "=", row.id)
        .execute();
      const sessionId = await openStaffSession(request, reply, row.id, choice.storeId, trx);
      await audit(trx, {
        action: "staff.login",
        actor: { type: "staff", id: row.id, role: row.role },
        target: { type: "session", id: sessionId },
        storeId: choice.storeId,
        ...origin,
        details: { method: "password" },
      });
    });
    return { staff: toStaffView(face, choice.storeId, stores) };
  });

  // POST /staff/auth/logout
  routes.handle("staff.logout", {}, async ({ ctx, now, request, reply }) => {
    await withTransaction(ctx.db, async (trx) => {
      // the cookie is cleared whether or not anybody was signed in
      const session = await endSession(request, reply, "staff", { reason: "logout", db: trx });
      if (!session?.staff_id) return;
      const person = await trx.selectFrom("staff_users").select("role").where("id", "=", session.staff_id).executeTakeFirst();
      await audit(trx, {
        action: "staff.logout",
        actor: { type: "staff", id: session.staff_id, role: person?.role ?? null },
        target: { type: "session", id: session.id },
        storeId: session.store_id,
        ...requestOrigin(request),
      });
    });
  });

  // POST /staff/auth/password
  routes.handle("staff.password", { body: passwordBody }, async (input) =>
    isSetupBody(input.body) ? firstPassword(input, input.body) : changePassword(input, input.body),
  );

  // GET /staff/me
  routes.handle("staff.me", {}, async ({ staff, ctx }) => {
    return { staff: toStaffView(staff, staff.storeId, await storesFor(ctx.db, staff)) };
  });

  // PUT /staff/me/store
  routes.handle("staff.setStore", { body: setStoreBody }, async ({ staff, body, ctx, request }) => {
    const stores = await storesFor(ctx.db, staff);
    // unknown, closed, or not one of theirs: one answer
    if (!stores.some((store) => store.id === body.storeId)) throw apiError("store_scope");
    if (staff.storeId !== body.storeId) {
      await withTransaction(ctx.db, async (trx) => {
        const moved = await trx
          .updateTable("sessions")
          .set({ store_id: body.storeId })
          .where("id", "=", staff.sessionId)
          .where("revoked_at", "is", null)
          .executeTakeFirst();
        // closed between the door and here (a sign-out in another tab)
        if (Number(moved.numUpdatedRows) !== 1) throw apiError("unauthenticated");
        await audit(trx, {
          action: "staff.store_selected",
          actor: { type: "staff", id: staff.id, role: staff.role },
          target: { type: "store", id: body.storeId },
          storeId: body.storeId,
          ...requestOrigin(request),
          details: { previousStoreId: staff.storeId },
        });
      });
    }
    return { staff: toStaffView(staff, body.storeId, stores) };
  });
};

export default staffModule;
