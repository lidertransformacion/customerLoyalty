import type { FastifyRequest } from "fastify";
import { sql } from "kysely";

import type { IdentifiedBy, ResolvePurpose, ScanInput } from "@/src/contract/api";
import { TYPED_CEDULA_MISSES_PER_HOUR } from "@/src/data/rules";

import type { Db } from "../../db/client";
import { lockMember, withTransaction, type Queryable, type Trx } from "../../db/tx";
import type { MemberRow } from "../../db/types";
import { cedulaMatchesMember, findMemberByCedula, findMemberById } from "../../domain/members";
import { expireStaleRedemptions, settleRedemptions } from "../../domain/redemptions";
import { issuePasswordReset } from "../../domain/resets";
import { counterName } from "../../domain/views";
import { requestOrigin, type AuthedStaff } from "../../http/auth";
import type { AppContext } from "../../http/context";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { isCandidateRef, type PresenceVia } from "../../lib/countertoken";
import { apiError } from "../../lib/errors";
import { revokeAllSessions } from "../../lib/session";
import { addHours } from "../../lib/time";
import { counterMemberView, memberNow, storeOf } from "./view";

/**
 * Finding a member at the counter, "cédula vista" and the reset code.
 *
 * A typed cedula is the one place where the counter can ask "does this number have an account?".
 * The contract answers it (`404 member_not_found`), so the answer cannot be hidden; what is kept
 * small is how often one person may hear "no": see `assertTypedCedulaAllowed`. A QR that is not
 * ours, or whose member is gone, is `400 token_invalid` and nothing else.
 *
 * Everything a staff member does with a typed cedula runs inside `withStaffTurn`, one at a time
 * per person, so the allowance of misses and the three reset codes a day are counted exactly even
 * when the requests arrive together. Lock order, always: the staff member's turn, then the member.
 */

/**
 * What a typed cedula was for, as `details.purpose` of `counter.member_resolved` spells it. A
 * resolve uses the contract's own words (`ResolvePurpose`: `identify`, `redeem`), so one line of
 * the audit log reads the same whether the member was found by the QR or by the number.
 */
type CedulaPurpose = Extract<ResolvePurpose, "identify"> | "id_seen" | "password_reset";

/**
 * One request at a time per staff member. `FOR NO KEY UPDATE` on their own row: it makes two
 * requests of the same person take turns and does not make a purchase wait, whose foreign key to
 * `staff_users` only needs the key to stay.
 */
export function withStaffTurn<T>(db: Db, staffId: string, work: (trx: Trx) => Promise<T>): Promise<T> {
  return withTransaction(db, async (trx) => {
    await trx.selectFrom("staff_users").select("id").where("id", "=", staffId).forNoKeyUpdate().executeTakeFirst();
    return work(trx);
  });
}

/**
 * Refuses a typed cedula while this staff member is over the hourly allowance of misses. Call it
 * inside `withStaffTurn`. The count is the audit log's own (`counter.member_resolved` with
 * `found: false`), so there is no second book to keep. Those lines are written with the handler's
 * `now` (`auditMiss` passes `at`), so the hour is counted on one clock.
 */
async function assertTypedCedulaAllowed(trx: Trx, staffId: string, now: Date): Promise<void> {
  const misses = await trx
    .selectFrom("audit_log")
    .select((eb) => [eb.fn.countAll<string>().as("n"), eb.fn.min("at").as("oldest")])
    .where("actor_id", "=", staffId)
    .where("action", "=", "counter.member_resolved")
    .where("at", ">", addHours(now, -1))
    .where(sql<boolean>`details->>'found' = 'false'`)
    .executeTakeFirstOrThrow();
  if (Number(misses.n) < TYPED_CEDULA_MISSES_PER_HOUR) return;
  const until = misses.oldest ? addHours(misses.oldest, 1) : addHours(now, 1);
  throw apiError("rate_limited", { retryAfter: Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000)) });
}

type Acting = { ctx: AppContext; staff: AuthedStaff; storeId: string; request: FastifyRequest; now: Date };

/**
 * `403 self_redemption_blocked` when the account is the one with this staff member's own cedula
 * (30-Nov review, S5): nobody vouches for their own document nor issues their own reset code.
 */
function assertNotOwnAccount(staff: Pick<AuthedStaff, "cedulaHmac">, member: Pick<MemberRow, "cedula_hmac">): void {
  const own = staff.cedulaHmac;
  if (own && own.length === member.cedula_hmac.length && own.equals(member.cedula_hmac)) throw apiError("self_redemption_blocked");
}

/** The line a typed cedula that matched nobody leaves: who, where and what for. Never the number. */
async function auditMiss(db: Queryable, by: Acting, purpose: CedulaPurpose, memberId?: string): Promise<void> {
  await audit(db, {
    action: "counter.member_resolved",
    actor: { type: "staff", id: by.staff.id, role: by.staff.role },
    ...(memberId ? { target: { type: "member", id: memberId } as const } : {}),
    storeId: by.storeId,
    ...requestOrigin(by.request),
    details: { identifiedBy: "cedula", found: false, purpose },
    // the allowance is counted from these lines against `now`: same clock on both sides
    at: by.now,
  });
}

