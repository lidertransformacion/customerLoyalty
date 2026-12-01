import type { IdentityReason } from "@/src/contract/api";
import { IDENTITY_POLL_MIN_SECONDS } from "@/src/data/rules";

import { withMemberLock, type Queryable } from "../../db/tx";
import type { IdentityEventSource, IdentitySessionRow, IdentitySessionStatusValue, MemberRow } from "../../db/types";
import { documentMatchesMember, raiseToLevelTwo } from "../../domain/identity";
import type { AppContext } from "../../http/context";
import { isSandboxIdentityProvider } from "../../identity/sandbox";
import type { IdentityDecision, IdentityProviderStatus } from "../../identity/types";
import { audit, type AuditActor } from "../../lib/audit";
import { scrubPayload } from "../../payments/scrub";
import { isOpen } from "./views";

/**
 * Where a provider's word becomes a verification level. Every path that learns a session's fate
 * goes through `settleIdentity`: the webhook (after reading the decision back from the provider's
 * API), a poll from `GET /me/identity/sessions/:id`, the sandbox decision, and the server's own
 * expiry. It runs under the member's lock and:
 *
 *   - logs what was heard in `identity_events`, built from normalised fields (never a number, a
 *     name or an image), whatever it says;
 *   - moves the status forward only (the database refuses anything else); a final session stays
 *     as it is, so a replayed notice changes nothing;
 *   - on APPROVED, approves only if the document's number, hashed with the cédula key, equals the
 *     account's `cedula_hmac` (else `declined` with `cedula_mismatch`; `document_unreadable` when
 *     the provider read no number) AND, when the provider ran the Registraduría check, it was a full
 *     match (else `declined` with `registry_invalid`). Then the member is raised to level 2 (never
 *     lowered), with its audit lines, in the same transaction.
 */

export type SettleOptions = {
  source: IdentityEventSource;
  signatureOk?: boolean | null;
  actor: AuditActor;
  now: Date;
  /** The provider's id, when the path that heard it knows it and the row may not yet (a notice that beat the create). */
  providerSessionId?: string | null;
  /** Safe facts of the notice that triggered this (webhook type, event id). */
  notice?: Record<string, unknown>;
};

export async function logIdentityEvent(
  db: Queryable,
  input: {
    sessionId: string | null;
    provider: string;
    providerSessionId: string | null;
    source: IdentityEventSource;
    status: IdentityProviderStatus | null;
    signatureOk: boolean | null;
    payload: Record<string, unknown>;
    now: Date;
  },
): Promise<void> {
  await db
    .insertInto("identity_events")
    .values({
      session_id: input.sessionId,
      provider: input.provider,
      provider_session_id: input.providerSessionId ? input.providerSessionId.slice(0, 128) : null,
      source: input.source,
      status: input.status,
      signature_ok: input.source === "webhook" ? input.signatureOk : null,
      // built from normalised fields; scrubbed again as belt and braces
      payload: JSON.stringify(scrubPayload(input.payload) ?? {}),
      received_at: input.now,
    })
    .execute();
}

type Verdict = {
  status: Exclude<IdentitySessionStatusValue, "created">;
  reason: IdentityReason | null;
  cedulaMatch: boolean | null;
  documentLast4: string | null;
};

/** What an APPROVED from the provider is worth here: the cédula and the Registraduría decide. */
function judgeApproval(ctx: AppContext, session: IdentitySessionRow, member: MemberRow, decision: IdentityDecision): Verdict {
  const provider = ctx.identity;
  // the development provider has no document: it says whose it is (src/identity/sandbox.ts)
  if (decision.sandboxDocument && !ctx.env.isProduction && isSandboxIdentityProvider(provider) && provider.name === session.provider) {
    if (decision.sandboxDocument === "other") return { status: "declined", reason: "cedula_mismatch", cedulaMatch: false, documentLast4: null };
    if (decision.registryMatch && decision.registryMatch !== "full_match") return { status: "declined", reason: "registry_invalid", cedulaMatch: true, documentLast4: member.cedula_last4 };
    return { status: "approved", reason: null, cedulaMatch: true, documentLast4: member.cedula_last4 };
  }
  const read = documentMatchesMember(ctx.env.cedulaHmacKey, [decision.documentNumber, decision.personalNumber], member);
  if (!read.present) return { status: "declined", reason: "document_unreadable", cedulaMatch: null, documentLast4: null };
  if (!read.matched) return { status: "declined", reason: "cedula_mismatch", cedulaMatch: false, documentLast4: read.last4 };
  if (decision.registryMatch && decision.registryMatch !== "full_match") return { status: "declined", reason: "registry_invalid", cedulaMatch: true, documentLast4: read.last4 };
  return { status: "approved", reason: null, cedulaMatch: true, documentLast4: read.last4 };
}

