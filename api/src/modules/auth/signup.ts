import { CONSENT_PURPOSES, OPTIONAL_CONSENT_PURPOSES, REQUIRED_CONSENT_PURPOSES } from "@/src/contract/api";
import { SIGNUP_TAKEN_PER_INVITE_PER_HOUR, WELCOME_BONUS, WELCOME_STAMPS, welcomeStampKey } from "@/src/data/rules";

import { sql } from "kysely";

import { lockMember, withSavepoint, withTransaction, type Queryable } from "../../db/tx";
import type { InviteCodeRow } from "../../db/types";
import { postLedger } from "../../domain/ledger";
import { findMemberByPhone } from "../../domain/members";
import { grantStamp } from "../../domain/stamps";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { normaliseInviteCode } from "../../lib/codes";
import { apiError, isUniqueViolation } from "../../lib/errors";
import { consumePhoneProof, findPhoneProof, readPhone } from "../../otp/service";
import { currentPolicy } from "../core/index";
import { memberViewNow } from "../me/view";
import { signInOnThisPhone } from "./session";

/**
 * `POST /auth/signup`: one screen, one request, one transaction.
 *
 * One door (21-Dec, Felipe; the only one since 29-Dec): the phone that just received a code, with
 * the proof `auth.codeLogin` handed back for it. No cedula, no password: the cedula comes later,
 * at the counter, for the higher levels. The order of the refusals:
 *   1. what was typed cannot be a mobile, or is of a country the house does not send to   400 / 403
 *   2. the proof is missing, spent, expired or for another number                        403 phone_proof_invalid
 *   3. the required box (adult + data treatment + terms)                                  422 consent_required
 *   4. the policy shown is not the one in force (or none is)                              409 policy_outdated
 *   5. the invite code                                                                    403 invite_required / invite_invalid
 *   6. the home store, if one was sent                                                    400 validation_failed
 *   7. the invite asked "is this number a member?" too often                               429 rate_limited
 *   8. the phone already has an account                                                   409 phone_taken
 * Nothing above 8 depends on whether the person is a member, and 8 sits behind the invite code,
 * so a stranger without a valid code cannot use the sign-up to ask "is this person a member?"
 * (and without a code to the number they cannot reach the sign-up at all). A holder of a shared
 * code still could: every 8 is audited (`member.signup_refused`, the account as target, never the
 * number) and, after `SIGNUP_TAKEN_PER_INVITE_PER_HOUR` of them in an hour, the invite answers 7
 * to every sign-up until the hour has passed (30-Nov review, N5).
 */

/** `429 rate_limited` while this invite has heard "taken" too often in the last hour. */
async function assertInviteNotProbing(db: Queryable, inviteId: string, now: Date): Promise<void> {
  const hourAgo = new Date(now.getTime() - 3_600_000);
  const refused = await db
    .selectFrom("audit_log")
    .select((eb) => [eb.fn.countAll<string>().as("n"), eb.fn.min("at").as("oldest")])
    .where("action", "=", "member.signup_refused")
    .where("at", ">", hourAgo)
    .where(sql<boolean>`details->>'inviteCodeId' = ${inviteId}`)
    .executeTakeFirstOrThrow();
  if (Number(refused.n) < SIGNUP_TAKEN_PER_INVITE_PER_HOUR) return;
  const until = refused.oldest ? refused.oldest.getTime() + 3_600_000 : now.getTime() + 3_600_000;
  throw apiError("rate_limited", { retryAfter: Math.max(1, Math.ceil((until - now.getTime()) / 1000)) });
}

/** The code as the table holds it, if it can still be used at this instant. Read-only: the use is counted inside the transaction. */
async function usableInvite(db: Queryable, code: string, now: Date): Promise<InviteCodeRow | null> {
  const row = await db.selectFrom("invite_codes").selectAll().where("code", "=", code).executeTakeFirst();
  if (!row || !row.active) return null;
  if (row.expires_at && row.expires_at <= now) return null;
  if (row.uses >= row.max_uses) return null;
  return row;
}

