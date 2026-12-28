import type { ContactKind, SignupConsents, SignupRequest } from "@/src/contract/api";
import type { ErrorCode, FieldErrors, WeakPasswordReason } from "@/src/contract/errors";
import {
  CEDULA_MAX_DIGITS,
  CEDULA_MIN_DIGITS,
  NAME_MAX_LENGTH,
  NAME_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  normaliseCedula,
  normaliseContact,
} from "@/src/data/rules";

/**
 * What the forms check before they bother the server, and where the server's refusals land.
 *
 * The server decides: these checks only save a round trip for what can be seen on the phone
 * (an empty field, a cedula with a letter in it, a password that is too short or carries the
 * cedula). They mirror the server's rules and are never looser than them. A password that is
 * "too easy to guess" is only known to the server, which keeps the list. Pure.
 */

/*
 * The cedula, name and contact readings are the server's own, from `src/data/rules.ts`: one copy
 * for the browser and the API. Re-exported for the screens that already import them from here.
 */
export { CEDULA_MAX_DIGITS, CEDULA_MIN_DIGITS, NAME_MAX_LENGTH, NAME_MIN_LENGTH, normaliseCedula, normaliseContact };

/** The code a lead reads out at the counter. */
export const RESET_CODE_LENGTH = 8;

/** Why a field is not right, as a short word. The screen turns it into a sentence of `copy.auth.fields`. */
export type FieldProblem = "required" | "invalid" | "too_short" | "too_long" | WeakPasswordReason;