/**
 * The live account behind a typed cedula, or null after writing the line of the miss. Inside
 * `withStaffTurn`. Throws `400 validation_failed` for what cannot be a cedula and
 * `429 rate_limited` over the allowance. The caller answers `404 member_not_found` for null AFTER
 * the transaction, so the line of the miss is committed.
 */
async function memberByTypedCedula(trx: Trx, by: Acting, cedula: string, purpose: CedulaPurpose, now: Date): Promise<MemberRow | null> {
  await assertTypedCedulaAllowed(trx, by.staff.id, now);
  const { member } = await findMemberByCedula(trx, by.ctx.env.cedulaHmacKey, cedula);
  if (!member) await auditMiss(trx, by, purpose);
  return member;
}

/**
 * Who the counter expected the QR to belong to, from `expect`: a candidateRef of a search hit
 * (`LBC1.`) or the memberRef of a member already on screen. Throws `400 member_ref_invalid` or
 * `410 member_ref_expired` for either. `via` is how that member was found before the code.
 */
function expectedMember(ctx: AppContext, expect: string, holder: { staffId: string; storeId: string }, now: Date): { memberId: string; via: PresenceVia } {
  if (isCandidateRef(expect)) {
    const candidate = ctx.tokens.verifyCandidateRef(expect, holder, now);
    return { memberId: candidate.memberId, via: candidate.by };
  }
  const ref = ctx.tokens.verifyMemberRef(expect, holder, now);
  return { memberId: ref.memberId, via: ref.identifiedBy === "qr" ? "scan" : "cedula" };
}

/**
 * `POST /counter/members/resolve`
 *
 * - `{ cedula }`: exact match on the keyed hash, as before. Never a presenceRef.
 * - `{ token }` (the QR), with `purpose` `identify` (default) or `redeem`, an optional `expect` and
 *   the declared `input` (`camera` by default). With `expect`, the QR must belong to that member:
 *   otherwise `422 presence_mismatch`, audited with the expected member as target and
 *   `found: true`, so it does not eat the allowance of typed cedulas. With `purpose: "redeem"`
 *   (flags `redeem` and `counter_redeem`, else `403 feature_off`) the answer also carries a
 *   `presenceRef`: three minutes, this cashier and store, the proof of this very code inside. It
 *   is what `POST /counter/redemptions` spends.
 */
export const resolveMember: Handler<"counter.resolve"> = async ({ staff, storeId, body, ctx, now, request }) => {
  const store = await storeOf(ctx.db, storeId);
  const holder = { staffId: staff.id, storeId };
  let member: MemberRow;
  let identifiedBy: IdentifiedBy;
  let purpose: ResolvePurpose = "identify";
  let qr: { proof: Buffer; via: PresenceVia; input: ScanInput; matched: boolean | null } | null = null;

  if ("token" in body) {
    purpose = body.purpose ?? "identify";
    // a code shown to earn never silently becomes the authority to spend: the till says so, and both switches must be on
    if (purpose === "redeem") {
      await ctx.flags.assertOn("redeem");
      await ctx.flags.assertOn("counter_redeem");
    }
    // `400 token_invalid` or `410 token_expired`
    const { memberId, proof } = ctx.tokens.verifyCounterToken(body.token, now);
    const input: ScanInput = body.input ?? "camera";
    const expected = body.expect === undefined ? null : expectedMember(ctx, body.expect, holder, now);
    if (expected && expected.memberId !== memberId) {
      await audit(ctx.db, {
        action: "counter.member_resolved",
        actor: { type: "staff", id: staff.id, role: staff.role },
        target: { type: "member", id: expected.memberId },
        storeId,
        ...requestOrigin(request),
        details: { identifiedBy: "qr", found: true, matched: false, purpose, via: expected.via, input },
      });
      throw apiError("presence_mismatch");
    }
    const found = await findMemberById(ctx.db, memberId);
    // a real QR of an account that was deleted since: not one of ours any more
    if (!found) throw apiError("token_invalid");
    member = found;
    identifiedBy = "qr";
    qr = { proof, via: expected?.via ?? "scan", input, matched: expected ? true : null };
  } else {
    const by: Acting = { ctx, staff, storeId, request, now };
    const found = await withStaffTurn(ctx.db, staff.id, (trx) => memberByTypedCedula(trx, by, body.cedula, "identify", now));
    if (!found) throw apiError("member_not_found");
    member = found;
    identifiedBy = "cedula";
  }

  // a hold whose ten minutes ran out gives its cerezas back before the counter reads the balance
  if (await settleRedemptions(ctx.db, member.id, now)) member = await memberNow(ctx.db, member.id);

  const ref = ctx.tokens.issueMemberRef({ memberId: member.id, staffId: staff.id, storeId, identifiedBy }, now);
  const presence =
    qr && purpose === "redeem"
      ? ctx.tokens.issuePresenceRef({ memberId: member.id, staffId: staff.id, storeId, proof: qr.proof, via: qr.via, input: qr.input }, now)
      : null;
  await audit(ctx.db, {
    action: "counter.member_resolved",
    actor: { type: "staff", id: staff.id, role: staff.role },
    target: { type: "member", id: member.id },
    storeId,
    ...requestOrigin(request),
    details: {
      identifiedBy,
      found: true,
      purpose,
      ...(qr ? { via: qr.via, input: qr.input } : {}),
      ...(qr && qr.matched !== null ? { matched: qr.matched } : {}),
    },
  });
  return {
    memberRef: ref.memberRef,
    expiresAt: ref.expiresAt.toISOString(),
    identifiedBy,
    member: await counterMemberView(ctx.db, member, store, now, await ctx.flags.all()),
    ...(presence ? { presenceRef: presence.presenceRef, presenceExpiresAt: presence.expiresAt.toISOString() } : {}),
  };
};