export const signup: Handler<"auth.signup"> = async ({ body, ctx, now, request, reply }) => {
  // the door: the phone, read as the code request read it, and the proof that it received the code
  const phone = readPhone(ctx, body.phone, undefined);
  const proof = await findPhoneProof(ctx, ctx.db, body.phoneProof, phone, now);
  if (!proof) throw apiError("phone_proof_invalid");

  if (!REQUIRED_CONSENT_PURPOSES.every((purpose) => body.consents[purpose] === true)) {
    throw apiError("consent_required", { fields: { consents: "required" } });
  }

  // No policy published yet: nothing the member could have accepted is in force.
  const policy = await currentPolicy(ctx.db, now);
  if (!policy || policy.version !== body.policyVersion) throw apiError("policy_outdated");

  const flags = await ctx.flags.all();
  const typedInvite = body.inviteCode ? normaliseInviteCode(body.inviteCode) : "";
  if (flags.invite_required && !typedInvite) throw apiError("invite_required");
  const invite = typedInvite ? await usableInvite(ctx.db, typedInvite, now) : null;
  if (flags.invite_required && !invite) throw apiError("invite_invalid");

  // The member's own choice first; otherwise the store of the cohort the invite belongs to.
  let homeStoreId: string | null = null;
  if (body.homeStoreId !== undefined) {
    const store = await ctx.db.selectFrom("stores").select(["id", "active"]).where("id", "=", body.homeStoreId).executeTakeFirst();
    if (!store?.active) throw apiError("validation_failed", { fields: { homeStoreId: "unknown" } });
    homeStoreId = store.id;
  } else if (invite?.store_id) {
    const store = await ctx.db.selectFrom("stores").select(["id", "active"]).where("id", "=", invite.store_id).executeTakeFirst();
    homeStoreId = store?.active ? store.id : null;
  }

  if (invite) await assertInviteNotProbing(ctx.db, invite.id, now);
  const byPhone = await findMemberByPhone(ctx.db, phone.e164);
  if (byPhone) {
    // committed before the answer: the line is what the allowance above counts
    await audit(ctx.db, {
      action: "member.signup_refused",
      // nobody signed in: a sign-up attempt has a type and no one to name
      actor: { type: "member", id: null },
      target: { type: "member", id: byPhone.member.id },
      ...requestOrigin(request),
      details: { reason: "phone_taken", inviteCodeId: invite?.id ?? null },
      at: now,
    });
    throw apiError("phone_taken");
  }

  const accepted = CONSENT_PURPOSES.filter((purpose) => body.consents[purpose] === true);
  const origin = requestOrigin(request);

  const memberId = await withTransaction(ctx.db, async (trx) => {
    // The invite first: the use is counted in one statement, so two sign-ups racing for the last
    // use take turns on the row and the second finds it spent. A failure further down rolls the
    // count back with everything else.
    let inviteId: string | null = null;
    if (invite) {
      const used = await trx
        .updateTable("invite_codes")
        .set((eb) => ({ uses: eb("uses", "+", 1) }))
        .where("id", "=", invite.id)
        .where("active", "=", true)
        .where((eb) => eb.or([eb("expires_at", "is", null), eb("expires_at", ">", now)]))
        .whereRef("uses", "<", "max_uses")
        .returning("id")
        .executeTakeFirst();
      if (used) inviteId = used.id;
      else if (flags.invite_required) throw apiError("invite_invalid");
    }

    const member = await trx
      .insertInto("members")
      .values({
        name: body.name,
        cedula_hmac: null,
        cedula_last4: null,
        password_hash: null,
        password_changed_at: now,
        home_store_id: homeStoreId,
        locale: body.locale ?? "es",
        invite_code_id: inviteId,
        created_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    // nobody else can see the row yet; the lock is taken all the same, before anything is written for the member
    await lockMember(trx, member.id);

    // the proof is spent for this member: a second sign-up with it finds it used and rolls back
    await consumePhoneProof(trx, proof.id, member.id, now);

    // the phone, as the member's live contact and the door of the account: verified, it just received the code
    let contactId: string;
    try {
      contactId = (
        await withSavepoint(trx, () =>
          trx.insertInto("member_contacts").values({ member_id: member.id, kind: "phone", value: phone.e164, verified_at: now, created_at: now }).returning("id").executeTakeFirstOrThrow(),
        )
      ).id;
    } catch (error) {
      // the same phone signing up twice at once: the unique index decides, the loser is told
      if (isUniqueViolation(error, "member_contacts_phone_identity")) throw apiError("phone_taken");
      throw error;
    }

    const sessionId = await signInOnThisPhone(trx, request, reply, member.id, now);

    await trx
      .insertInto("consents")
      .values(
        accepted.map((purpose) => ({
          member_id: member.id,
          purpose,
          granted: true,
          policy_version: policy.version,
          source: "signup" as const,
          session_id: sessionId,
          ip_prefix: origin.ipPrefix,
          user_agent: origin.userAgent,
          created_at: now,
        })),
      )
      .execute();

    await postLedger(trx, member.id, {
      kind: "welcome",
      delta: WELCOME_BONUS,
      sourceType: "signup",
      sourceId: member.id,
      actor: { type: "system" },
      at: now,
    });
    for (let index = 0; index < WELCOME_STAMPS; index += 1) {
      // no bonus for these: the welcome is the hundred cerezas above
      await grantStamp(trx, { memberId: member.id, family: "welcome", key: welcomeStampKey(index), now });
    }

    await audit(trx, { action: "member.phone_verified", actor: { type: "member", id: member.id }, target: { type: "member", id: member.id }, ...origin, details: { contactId, via: "signup", proofId: proof.id }, at: now });
    await audit(trx, {
      action: "member.signup",
      actor: { type: "member", id: member.id },
      target: { type: "member", id: member.id },
      ...origin,
      details: {
        policyVersion: policy.version,
        inviteCodeId: inviteId,
        homeStoreId,
        door: "phone",
        proofId: proof.id,
        optionalPurposes: OPTIONAL_CONSENT_PURPOSES.filter((purpose) => body.consents[purpose] === true),
      },
    });
    return member.id;
  });

  return { member: await memberViewNow(ctx, memberId, now) };
};
