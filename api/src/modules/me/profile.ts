import {
  REQUIRED_CONSENT_PURPOSES,
  TASTE_QUESTIONS,
  type AnyConsentPurpose,
  type ConsentPurpose,
  type MemberPurchaseView,
  type StoredMemberEvent,
  type TasteAnswerView,
  type TasteQuestion,
} from "@/src/contract/api";

import { IDENTITY_CONSENT_VERSION } from "@/src/data/rules";

import { withMemberLock, type Queryable, type Trx } from "../../db/tx";
import type { MemberRow } from "../../db/types";
import { hasConsent, storeNames, toConsentRecord, toLedgerEntryView, toRedemptionView, toStampView } from "../../domain/views";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import { apiError, invalidField } from "../../lib/errors";
import { businessDate } from "../../lib/time";
import { currentPolicy } from "../core/index";
import { memberViewNow } from "./view";

/** The member's own record: who they are, what they authorised, their taste answers, and all of it as an export. */

/* ---------- GET /me, PATCH /me ---------- */

export const getMe: Handler<"me.get"> = async ({ member, ctx, now }) => {
  return { member: await memberViewNow(ctx, member.id, now) };
};

export const updateMe: Handler<"me.update"> = async ({ member, body, ctx, now, request }) => {
  if (body.homeStoreId !== undefined && body.homeStoreId !== null) {
    const store = await ctx.db.selectFrom("stores").select(["id", "active"]).where("id", "=", body.homeStoreId).executeTakeFirst();
    if (!store?.active) throw apiError("validation_failed", { fields: { homeStoreId: "unknown" } });
  }

  await withMemberLock(ctx.db, member.id, async (trx, locked) => {
    // only what really changes is written, and only then is there something to audit
    const changed: string[] = [];
    if (body.name !== undefined && body.name !== locked.name) changed.push("name");
    if (body.homeStoreId !== undefined && body.homeStoreId !== locked.home_store_id) changed.push("homeStoreId");
    if (body.locale !== undefined && body.locale !== locked.locale) changed.push("locale");
    if (changed.length === 0) return;

    await trx
      .updateTable("members")
      .set({
        ...(changed.includes("name") ? { name: body.name ?? null } : {}),
        ...(changed.includes("homeStoreId") ? { home_store_id: body.homeStoreId ?? null } : {}),
        ...(changed.includes("locale") && body.locale ? { locale: body.locale } : {}),
      })
      .where("id", "=", locked.id)
      .execute();
    await audit(trx, {
      action: "member.profile_updated",
      actor: { type: "member", id: locked.id },
      target: { type: "member", id: locked.id },
      ...requestOrigin(request),
      // which fields, never the name itself
      details: {
        changed,
        ...(changed.includes("homeStoreId") ? { homeStoreId: body.homeStoreId ?? null } : {}),
        ...(changed.includes("locale") ? { locale: body.locale } : {}),
      },
    });
  });

  return { member: await memberViewNow(ctx, member.id, now) };
};

/* ---------- PUT /me/consents/:purpose ---------- */

/**
 * Grants or withdraws one optional purpose. The book only grows: a change is a new row with the
 * policy version in force, never an update. Saying again what already stands under the same
 * policy writes nothing (a PUT repeated is the same PUT); saying it under a newer policy does,
 * because that is a fresh answer to a new text.
 *
 * Withdrawing `personalisation` also removes what was kept under it: the taste answers, the
 * usage events tied to the member and (schema 6) their AI profile. Order lines and ratings stay
 * (they are the record of a visit), but nothing reads them for the AI profile without the consent.
 * The consent rows themselves stay, as the proof of both answers.
 *
 * Schema 11, `biometrics`: only withdrawn here (`granted: false`, a row naming the consent text
 * version). It is granted by starting an identity check (`POST /me/identity/sessions`), with the
 * text in front of the member; `granted: true` here is `422 consent_required`. Libertario keeps no
 * biometric data (the provider does, under its retention settings), so the withdrawal stops new
 * checks without a new consent and erases nothing here; a verification level already reached stays.
 */
