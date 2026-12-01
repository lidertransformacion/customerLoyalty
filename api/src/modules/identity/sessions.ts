import { API_PREFIX, type StartIdentityResponse } from "@/src/contract/api";
import { IDENTITY_ATTEMPTS_PER_DAY, IDENTITY_CONSENT_VERSION, IDENTITY_SESSION_EXPIRY_MINUTES } from "@/src/data/rules";

import { withMemberLock, type Queryable } from "../../db/tx";
import type { IdentitySessionRow } from "../../db/types";
import { requestOrigin } from "../../http/auth";
import type { AppContext } from "../../http/context";
import type { Handler } from "../../http/route";
import { isSandboxIdentityProvider } from "../../identity/sandbox";
import type { IdentityProvider, IdentitySessionStart } from "../../identity/types";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { addMinutes } from "../../lib/time";
import { currentPolicy } from "../core";
import { logIdentityEvent, refreshIdentity, refreshOpenSessions, settleIdentity } from "./settle";
import { attemptsLeft, attemptsToday, isOpen, latestSession, openSession, secondsToTomorrow, toSessionView } from "./views";

/**
 * The member's side of identity verification (schema 11). Decisions, written down once:
 *
 * - CONSENT. `acceptBiometrics` must be `true` and `consentVersion` the current
 *   `IDENTITY_CONSENT_VERSION`, else `422 consent_required` (`fields.acceptBiometrics: "required"`
 *   or `fields.consentVersion: "outdated"`). A new session appends a `consents` row
 *   (`biometrics`, granted, the policy in force, `text_version`), and the session points at it.
 *   Withdrawing is `PUT /me/consents/biometrics` `{ granted: false }` (another row).
 * - ONE SESSION OPEN AT A TIME. While one is `created`, `pending` or `resubmission`, starting
 *   again (with any key) answers THAT session and its redirect, after asking the provider about it:
 *   no second attempt is spent and no second consent row is written. A member asked to repeat a
 *   step goes back to the same provider session, which is how providers model it.
 * - ATTEMPTS. `IDENTITY_ATTEMPTS_PER_DAY` (3) new sessions per Bogotá day, each one paid at the
 *   provider; past them `429 identity_attempts_exhausted` with `retryAfter` until midnight. A start
 *   the provider refused (nothing was created there) does not count.
 * - EXPIRY. An open session older than `IDENTITY_SESSION_EXPIRY_MINUTES` (60) is expired on the
 *   next read, after one last question to the provider. A later decision still settles it.
 * - ALREADY AT LEVEL 2: `409 identity_already_verified`.
 * - IDEMPOTENT. The same `Idempotency-Key` returns the first session and its redirect.
 * - A PROVIDER THAT FAILS while starting leaves the session `error` (`provider_error`) and answers
 *   201 with `next: { kind: "none" }`.
 * - NO PROVIDER configured: `403 feature_off` with `details.flag: "identity_verification"`, the same
 *   answer as the flag being off.
 */

function memberActor(id: string) {
  return { type: "member" as const, id };
}

function noProvider(): never {
  throw apiError("feature_off", { message: "No identity provider is configured on this server.", details: { flag: "identity_verification" } });
}

/** Where the provider sends the member back: the app's page of that session. */
export function returnUrlOf(ctx: AppContext, sessionId: string): string {
  return `${ctx.env.publicOrigin}/home/verificar/${sessionId}`;
}

/** Where the provider's server posts its notices. */
export function webhookUrlOf(ctx: AppContext, provider: IdentityProvider): string {
  return `${ctx.env.publicOrigin}${API_PREFIX}/identity/webhook/${provider.name}`;
}

function nextOf(row: IdentitySessionRow): StartIdentityResponse["next"] {
  return (row.status === "pending" || row.status === "resubmission") && row.redirect_url ? { kind: "redirect", url: row.redirect_url } : { kind: "none" };
}