/** The name as the server keeps it: spaces collapsed and trimmed. */
export function cleanName(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function nameProblem(value: string): FieldProblem | null {
  const name = cleanName(value);
  if (name.length === 0) return "required";
  if (name.length < NAME_MIN_LENGTH) return "too_short";
  if (name.length > NAME_MAX_LENGTH) return "too_long";
  return null;
}

export function cedulaProblem(value: string): FieldProblem | null {
  if (value.trim() === "") return "required";
  return normaliseCedula(value) ? null : "invalid";
}

const CEDULA_SEPARATORS = /[\s.,\-'’]/g;

/**
 * Length, and not carrying the cedula (as typed, and with a cedula's separators removed).
 * Same order as the server: short, long, the cedula. `common` is the server's to say.
 */
export function passwordProblem(password: string, cedula = ""): FieldProblem | null {
  if (password.length === 0) return "required";
  const normal = password.normalize("NFC");
  const length = [...normal].length;
  if (length < PASSWORD_MIN_LENGTH) return "too_short";
  if (length > PASSWORD_MAX_LENGTH) return "too_long";
  const digits = cedula.replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length >= 5 && (normal.includes(digits) || normal.replace(CEDULA_SEPARATORS, "").includes(digits))) return "contains_cedula";
  return null;
}

/** For signing in, any password that was typed is sent: the rules are for new passwords. */
export function typedPasswordProblem(password: string): FieldProblem | null {
  return password.length === 0 ? "required" : null;
}

/** Upper case, without the spaces a person leaves around or inside a code. */
export function cleanInviteCode(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

export function inviteProblem(value: string, required: boolean): FieldProblem | null {
  const code = cleanInviteCode(value);
  if (code === "") return required ? "required" : null;
  return code.length > 64 ? "too_long" : null;
}

/** The counter's code as it was issued: no spaces, no dashes, upper case. */
export function cleanResetCode(value: string): string {
  return value.replace(/[\s-]/g, "").toUpperCase();
}

export function resetCodeProblem(value: string): FieldProblem | null {
  const code = cleanResetCode(value);
  if (code === "") return "required";
  return code.length === RESET_CODE_LENGTH && /^[A-Z0-9]+$/.test(code) ? null : "invalid";
}

export function contactProblem(kind: ContactKind, value: string): FieldProblem | null {
  if (value.trim() === "") return "required";
  return normaliseContact(kind, value) ? null : "invalid";
}

/* ------------------------------------------------------------------ */
/* The sign-up form                                                    */
/* ------------------------------------------------------------------ */

/**
 * 21-Dec (Felipe): the account is a first name, a surname and a mobile. No cedula and no
 * password at the door: the phone is the door, a code to it opens the account on another phone.
 */
export type SignupForm = {
  name: string;
  lastName: string;
  phone: string;
  inviteCode: string;
  /** The one required box: adult, data treatment and terms together. */
  accept: boolean;
  personalisation: boolean;
  whatsapp: boolean;
  email: boolean;
  sms: boolean;
};

export const EMPTY_SIGNUP: SignupForm = {
  name: "",
  lastName: "",
  phone: "",
  inviteCode: "",
  accept: false,
  // the optional ones start unticked, always
  personalisation: false,
  whatsapp: false,
  email: false,
  sms: false,
};

export type SignupField = "name" | "lastName" | "phone" | "inviteCode" | "accept";

export type SignupProblems = Partial<Record<SignupField, FieldProblem>>;

export function signupProblems(form: SignupForm, options: { inviteRequired: boolean }): SignupProblems {
  const found: SignupProblems = {};
  const name = nameProblem(form.name);
  if (name) found.name = name;
  const lastName = nameProblem(form.lastName);
  if (lastName) found.lastName = lastName;
  const phone = contactProblem("phone", form.phone);
  if (phone) found.phone = phone;
  const invite = inviteProblem(form.inviteCode, options.inviteRequired);
  if (invite) found.inviteCode = invite;
  if (!form.accept) found.accept = "required";
  return found;
}

/** The seven purposes the server records, from the five boxes of the form. */
export function consentsFrom(form: SignupForm): SignupConsents {
  return {
    adult: form.accept,
    data_treatment: form.accept,
    terms: form.accept,
    personalisation: form.personalisation,
    marketing_whatsapp: form.whatsapp,
    marketing_email: form.email,
    marketing_sms: form.sms,
  };
}

/** The request as it is sent: one name from the two fields, the phone as typed (the server reads it as E.164). */
export function signupRequest(form: SignupForm, context: { policyVersion: string; inviteRequired: boolean; locale: "es" | "en" }): SignupRequest {
  const invite = cleanInviteCode(form.inviteCode);
  return {
    name: cleanName(`${cleanName(form.name)} ${cleanName(form.lastName)}`),
    phone: form.phone.trim(),
    ...(invite ? { inviteCode: invite } : {}),
    policyVersion: context.policyVersion,
    consents: consentsFrom(form),
    locale: context.locale,
  };
}

const REASONS: ReadonlySet<string> = new Set(["required", "invalid", "too_short", "too_long", "common", "contains_cedula"]);

function reasonOf(value: string | undefined): FieldProblem {
  return value && REASONS.has(value) ? (value as FieldProblem) : "invalid";
}

/**
 * Where a refused sign-up lands: each of the server's refusals on the field it is about.
 * What belongs to no field (the network, too many tries) comes back empty and is said as a note.
 */
export function signupProblemsFromFailure(error: { code: ErrorCode | string; fields: FieldErrors }): SignupProblems {
  const fields = error.fields ?? {};
  switch (error.code) {
    case "phone_taken":
      return { phone: "invalid" };
    case "invite_required":
      return { inviteCode: "required" };
    case "invite_invalid":
      return { inviteCode: "invalid" };
    case "consent_required":
    case "policy_outdated":
      return { accept: "required" };
    case "validation_failed": {
      const found: SignupProblems = {};
      for (const [key, reason] of Object.entries(fields)) {
        if (key === "name" || key === "phone" || key === "inviteCode") found[key] = reasonOf(reason);
        else if (key === "consents" || key.startsWith("consents.") || key === "policyVersion") found.accept = "required";
      }
      return found;
    }
    default:
      return {};
  }
}

/** The field a refusal of sign-in, of a reset or of a password change points at, if any. */
export function fieldOfFailure(error: { code: ErrorCode | string; fields: FieldErrors }, known: readonly string[]): Record<string, FieldProblem> {
  const found: Record<string, FieldProblem> = {};
  if (error.code === "weak_password") {
    const target = known.includes("newPassword") ? "newPassword" : "password";
    found[target] = reasonOf(error.fields?.password);
    return found;
  }
  if (error.code === "validation_failed") {
    for (const [key, reason] of Object.entries(error.fields ?? {})) {
      if (known.includes(key)) found[key] = reasonOf(reason);
    }
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* After signing in                                                    */
/* ------------------------------------------------------------------ */

const DOORS: readonly string[] = ["/login", "/signup", "/reset", "/welcome"];

/**
 * Where a person who just signed in goes: where they were going when the session ended
 * (`state.from`, set by the redirect to `/login`), unless that was one of the doors or is not a
 * path of this app. Then, Home.
 */
export function destinationAfterEntering(state: unknown): string {
  const from = state && typeof state === "object" ? (state as { from?: unknown }).from : null;
  if (typeof from !== "string" || !from.startsWith("/") || from.startsWith("//") || from.includes("\\")) return "/home";
  const path = from.split(/[?#]/)[0] ?? "";
  if (path === "/" || DOORS.some((door) => path === door || path.startsWith(`${door}/`))) return "/home";
  return from;
}