export const setConsent: Handler<"me.setConsent"> = async ({ member, params, body, ctx, now, request }) => {
  const purpose: AnyConsentPurpose = params.purpose;
  // the required box is the condition of having an account: it is not withdrawn from a toggle
  if ((REQUIRED_CONSENT_PURPOSES as readonly AnyConsentPurpose[]).includes(purpose)) {
    throw apiError("consent_required", { fields: { purpose: "required" } });
  }
  const biometrics = purpose === "biometrics";
  if (biometrics && body.granted) throw apiError("consent_required", { fields: { purpose: "identity_start" } });

  const policy = await currentPolicy(ctx.db, now);
  // A consent row must name the text it answers; without a published policy there is none. The
  // same answer the sign-up gives for it (`409 policy_outdated`): the app reloads `/config`.
  if (!policy) throw apiError("policy_outdated", { message: "No policy is published: a consent cannot be recorded." });

  await withMemberLock(ctx.db, member.id, async (trx, locked) => {
    const current = await trx
      .selectFrom("member_consents_current")
      .select(["granted", "policy_version"])
      .where("member_id", "=", locked.id)
      .where("purpose", "=", purpose)
      .executeTakeFirst();
    const standing = current?.granted ?? false;
    if (standing === body.granted && (current === undefined ? !body.granted : current.policy_version === policy.version)) return;

    const origin = requestOrigin(request);
    await trx
      .insertInto("consents")
      .values({
        member_id: locked.id,
        purpose,
        granted: body.granted,
        policy_version: policy.version,
        source: "settings",
        session_id: member.sessionId,
        ip_prefix: origin.ipPrefix,
        user_agent: origin.userAgent,
        created_at: now,
        ...(biometrics ? { text_version: IDENTITY_CONSENT_VERSION } : {}),
      })
      .execute();

    let tasteAnswersRemoved = 0;
    let eventsRemoved = 0;
    let aiProfileRemoved = 0;
    if (purpose === "personalisation" && !body.granted) {
      tasteAnswersRemoved = Number((await trx.deleteFrom("taste_answers").where("member_id", "=", locked.id).executeTakeFirst()).numDeletedRows);
      eventsRemoved = Number((await trx.deleteFrom("member_events").where("member_id", "=", locked.id).executeTakeFirst()).numDeletedRows);
      // schema 6: the AI profile was made from the same activity, under the same permission
      aiProfileRemoved = Number((await trx.deleteFrom("member_ai_profiles").where("member_id", "=", locked.id).executeTakeFirst()).numDeletedRows);
    }

    await audit(trx, {
      action: "member.consent_changed",
      actor: { type: "member", id: locked.id },
      target: { type: "member", id: locked.id },
      ...origin,
      details: {
        purpose,
        granted: body.granted,
        policyVersion: policy.version,
        ...(purpose === "personalisation" && !body.granted ? { tasteAnswersRemoved, eventsRemoved, aiProfileRemoved } : {}),
      },
    });
  });

  return { member: await memberViewNow(ctx, member.id, now) };
};

/* ---------- PUT /me/profile-details ---------- */

/** The youngest and oldest a birth year may say, counted in Bogotá's calendar year. */
const PROFILE_MIN_AGE = 18;
const PROFILE_MAX_AGE = 100;

type ProfileChange = { changed: ("gender" | "birthYear")[]; consentGranted: boolean | null };

/**
 * Writes the two optional details as `next` says, sets `demographics_asked_at` once, and appends
 * the `demographics` consent row when the answer in force changes: granted on a save (once per
 * policy version), withdrawn on an erase (only when it stood). Under the member lock.
 */
async function writeProfileDetails(
  trx: Trx,
  locked: MemberRow,
  next: { gender: MemberRow["gender"]; birthYear: number | null; consent: "grant" | "withdraw" | null },
  origin: { sessionId: string; policyVersion: string | null; ipPrefix: string | null; userAgent: string | null; now: Date },
): Promise<ProfileChange> {
  const changed: ProfileChange["changed"] = [];
  if (next.gender !== locked.gender) changed.push("gender");
  if (next.birthYear !== locked.birth_year) changed.push("birthYear");
  if (changed.length > 0 || locked.demographics_asked_at === null) {
    await trx
      .updateTable("members")
      .set({ gender: next.gender, birth_year: next.birthYear, demographics_asked_at: locked.demographics_asked_at ?? origin.now })
      .where("id", "=", locked.id)
      .execute();
  }

  let consentGranted: boolean | null = null;
  if (next.consent !== null) {
    const current = await trx
      .selectFrom("member_consents_current")
      .select(["granted", "policy_version"])
      .where("member_id", "=", locked.id)
      .where("purpose", "=", "demographics")
      .executeTakeFirst();
    const grant = next.consent === "grant";
    // a grant is written once per policy version; a withdrawal only when a grant stands
    const stands = current?.granted === true;
    const write = grant ? !(stands && current?.policy_version === origin.policyVersion) : stands;
    // a withdrawal answers the text that was granted when no policy is in force now: erasing always works
    const policyVersion = origin.policyVersion ?? current?.policy_version ?? null;
    if (write && policyVersion !== null) {
      await trx
        .insertInto("consents")
        .values({
          member_id: locked.id,
          purpose: "demographics",
          granted: grant,
          policy_version: policyVersion,
          source: "settings",
          session_id: origin.sessionId,
          ip_prefix: origin.ipPrefix,
          user_agent: origin.userAgent,
          created_at: origin.now,
        })
        .execute();
      consentGranted = grant;
    }
  }
  return { changed, consentGranted };
}