/** The status a provider's word moves an open (or expired) session to, or null to leave it. */
function verdictOf(ctx: AppContext, session: IdentitySessionRow, member: MemberRow, decision: IdentityDecision): Verdict | null {
  const open = isOpen(session);
  if (!open && !(session.status === "expired" && (decision.status === "approved" || decision.status === "declined"))) return null;
  switch (decision.status) {
    case "pending":
      // the member is redoing a step; a session not yet handed over waits for the create to finish
      return session.status === "resubmission" ? { status: "pending", reason: null, cedulaMatch: null, documentLast4: null } : null;
    case "resubmission":
      return session.status === "resubmission" ? null : { status: "resubmission", reason: decision.reason ?? null, cedulaMatch: null, documentLast4: null };
    case "expired":
      return { status: "expired", reason: null, cedulaMatch: null, documentLast4: null };
    case "error":
      return { status: "error", reason: "provider_error", cedulaMatch: null, documentLast4: null };
    case "declined":
      return { status: "declined", reason: decision.reason ?? null, cedulaMatch: null, documentLast4: null };
    case "approved":
      return judgeApproval(ctx, session, member, decision);
  }
}

const FINAL = new Set(["approved", "declined", "expired", "error"]);

export async function settleIdentity(ctx: AppContext, sessionId: string, decision: IdentityDecision, options: SettleOptions): Promise<IdentitySessionRow> {
  const head = await ctx.db.selectFrom("identity_sessions").select("member_id").where("id", "=", sessionId).executeTakeFirstOrThrow();
  return withMemberLock(ctx.db, head.member_id, async (trx, member) => {
    const session = await trx.selectFrom("identity_sessions").selectAll().where("id", "=", sessionId).forUpdate().executeTakeFirstOrThrow();
    const { now } = options;
    const learned = !session.provider_session_id && options.providerSessionId ? options.providerSessionId.slice(0, 128) : null;
    const verdict = verdictOf(ctx, session, member, decision);

    await logIdentityEvent(trx, {
      sessionId,
      provider: session.provider,
      providerSessionId: options.providerSessionId ?? session.provider_session_id,
      source: options.source,
      status: decision.status,
      signatureOk: options.signatureOk ?? null,
      payload: {
        ...(options.notice ? { notice: options.notice } : {}),
        ...(decision.summary ? { provider: decision.summary } : {}),
        // keys chosen to pass `scrubPayload`, which drops anything named like a document or a cédula
        ...(decision.documentType ? { idType: decision.documentType } : {}),
        ...(decision.registryMatch ? { registryMatch: decision.registryMatch } : {}),
        verdict: verdict ? { status: verdict.status, reason: verdict.reason, matchesAccount: verdict.cedulaMatch } : null,
      },
      now,
    });

    if (!verdict) {
      if (!learned) return session;
      return trx.updateTable("identity_sessions").set({ provider_session_id: learned }).where("id", "=", sessionId).returningAll().executeTakeFirstOrThrow();
    }

    const final = FINAL.has(verdict.status);
    const decided = verdict.status === "approved" || verdict.status === "declined";
    const row = await trx
      .updateTable("identity_sessions")
      .set({
        status: verdict.status,
        reason: verdict.reason,
        decided_at: final ? now : null,
        ...(decided ? { cedula_match: verdict.cedulaMatch, document_last4: verdict.documentLast4 } : {}),
        ...(decision.documentType !== undefined && decided ? { document_type: decision.documentType ?? null } : {}),
        ...(decision.registryMatch !== undefined && decided ? { registry_match: decision.registryMatch ?? null } : {}),
        ...(learned ? { provider_session_id: learned } : {}),
      })
      .where("id", "=", sessionId)
      .returningAll()
      .executeTakeFirstOrThrow();

    if (final || verdict.status === "resubmission") {
      await audit(trx, {
        action: "identity.session_settled",
        actor: options.actor,
        target: { type: "identity_session", id: row.id },
        at: now,
        details: {
          memberId: member.id,
          provider: row.provider,
          status: row.status,
          reason: row.reason,
          via: options.source,
          ...(decided ? { cedulaMatches: row.cedula_match, registryMatch: row.registry_match, documentType: row.document_type } : {}),
        },
      });
    }

    if (row.status === "approved" && (await raiseToLevelTwo(trx, member, "provider", now))) {
      await audit(trx, {
        action: "member.identity_verified",
        actor: options.actor,
        target: { type: "member", id: member.id },
        at: now,
        details: { method: "provider", provider: row.provider, sessionId: row.id, previousLevel: member.verification_level, level: 2 },
      });
    }
    return row;
  });
}