function answerOf(row: IdentitySessionRow): StartIdentityResponse {
  return { session: toSessionView(row), next: nextOf(row) };
}

async function byKey(db: Queryable, memberId: string, key: string): Promise<IdentitySessionRow | undefined> {
  return db.selectFrom("identity_sessions").selectAll().where("member_id", "=", memberId).where("idempotency_key", "=", key).executeTakeFirst();
}

async function levelOf(ctx: AppContext, memberId: string) {
  return (await ctx.db.selectFrom("members").select("verification_level").where("id", "=", memberId).executeTakeFirstOrThrow()).verification_level;
}

/* ---------- GET /me/identity ---------- */

export const getIdentity: Handler<"identity.get"> = async ({ member, ctx, now, request }) => {
  await refreshOpenSessions(ctx, member.id, now, { actor: memberActor(member.id), log: request.log });
  const flags = await ctx.flags.all();
  const latest = await latestSession(ctx.db, member.id);
  return {
    identity: {
      verificationLevel: await levelOf(ctx, member.id),
      enabled: flags.identity_verification && ctx.identity !== null,
      provider: ctx.identity?.name ?? null,
      latest: latest ? toSessionView(latest) : null,
      attemptsLeftToday: attemptsLeft(await attemptsToday(ctx.db, member.id, now)),
      consentVersion: IDENTITY_CONSENT_VERSION,
    },
  };
};

/* ---------- POST /me/identity/sessions ---------- */

