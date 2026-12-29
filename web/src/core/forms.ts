import type { ContactKind, LoginWithCodeResponse, SignupConsents, SignupRequest } from "@/src/contract/api";
import type { ErrorCode, FieldErrors } from "@/src/contract/errors";
import { CEDULA_MAX_DIGITS, CEDULA_MIN_DIGITS, LOGIN_CODE_LENGTH, NAME_MAX_LENGTH, NAME_MIN_LENGTH, normaliseCedula, normaliseContact } from "@/src/data/rules";

/**
 * What the forms check before they bother the server, and where the server's refusals land.
 *
 * The server decides: these checks only save a round trip for what can be seen on the phone (an
 * empty field, a name of one letter, a code of five digits). They mirror the server's rules and
 * are never looser than them. Pure.
 *
 * 29-Dec: the only door is the mobile and the six digits Twilio Verify sends to it. There is no
 * password, no cedula and no counter code to check here any more.
 */

/*
 * The cedula, name and contact readings are the server's own, from `src/data/rules.ts`: one copy
 * for the browser and the API. Re-exported for the screens that already import them from here.
 */
export { CEDULA_MAX_DIGITS, CEDULA_MIN_DIGITS, LOGIN_CODE_LENGTH, NAME_MAX_LENGTH, NAME_MIN_LENGTH, normaliseCedula, normaliseContact };

/** Why a field is not right, as a short word. The screen turns it into a sentence of `copy.auth.fields`. */
export type FieldProblem = "required" | "invalid" | "too_short" | "too_long";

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

/** Upper case, without the spaces a person leaves around or inside a code. */
export function cleanInviteCode(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

export function inviteProblem(value: string, required: boolean): FieldProblem | null {
  const code = cleanInviteCode(value);
  if (code === "") return required ? "required" : null;
  return code.length > 64 ? "too_long" : null;
}

export function contactProblem(kind: ContactKind, value: string): FieldProblem | null {
  if (value.trim() === "") return "required";
  return normaliseContact(kind, value) ? null : "invalid";
}

/* ------------------------------------------------------------------ */
/* The mobile and its code                                             */
/* ------------------------------------------------------------------ */

/** The digits of a mobile as typed, without the spaces, dashes and brackets a person leaves in it. A leading `+` stays. */
export function cleanPhone(value: string): string {
  const trimmed = value.trim();
  const plus = trimmed.startsWith("+") ? "+" : "";
  return plus + trimmed.replace(/[^\d]/g, "");
}

/**
 * Only what can be seen before asking the server: empty, or too few digits for any mobile. The
 * server reads the number for the chosen country (libphonenumber) and says `invalid` when it is
 * not a mobile there; the app never keeps a copy of those rules.
 */
export function phoneProblem(value: string): FieldProblem | null {
  const clean = cleanPhone(value);
  if (clean === "") return "required";
  const digits = clean.replace(/\D/g, "");
  return digits.length >= 6 && digits.length <= 15 ? null : "invalid";
}

/** The six digits as typed, without the spaces a person leaves between them. */
export function cleanCode(value: string): string {
  return value.replace(/\D/g, "").slice(0, LOGIN_CODE_LENGTH);
}

export function codeProblem(value: string): FieldProblem | null {
  const clean = cleanCode(value);
  if (clean === "") return "required";
  return clean.length === LOGIN_CODE_LENGTH ? null : "invalid";
}

/**
 * What `POST /auth/code/login` gives a number that has no account: the proof the sign-up carries
 * so the server knows this mobile just received a code. Opaque, short-lived, used once; the app
 * only holds it in memory between the two steps of the sign-up.
 */
export type PhoneProof = Extract<LoginWithCodeResponse, { outcome: "new_phone" }>;

/** The proof as a screen keeps it from the router's state, or null for anything that is not one. */
export function phoneProofFrom(state: unknown): PhoneProof | null {
  if (!state || typeof state !== "object") return null;
  const proof = (state as { proof?: unknown }).proof;
  if (!proof || typeof proof !== "object") return null;
  const { outcome, phone, phoneProof, expiresAt } = proof as Record<string, unknown>;
  if (outcome !== "new_phone" || typeof phone !== "string" || typeof phoneProof !== "string" || typeof expiresAt !== "string") return null;
  return { outcome, phone, phoneProof, expiresAt };
}

/** True once the proof's time is up: the sign-up asks for a new code instead of being refused. */
export function phoneProofExpired(proof: PhoneProof, now: number): boolean {
  const at = Date.parse(proof.expiresAt);
  return Number.isNaN(at) || at <= now;
}

/* ------------------------------------------------------------------ */
/* The sign-up form                                                    */
/* ------------------------------------------------------------------ */

/**
 * 21-Dec (Felipe) / 29-Dec: the account is a first name, a surname and the mobile that just
 * received a code. No cedula and no password: the phone is the door, and a code to it opens the
 * account on another phone.
 */
export type SignupForm = {
  name: string;
  lastName: string;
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

/** The request as it is sent: one name from the two fields, the mobile and its proof as the server gave them. */
export function signupRequest(form: SignupForm, proof: PhoneProof, context: { policyVersion: string; inviteRequired: boolean; locale: "es" | "en" }): SignupRequest {
  const invite = cleanInviteCode(form.inviteCode);
  return {
    name: cleanName(`${cleanName(form.name)} ${cleanName(form.lastName)}`),
    phone: proof.phone,
    phoneProof: proof.phoneProof,
    ...(invite ? { inviteCode: invite } : {}),
    policyVersion: context.policyVersion,
    consents: consentsFrom(form),
    locale: context.locale,
  };
}

const REASONS: ReadonlySet<string> = new Set(["required", "invalid", "too_short", "too_long"]);

function reasonOf(value: string | undefined): FieldProblem {
  return value && REASONS.has(value) ? (value as FieldProblem) : "invalid";
}

/**
 * Where a refused sign-up lands: each of the server's refusals on the field it is about. A problem
 * with the mobile or its proof lands on `phone`: the screen then goes back to asking for a code.
 * What belongs to no field (the network, too many tries) comes back empty and is said as a note.
 */
export function signupProblemsFromFailure(error: { code: ErrorCode | string; fields: FieldErrors }): SignupProblems {
  const fields = error.fields ?? {};
  switch (error.code) {
    case "phone_taken":
    case "phone_proof_invalid":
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
        if (key === "name" || key === "inviteCode") found[key] = reasonOf(reason);
        else if (key === "phone" || key === "phoneProof") found.phone = reasonOf(reason);
        else if (key === "consents" || key.startsWith("consents.") || key === "policyVersion") found.accept = "required";
      }
      return found;
    }
    default:
      return {};
  }
}

/* ------------------------------------------------------------------ */
/* After signing in                                                    */
/* ------------------------------------------------------------------ */

const DOORS: readonly string[] = ["/login", "/signup", "/welcome"];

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