export type WarnLog = { warn: (object: Record<string, unknown>, message: string) => void };

/**
 * A session as it stands now. While it is open: asks the provider (at most every
 * `IDENTITY_POLL_MIN_SECONDS`, always with `force`, and once more at the expiry) and settles what
 * it hears; once past `expires_at` and still open, expires it. A provider that cannot be reached is
 * not an error for the reader: the session stays as it was.
 */
export async function refreshIdentity(
  ctx: AppContext,
  session: IdentitySessionRow,
  now: Date,
  options: { force?: boolean; source?: "poll" | "sandbox"; actor: AuditActor; log: WarnLog },
): Promise<IdentitySessionRow> {
  if (!isOpen(session)) return session;
  const provider = ctx.identity && ctx.identity.name === session.provider ? ctx.identity : null;
  const pastExpiry = now.getTime() >= session.expires_at.getTime();
  let current = session;

  if (provider && current.provider_session_id && (current.status === "pending" || current.status === "resubmission")) {
    const since = new Date(now.getTime() - IDENTITY_POLL_MIN_SECONDS * 1000);
    const force = options.force === true || pastExpiry;
    // one asker per window, across requests and tasks
    const claimed = await ctx.db
      .updateTable("identity_sessions")
      .set({ last_checked_at: now })
      .where("id", "=", current.id)
      .where("status", "in", ["pending", "resubmission"])
      .$if(!force, (query) => query.where((eb) => eb.or([eb("last_checked_at", "is", null), eb("last_checked_at", "<=", since)])))
      .returning("id")
      .executeTakeFirst();
    if (claimed) {
      try {
        const decision = await provider.fetchDecision(current.provider_session_id);
        current = await settleIdentity(ctx, current.id, decision, { source: options.source ?? "poll", actor: options.actor, now });
      } catch (error) {
        // the error's name and message only: a provider's answer can quote what it holds
        options.log.warn({ identitySessionId: current.id, err: { type: error instanceof Error ? error.name : "Error", message: error instanceof Error ? error.message : String(error) } }, "identity provider unreachable");
      }
    }
  }

  if (isOpen(current) && pastExpiry) {
    current = await settleIdentity(ctx, current.id, { status: "expired", summary: { reason: "timeout" } }, { source: "expiry", actor: { type: "system" }, now });
  }
  return current;
}

/** The member's open session, refreshed (before starting another and when the identity page is read). */
export async function refreshOpenSessions(ctx: AppContext, memberId: string, now: Date, options: { actor: AuditActor; log: WarnLog }): Promise<void> {
  const open = await ctx.db.selectFrom("identity_sessions").selectAll().where("member_id", "=", memberId).where("status", "in", ["created", "pending", "resubmission"]).execute();
  for (const session of open) await refreshIdentity(ctx, session, now, options);
}