export const startIdentity: Handler<"identity.start"> = async ({ member, body, idempotencyKey, ctx, now, request }) => {
  const provider = ctx.identity ?? noProvider();

  const first = await byKey(ctx.db, member.id, idempotencyKey);
  if (first) return answerOf(first);

  if (body.acceptBiometrics !== true) throw apiError("consent_required", { fields: { acceptBiometrics: "required" } });
  if (body.consentVersion !== IDENTITY_CONSENT_VERSION) throw apiError("consent_required", { fields: { consentVersion: "outdated" } });

  // a decided or stale session gets out of the way before the one-at-a-time rule is applied
  await refreshOpenSessions(ctx, member.id, now, { actor: memberActor(member.id), log: request.log });

  const policy = await currentPolicy(ctx.db, now);
  // a consent row names the policy in force; without one there is none to name
  if (!policy) throw apiError("policy_outdated", { message: "No policy is published: a consent cannot be recorded." });

  const created = await withMemberLock(ctx.db, member.id, async (trx, locked) => {
    const again = await byKey(trx, locked.id, idempotencyKey);
    if (again) return { existing: again };
    if (locked.verification_level >= 2) throw apiError("identity_already_verified");
    const open = await openSession(trx, locked.id);
    if (open) return { existing: open };
    if ((await attemptsToday(trx, locked.id, now)) >= IDENTITY_ATTEMPTS_PER_DAY) {
      throw apiError("identity_attempts_exhausted", { retryAfter: secondsToTomorrow(now) });
    }

    const origin = requestOrigin(request);
    const consent = await trx
      .insertInto("consents")
      .values({
        member_id: locked.id,
        purpose: "biometrics",
        granted: true,
        policy_version: policy.version,
        text_version: IDENTITY_CONSENT_VERSION,
        source: "settings",
        session_id: member.sessionId,
        ip_prefix: origin.ipPrefix,
        user_agent: origin.userAgent,
        created_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const row = await trx
      .insertInto("identity_sessions")
      .values({
        member_id: locked.id,
        provider: provider.name,
        consent_version: IDENTITY_CONSENT_VERSION,
        consent_id: consent.id,
        idempotency_key: idempotencyKey,
        created_at: now,
        expires_at: addMinutes(now, IDENTITY_SESSION_EXPIRY_MINUTES),
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, {
      action: "member.consent_changed",
      actor: memberActor(locked.id),
      target: { type: "member", id: locked.id },
      ...origin,
      at: now,
      details: { purpose: "biometrics", granted: true, policyVersion: policy.version, textVersion: IDENTITY_CONSENT_VERSION },
    });
    await audit(trx, {
      action: "identity.session_started",
      actor: memberActor(locked.id),
      target: { type: "identity_session", id: row.id },
      ...origin,
      at: now,
      details: { memberId: locked.id, provider: provider.name, consentVersion: IDENTITY_CONSENT_VERSION },
    });
    return { row };
  });
  if (created.existing) return answerOf(created.existing);
  const row = created.row;
  if (!row) throw new Error("unreachable: a new session or an existing one");

  // the provider is called outside the transaction: a slow provider must not hold the member's lock
  let start: IdentitySessionStart;
  try {
    start = await provider.createSession({
      sessionId: row.id,
      memberRef: member.id,
      callbackUrl: webhookUrlOf(ctx, provider),
      returnUrl: returnUrlOf(ctx, row.id),
      expiresInSeconds: IDENTITY_SESSION_EXPIRY_MINUTES * 60,
    });
  } catch (error) {
    request.log.warn({ identitySessionId: row.id, err: { type: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } }, "identity provider refused the session");
    const failed = await settleIdentity(ctx, row.id, { status: "error", summary: { stage: "create" } }, { source: "create", actor: memberActor(member.id), now });
    return answerOf(failed);
  }

  const sent = await ctx.db
    .updateTable("identity_sessions")
    .set({ status: "pending", provider_session_id: start.providerSessionId.slice(0, 128), redirect_url: start.redirectUrl, last_checked_at: now })
    .where("id", "=", row.id)
    .where("status", "=", "created")
    .returningAll()
    .executeTakeFirst();
  await logIdentityEvent(ctx.db, { sessionId: row.id, provider: provider.name, providerSessionId: start.providerSessionId, source: "create", status: "pending", signatureOk: null, payload: {}, now });
  // a notice can beat us here (it found the session by our id): answer what it decided
  const current = sent ?? (await ctx.db.selectFrom("identity_sessions").selectAll().where("id", "=", row.id).executeTakeFirstOrThrow());
  return { session: toSessionView(current), next: sent ? { kind: "redirect", url: start.redirectUrl } : nextOf(current) };
};

/* ---------- GET /me/identity/sessions/:id and the sandbox ---------- */

async function ownSession(ctx: AppContext, memberId: string, id: string): Promise<IdentitySessionRow> {
  const row = await ctx.db.selectFrom("identity_sessions").selectAll().where("id", "=", id).where("member_id", "=", memberId).executeTakeFirst();
  // another member's session does not exist for this one
  if (!row) throw apiError("not_found");
  return row;
}

export const getSession: Handler<"identity.session"> = async ({ member, params, ctx, now, request }) => {
  const row = await ownSession(ctx, member.id, params.id);
  const current = await refreshIdentity(ctx, row, now, { actor: memberActor(member.id), log: request.log });
  return { session: toSessionView(current), verificationLevel: await levelOf(ctx, member.id) };
};

export const sandboxDecide: Handler<"identity.sandboxDecide"> = async ({ member, params, body, ctx, now, request }) => {
  const provider = ctx.identity;
  // outside development the route does not exist
  if (!isSandboxIdentityProvider(provider) || ctx.env.isProduction) throw apiError("not_found");
  const row = await ownSession(ctx, member.id, params.id);
  if (row.provider !== provider.name) throw apiError("not_found");
  let current = row;
  if (isOpen(row) && row.provider_session_id) {
    provider.decide(row.provider_session_id, body.outcome, body.reason);
    current = await refreshIdentity(ctx, row, now, { force: true, source: "sandbox", actor: memberActor(member.id), log: request.log });
  }
  // already decided: the same answer again
  return { session: toSessionView(current), verificationLevel: await levelOf(ctx, member.id) };
};