/**
 * `PUT /me/profile-details`: the optional gender and birth year, never asked at sign-up. No route
 * flag, so a member can always decline or erase; `save` needs the flag `profile_details`.
 *
 * - `save`: `403 feature_off` (flag), `422 consent_required` (`consent` must be `true`),
 *   `409 policy_outdated` (no policy published), `400 validation_failed { birthYear }` (18 to 100
 *   years ago). Writes the fields sent (absent: unchanged; null: "Prefiero no decirlo"), marks the
 *   question as asked, and appends `demographics` granted under the policy in force unless it
 *   already stands under it. If both fields end up null it is an `erase`.
 * - `decline`: marks the question as asked. Stores nothing else, writes no consent row.
 * - `erase`: both fields to null and, if the consent stood, a withdrawal row.
 * Audit: `member.profile_updated { changed }` (which fields, never the values) and
 * `member.consent_changed { purpose: "demographics", granted }`.
 */
export const setProfileDetails: Handler<"me.setProfileDetails"> = async ({ member, body, ctx, now, request }) => {
  const policy = await currentPolicy(ctx.db, now);
  if (body.action === "save") {
    await ctx.flags.assertOn("profile_details");
    if ((body as { consent?: unknown }).consent !== true) throw apiError("consent_required", { fields: { consent: "required" } });
    if (!policy) throw apiError("policy_outdated", { message: "No policy is published: a consent cannot be recorded." });
    if (body.birthYear !== undefined && body.birthYear !== null) {
      const year = Number(businessDate(now).slice(0, 4));
      if (body.birthYear > year - PROFILE_MIN_AGE || body.birthYear < year - PROFILE_MAX_AGE) throw invalidField("birthYear", "out_of_range");
    }
  }

  const origin = requestOrigin(request);
  await withMemberLock(ctx.db, member.id, async (trx, locked) => {
    let next: { gender: MemberRow["gender"]; birthYear: number | null; consent: "grant" | "withdraw" | null };
    if (body.action === "save") {
      const gender = body.gender === undefined ? locked.gender : body.gender;
      const birthYear = body.birthYear === undefined ? locked.birth_year : body.birthYear;
      next = gender === null && birthYear === null ? { gender: null, birthYear: null, consent: "withdraw" } : { gender, birthYear, consent: "grant" };
    } else if (body.action === "erase") {
      next = { gender: null, birthYear: null, consent: "withdraw" };
    } else {
      next = { gender: locked.gender, birthYear: locked.birth_year, consent: null };
    }

    const result = await writeProfileDetails(trx, locked, next, {
      sessionId: member.sessionId,
      policyVersion: policy?.version ?? null,
      ipPrefix: origin.ipPrefix ?? null,
      userAgent: origin.userAgent ?? null,
      now,
    });
    const actor = { type: "member", id: locked.id } as const;
    const target = { type: "member", id: locked.id } as const;
    if (result.changed.length > 0) {
      await audit(trx, { action: "member.profile_updated", actor, target, ...origin, details: { changed: result.changed, action: body.action } });
    }
    if (result.consentGranted !== null) {
      await audit(trx, {
        action: "member.consent_changed",
        actor,
        target,
        ...origin,
        details: { purpose: "demographics", granted: result.consentGranted, policyVersion: policy?.version ?? null },
      });
    }
  });

  return { member: await memberViewNow(ctx, member.id, now) };
};

/* ---------- PUT /me/taste-answers ---------- */

const QUESTION_ORDER = Object.keys(TASTE_QUESTIONS) as TasteQuestion[];