/** `POST /counter/members/id-seen` (lead or admin): the document in hand against the account. Level 1. */
export const markIdSeen: Handler<"counter.idSeen"> = async ({ staff, storeId, body, ctx, now, request }) => {
  const ref = ctx.tokens.verifyMemberRef(body.memberRef, { staffId: staff.id, storeId }, now);
  const store = await storeOf(ctx.db, storeId);
  const flags = await ctx.flags.all();
  const by: Acting = { ctx, staff, storeId, request, now };

  const view = await withStaffTurn(ctx.db, staff.id, async (trx) => {
    // a wrong number here is a guess at the cedula of somebody resolved by QR: same allowance
    await assertTypedCedulaAllowed(trx, staff.id, now);
    const member = await lockMember(trx, ref.memberId);
    if (!cedulaMatchesMember(ctx.env.cedulaHmacKey, body.cedula, member)) {
      // returned, not thrown: the line must be committed for the allowance to count it
      await auditMiss(trx, by, "id_seen", member.id);
      return null;
    }
    if (member.status !== "active") throw apiError("account_suspended");
    assertNotOwnAccount(staff, member);
    await expireStaleRedemptions(trx, member.id, now);
    // seen once is seen: a second tick changes nothing and keeps who saw it first
    if (member.verification_level < 1) {
      await trx
        .updateTable("members")
        .set({ verification_level: 1, id_seen_at: now, id_seen_by: staff.id, id_seen_store_id: storeId })
        .where("id", "=", member.id)
        .execute();
      await audit(trx, {
        action: "member.id_seen",
        actor: { type: "staff", id: staff.id, role: staff.role },
        target: { type: "member", id: member.id },
        storeId,
        ...requestOrigin(request),
        details: { identifiedBy: ref.identifiedBy, previousLevel: member.verification_level, level: 1 },
      });
    }
    return counterMemberView(trx, await memberNow(trx, member.id), store, now, flags);
  });
  if (!view) throw apiError("cedula_mismatch");
  return { member: view };
};

/**
 * `POST /counter/password-resets` (lead or admin): a single-use code, never a password.
 * The account is the one behind the cedula typed from the document; issuing closes every session
 * of the member at once (a lost phone is signed out now, not when the code is used). The new
 * password, and the 24 hours without redemptions, come when the member redeems the code
 * (`POST /auth/password-reset/consume`).
 */
export const issueResetCode: Handler<"counter.passwordReset"> = async ({ staff, storeId, body, ctx, now, request }) => {
  const { checks } = body;
  // before the lookup: without the three ticks nobody learns whether the number has an account
  if (!(checks.originalDocument && checks.photoMatches && checks.nameMatches)) throw apiError("checks_incomplete");
  const by: Acting = { ctx, staff, storeId, request, now };

  // under the staff member's turn: "three codes a day" is counted by one request at a time
  const issued = await withStaffTurn(ctx.db, staff.id, async (trx) => {
    const found = await memberByTypedCedula(trx, by, body.cedula, "password_reset", now);
    if (!found) return null;
    const member = await lockMember(trx, found.id);
    if (member.status !== "active") throw apiError("account_suspended");
    assertNotOwnAccount(staff, member);
    // `429 reset_limit`: three a day per staff member, and the member's 24 hours after a used code
    const reset = await issuePasswordReset(trx, {
      member,
      staffId: staff.id,
      storeId,
      checks,
      keys: { passwordPepper: ctx.env.passwordPepper },
      now,
    });
    const sessionsClosed = await revokeAllSessions(trx, { memberId: member.id }, "password_reset_issued", now);
    await audit(trx, {
      action: "member.password_reset_issued",
      actor: { type: "staff", id: staff.id, role: staff.role },
      target: { type: "member", id: member.id },
      storeId,
      ...requestOrigin(request),
      details: { resetId: reset.id, checks, expiresAt: reset.expiresAt.toISOString(), sessionsClosed },
    });
    return { code: reset.code, expiresAt: reset.expiresAt.toISOString(), memberFirstName: counterName(member.name).firstName };
  });
  if (!issued) throw apiError("member_not_found");
  return issued;
};
