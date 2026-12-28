import type { AuditAction, AuditActorType, StaffRole } from "@/src/contract/api";

import type { Queryable } from "../db/tx";

/**
 * The audit log: who did what, to what, where and when. Append-only in the database.
 *
 * Write it in the same transaction as the change it describes, so there is never a change
 * without its line nor a line without its change.
 *
 * `details` holds references and counts (ids, amounts, a reason code, which checks were ticked).
 * It never holds a cedula, a password, a code, a token or a contact: `audit` refuses those keys
 * outright, and refuses a value that looks like a cedula under any other key, because a log that
 * leaks is worse than a log that is missing a field.
 */

export type AuditActor =
  | { type: "member"; id: string | null }
  | { type: "staff"; id: string | null; role?: StaffRole | null }
  | { type: "system" };

/**
 * What an audit row can be about. One spelling each, because the admin's audit screen filters
 * by it and four modules write it.
 */
export type AuditTargetType =
  | "member"
  | "staff"
  | "purchase"
  | "redemption"
  | "store"
  | "invite_code"
  | "flag"
  | "policy"
  | "campaign"
  | "session"
  /** 0002: the reward whose peso value was set (`reward.value_set`); the id is the reward id. */
  | "reward"
  /** 0004: an order from the menu (`order.*`); the id is the order id. */
  | "order"
  /** 0006: a feedback alert (`feedback.alert_attended`); the id is the alert id. */
  | "feedback_alert"
  /** 0007: a version of the rules of the cards (`tier.config_changed`); the id is the version. */
  | "tier_config"
  /** 0009: a top-up of the wallet (`wallet.topup_*`); the id is the top-up id. */
  | "topup"
  /** 0011: an identity check at a provider (`identity.session_*`); the id is the session id. */
  | "identity_session"
  /** 0017: a table held from the app (`member.booking_*`); the id is the booking id. */
  | "booking"
  /** 0017: stars for a product (`member.product_rated`); the id is the rating row's id. */
  | "product_rating"
  /** 0018: a card payment of an order from the phone (`orders.payment_*`); the id is the payment id. */
  | "order_payment";

export type AuditEntry = {
  action: AuditAction;
  actor: AuditActor;
  target?: { type: AuditTargetType; id: string };
  storeId?: string | null;
  requestId?: string | null;
  ipPrefix?: string | null;
  details?: Record<string, unknown>;
  /**
   * When it happened, by the handler's clock (`now`). Left out, the row carries the database
   * clock. Pass it wherever something is later COUNTED from the audit log against `now` (the
   * counter's allowance of typed cedulas), so the two sides of the comparison are one clock.
   */
  at?: Date;
};

const FORBIDDEN_KEY = /(cedula(?!_?(seen|last4|matches))|^(id_?)?document(_?(number|no))?$|password|passwd|secret|token|^code$|setup_?code|reset_?code|email|phone|contact_?value|pepper)/i;

/** Keys whose value is a reference by design, so a run of digits in it is not a cedula. */
const REFERENCE_KEY = /(id|ids|ref|key|version|count|at|date|until)$/i;

/** Keys that hold words a person typed: the one place a number can hide inside a sentence. */
const FREE_TEXT_KEY = /^(note|reason|comment|message)$/i;

/** A number the length of a cedula inside a sentence, plain or with thousands separators. */
const CEDULA_INSIDE = /(?<![\d.,-])(?:\d{6,10}|\d{1,3}(?:[.,]\d{3}){2,3})(?![\d-])/;

/** Is the whole value a number the length of a cedula (6 to 10 digits), separators or not? A date is not. */
function isCedulaAlone(value: string): boolean {
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text) || !/^\d[\d.\s,-]*\d$/.test(text)) return false;
  const digits = text.replace(/\D/g, "").length;
  return digits >= 6 && digits <= 10;
}

/**
 * True when a sentence somebody typed carries what looks like a cedula. A module that stores a
 * typed reason (an adjustment, a suspension) checks it with this first and answers
 * `validation_failed`, so the refusal reaches the person instead of becoming a 500 here.
 */
export function looksLikeCedula(text: string): boolean {
  return CEDULA_INSIDE.test(text);
}

/**
 * Throws when `details` names a personal or secret value, at any depth: by key (`cedula`,
 * `document`, `password`, `phone`…), or by value (a string that is nothing but a number the
 * length of a cedula, or a typed reason with one inside). Ids, references and dates are spared.
 */
export function assertAuditSafe(details: unknown, path = "details"): void {
  if (details === null || typeof details !== "object") return;
  for (const [key, value] of Object.entries(details as Record<string, unknown>)) {
    if (FORBIDDEN_KEY.test(key)) {
      throw new Error(`audit ${path}.${key}: personal and secret values never go in the audit log`);
    }
    if (typeof value === "string" && !REFERENCE_KEY.test(key)) {
      if (isCedulaAlone(value) || (FREE_TEXT_KEY.test(key) && looksLikeCedula(value))) {
        throw new Error(`audit ${path}.${key}: the value looks like a cedula; personal values never go in the audit log`);
      }
    }
    assertAuditSafe(value, `${path}.${key}`);
  }
}

export async function audit(db: Queryable, entry: AuditEntry): Promise<void> {
  const details = entry.details ?? {};
  assertAuditSafe(details);
  const actorType: AuditActorType = entry.actor.type;
  await db
    .insertInto("audit_log")
    .values({
      actor_type: actorType,
      actor_id: entry.actor.type === "system" ? null : entry.actor.id,
      actor_role: entry.actor.type === "staff" ? (entry.actor.role ?? null) : null,
      action: entry.action,
      target_type: entry.target?.type ?? null,
      target_id: entry.target?.id ?? null,
      store_id: entry.storeId ?? null,
      request_id: entry.requestId ?? null,
      ip_prefix: entry.ipPrefix ?? null,
      details: JSON.stringify(details),
      ...(entry.at ? { at: entry.at } : {}),
    })
    .execute();
}