/** The answers on file, in the order the questions are asked. */
export async function tasteAnswerViews(db: Queryable, memberId: string): Promise<TasteAnswerView[]> {
  const rows = await db.selectFrom("taste_answers").selectAll().where("member_id", "=", memberId).execute();
  const rank = (question: TasteQuestion, answer: string) => (TASTE_QUESTIONS[question] as readonly string[]).indexOf(answer);
  return rows
    // the order the quiz asks them, and inside a question the order of its answers
    .sort((a, b) => QUESTION_ORDER.indexOf(a.question) - QUESTION_ORDER.indexOf(b.question) || rank(a.question, a.answer) - rank(b.question, b.answer))
    // the table's checks and the request schema keep question and answer a valid pair
    .map((row) => ({ question: row.question, answer: row.answer, answeredAt: row.answered_at.toISOString() }) as TasteAnswerView);
}

/**
 * Replaces the member's answers with the ones sent (schema 5: one row per answer of a multi-choice
 * question). Only for a member who granted `personalisation`; `[]` erases them.
 */
export const setTasteAnswers: Handler<"me.setTasteAnswers"> = async ({ member, body, ctx, now, request }) => {
  await withMemberLock(ctx.db, member.id, async (trx, locked) => {
    // read under the lock: a withdrawal that is being written right now is seen
    if (!(await hasConsent(trx, locked.id, "personalisation"))) {
      throw apiError("consent_required", { fields: { personalisation: "required" } });
    }
    await trx.deleteFrom("taste_answers").where("member_id", "=", locked.id).execute();
    if (body.answers.length > 0) {
      await trx
        .insertInto("taste_answers")
        .values(body.answers.map((answer) => ({ member_id: locked.id, question: answer.question, answer: answer.answer, answered_at: now })))
        .execute();
    }
    await audit(trx, {
      action: "member.taste_answers_set",
      actor: { type: "member", id: locked.id },
      target: { type: "member", id: locked.id },
      ...requestOrigin(request),
      // which questions, never the answers: the audit log is not a second copy of the taste profile
      details: { answered: [...new Set(body.answers.map((answer) => answer.question))] },
    });
  });
  return { answers: await tasteAnswerViews(ctx.db, member.id) };
};

/* ---------- GET /me/export ---------- */

/**
 * Everything the house holds about the member, as JSON (Law 1581, access right). Whole books, oldest
 * first; contacts stay masked, as in every view. The export itself is written in the audit log.
 */
export const exportMe: Handler<"me.export"> = async ({ member, ctx, now, request }) => {
  const view = await memberViewNow(ctx, member.id, now);
  const details = view.profileDetails;
  const db = ctx.db;
  const [consents, ledger, stamps, purchases, redemptions, tasteAnswers, events] = await Promise.all([
    db.selectFrom("consents").selectAll().where("member_id", "=", member.id).orderBy("id").execute(),
    db.selectFrom("cereza_ledger").selectAll().where("member_id", "=", member.id).orderBy("id").execute(),
    // every stamp, the revoked ones too: they are part of what is held
    db.selectFrom("stamps").selectAll().where("member_id", "=", member.id).orderBy("earned_at").orderBy("id").execute(),
    db.selectFrom("purchases").selectAll().where("member_id", "=", member.id).orderBy("created_at").orderBy("id").execute(),
    db.selectFrom("redemptions").selectAll().where("member_id", "=", member.id).orderBy("created_at").orderBy("id").execute(),
    tasteAnswerViews(db, member.id),
    db.selectFrom("member_events").selectAll().where("member_id", "=", member.id).orderBy("id").execute(),
  ]);

  await audit(db, {
    action: "member.exported",
    actor: { type: "member", id: member.id },
    target: { type: "member", id: member.id },
    ...requestOrigin(request),
    details: { ledgerRows: ledger.length, purchases: purchases.length, events: events.length },
  });

  const names = await storeNames(db);
  return {
    exportedAt: now.toISOString(),
    member: view,
    consents: consents.map(toConsentRecord),
    ledger: ledger.map((entry) => toLedgerEntryView(entry, names)),
    stamps: stamps.map(toStampView),
    purchases: purchases.map(
      (row): MemberPurchaseView => ({
        id: row.id,
        storeId: row.store_id,
        businessDate: row.business_date,
        amountCop: row.amount_cop,
        cerezasEarned: row.cerezas_earned,
        stampsEarned: row.stamps_earned,
        status: row.status,
        createdAt: row.created_at.toISOString(),
      }),
    ),
    redemptions: redemptions.map(toRedemptionView),
    profileDetails: { gender: details?.gender ?? null, birthYear: details?.birthYear ?? null },
    tasteAnswers,
    events: events.map(
      (row): StoredMemberEvent => ({
        id: row.event_id,
        type: row.type,
        at: row.occurred_at.toISOString(),
        surface: row.surface,
        itemId: row.item_id,
        section: row.section,
        storeId: row.store_id,
      }),
    ),
  };
};
