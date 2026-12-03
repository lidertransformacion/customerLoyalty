import type { StaffRole, VoidBlockedReason } from "@/src/contract/api";

import type { ApiFailure } from "../../../core/api";
import { barra } from "../../i18n/barra";
import { staffErrorText } from "../../i18n/errors";
import { clockTime } from "./member";

/**
 * The sentence the counter shows for a failed call. The counter has its own, more precise
 * sentence for most refusals (spec, section 6.3); anything else falls back on the staff sentence
 * for that code (`staffErrorText`). Pure.
 */
export type CounterAction =
  | "search"
  | "resolve"
  /** `counter.resolve` with `purpose: "redeem"`. */
  | "redeemResolve"
  | "redeem"
  | "consume"
  | "void"
  | "reverse"
  | "purchase"
  | "idSeen"
  | "reset"
  | "today";

export type RefusalContext = {
  role: StaffRole;
  /** The first name of the person on screen, for "Pídele a Laura…". */
  firstName?: string;
  /** The reward's verification level, when the server does not say it. */
  requiredLevel?: number;
  /** Cerezas missing, when the server does not say it. */
  missing?: number;
  /** Now (ms), to turn a `retryAfter` into a clock time. Without it no time is said. */
  now?: number;
};

type Failure = Pick<ApiFailure, "code" | "fields" | "retryAfter" | "details">;

const REDEEMING: readonly CounterAction[] = ["redeem", "redeemResolve", "consume"];

/** A cashier or lead without their own cedula on file: every counter route says no (`403 forbidden`). */
export function isStaffCedulaMissing(error: Pick<ApiFailure, "code" | "details">): boolean {
  return error.code === "forbidden" && error.details.reason === "staff_cedula_required";
}

/** The day and clock time at the store, `seconds` after `now`: "hoy a las 3:42 p. m.". */
export function reopensAt(now: number, seconds: number, timeZone = "America/Bogota"): { day: "today" | "tomorrow"; time: string } {
  const at = new Date(now + Math.max(0, seconds) * 1000);
  const day = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
  return { day: day(at) === day(new Date(now)) ? "today" : "tomorrow", time: clockTime(at.toISOString(), timeZone) };
}

/** Under a delivered redemption this person cannot void: who can. Null when there is nothing to say. */
export function voidBlockedText(reason: VoidBlockedReason | null | undefined): string | null {
  if (!reason) return null;
  return barra.today.voidBlocked[reason] ?? null;
}

/** The line under "Entregado" when the person who handed it over cannot void it. */
export function doneVoidText(reason: VoidBlockedReason | null | undefined, role: StaffRole): string {
  if (reason && barra.done.blocked[reason]) return barra.done.blocked[reason];
  return role === "cashier" ? barra.done.cashierVoid : barra.done.leadVoid;
}

/** No answer at all (the request may or may not have arrived). */
export function isConnectionFailure(error: Pick<ApiFailure, "code">): boolean {
  return error.code === "network" || error.code === "timeout";
}

export function refusalText(action: CounterAction, error: Failure, context: RefusalContext): string {
  const text = barra.refusals;
  const lead = context.role === "store_lead" || context.role === "admin";

  if (isConnectionFailure(error)) return text.offline;

  switch (error.code) {
    case "member_not_found":
      return text.nobody;
    case "member_ref_expired":
    case "member_ref_invalid":
      return text.memberGone;
    case "token_invalid":
      return text.tokenInvalid;
    case "token_expired":
      return text.tokenExpired;
    case "presence_mismatch":
      return context.firstName ? text.presenceMismatch(context.firstName) : staffErrorText(error);
    case "presence_expired":
      return text.presenceExpired;
    case "presence_used":
      return text.presenceUsed;
    case "presence_invalid":
      return text.presenceInvalid;
    case "verification_required": {
      const level = error.details.requiredLevel ?? context.requiredLevel ?? 1;
      if (level >= 2) return text.verificationLevel2;
      return lead ? text.verificationLead : text.verificationCashier;
    }
    case "insufficient_cerezas": {
      const missing = error.details.missing ?? context.missing;
      return typeof missing === "number" && missing > 0 ? text.insufficient(missing) : staffErrorText(error);
    }
    case "redemption_already_active":
      return text.alreadyActive;
    case "redemption_daily_limit":
      return text.dailyLimit;
    case "reward_already_claimed":
      return text.alreadyClaimed;
    case "self_redemption_blocked":
      if (action === "idSeen") return text.selfIdSeen;
      if (action === "reset") return text.selfReset;
      return text.selfRedemption;
    case "self_accrual_blocked":
      return text.selfPurchase;
    case "reset_limit": {
      const reopens = typeof error.retryAfter === "number" && error.retryAfter > 0 && typeof context.now === "number" ? reopensAt(context.now, error.retryAfter) : null;
      if (error.details.limit === "member_cooldown") return text.resetMemberCooldown(reopens);
      if (error.details.limit === "staff_daily") return text.resetStaffDaily(reopens);
      return text.resetLimit;
    }
    case "receipt_format_invalid":
      return error.fields.receiptRef === "cedula" ? barra.purchase.problems.receiptCedula : barra.purchase.problems.receiptInvalid;
    case "receipt_already_registered":
      return barra.purchase.problems.receiptTaken;
    case "feature_off":
      if (action === "search") return text.searchOff;
      if (REDEEMING.includes(action)) return text.redeemOff;
      return staffErrorText(error);
    case "validation_failed":
      if (action === "search" && error.fields.name === "invalid") return text.nameChars;
      if (action === "search" && error.fields.name) return text.nameShort;
      if (action === "search" && error.fields.email) return text.emailInvalid;
      return staffErrorText(error);
    case "rate_limited":
      if (action === "search") return text.searchThrottle;
      if (action === "void") return text.voidCap;
      return staffErrorText(error);
    case "forbidden":
      if (isStaffCedulaMissing(error)) return text.noStaffCedula;
      if (action === "void") return text.voidOwn;
      return staffErrorText(error);
    case "void_window_closed":
      return text.voidWindow;
    case "already_voided":
      return text.alreadyVoided;
    default:
      return staffErrorText(error);
  }
}

/**
 * What the page does with the person on screen after a refusal of a redemption step:
 * - `rescan`: the code or the presence is spent or dead: forget them, the next tap opens the scanner;
 * - `lost`: the memberRef is gone: back to Buscar;
 * - `stay`: show the sentence, keep everything.
 */
export function afterRefusal(error: Pick<ApiFailure, "code">): "rescan" | "lost" | "stay" {
  switch (error.code) {
    case "token_expired":
    case "token_invalid":
    case "presence_expired":
    case "presence_used":
    case "presence_invalid":
    case "presence_mismatch":
    // schema 10: the Wallet card was read to redeem; the app's own QR is needed
    case "card_code_not_for_redeem":
      return "rescan";
    case "member_ref_expired":
    case "member_ref_invalid":
      return "lost";
    default:
      return "stay";
  }
}
