import {
  ERROR_STATUS,
  type ApiErrorBody,
  type ErrorCode,
  type ErrorDetails,
  type FieldErrors,
} from "@/src/contract/errors";

/**
 * The one way a handler says no: `throw apiError("receipt_already_registered")`.
 * The app-wide error handler (`app.ts`) turns it into the contract envelope with the
 * status the contract fixes for that code. Messages are English and for developers:
 * what the guest reads is looked up by `code` in the web copy.
 */

const MESSAGES: Record<ErrorCode, string> = {
  bad_request: "The request could not be read.",
  validation_failed: "One or more fields are not valid.",
  token_invalid: "The counter code is not valid.",
  member_ref_invalid: "The member reference is not valid for this session.",
  reset_code_invalid: "The code is wrong, used or expired.",
  login_code_invalid: "The sign-in code is not the one sent to this number.",
  unauthenticated: "Sign in first.",
  invalid_credentials: "Wrong credentials.",
  forbidden: "Not allowed.",
  csrf_failed: "The request did not come from the app.",
  store_scope: "Not allowed at this store.",
  verification_required: "This needs a higher verification level.",
  account_suspended: "The account is suspended.",
  feature_off: "This feature is switched off.",
  self_accrual_blocked: "Staff cannot register their own purchases.",
  invite_required: "An invite code is required.",
  invite_invalid: "The invite code is not valid.",
  reversal_window_closed: "The time to reverse this entry has passed.",
  redemptions_frozen: "Redemptions are paused after a password reset.",
  password_change_required: "Set your own password first.",
  phone_proof_invalid: "The sign-up carries no valid proof that this phone received a code. Ask for a code again.",
  reauth_required: "Confirm the mobile on file first: ask for a code to it (POST /me/reauth/code) and type it (POST /me/reauth).",
  otp_country_not_allowed: "Codes are not sent to numbers of that country.",
  otp_number_blocked: "The sender refuses this number for now.",
  captcha_failed: "The human check is missing or did not pass.",
  store_not_pilot: "Purchases are not registered at this store yet.",
  card_code_not_for_redeem: "The Wallet card identifies and earns only; a reward needs the app's code.",
  not_found: "Not found.",
  member_not_found: "No member with that cedula.",
  cedula_taken: "That cedula already has an account.",
  phone_taken: "That phone already has an account.",
  email_taken: "Another account already verified that email.",
  receipt_already_registered: "That receipt was already registered.",
  policy_outdated: "The policy version is not the current one.",
  already_reversed: "The purchase was already reversed.",
  redemption_already_active: "There is already a reward waiting at the counter.",
  redemption_not_active: "The redemption is no longer waiting.",
  insufficient_cerezas: "Not enough cerezas.",
  idempotency_key_reused: "The idempotency key was used for a different request.",
  username_taken: "That username is taken.",
  invite_code_taken: "That invite code already exists.",
  store_required: "Choose a store first.",
  conflict: "The request conflicts with the current state.",
  token_expired: "The counter code expired.",
  member_ref_expired: "The member reference expired; scan again.",
  payload_too_large: "The request is too large.",
  unsupported_media_type: "Only application/json is accepted.",
  weak_password: "The password is not acceptable.",
  consent_required: "A required consent is missing.",
  amount_out_of_range: "The amount is out of range.",
  receipt_format_invalid: "The receipt reference must be the whole order number.",
  grain_exceeds_total: "The bean amount is larger than the total.",
  cedula_mismatch: "The cedula does not match the account.",
  checks_incomplete: "Every check must be ticked.",
  reason_required: "A reason is required.",
  client_outdated: "The app is out of date.",
  rate_limited: "Too many attempts. Try again later.",
  member_daily_limit: "The daily purchase limit for this member was reached.",
  presence_invalid: "The presence reference is not valid for this session.",
  self_redemption_blocked: "Staff cannot redeem, hand over or void on their own account.",
  void_window_closed: "The time to void this redemption at the counter has passed.",
  presence_used: "That code already paid for a redemption.",
  already_voided: "The redemption was already voided.",
  presence_expired: "The code was read too long ago; read it again.",
  login_code_expired: "The sign-in code expired or was already used. Ask for a new one.",
  presence_mismatch: "The code belongs to another member.",
  redemption_daily_limit: "The daily redemption limit for this member was reached.",
  identity_already_verified: "The member's identity is already verified (level 2).",
  reward_already_claimed: "This member already received that reward; it is given once per member.",
  identity_attempts_exhausted: "No identity checks left today for this member.",
  internal: "Something went wrong.",
  not_implemented: "Not implemented yet.",
  maintenance: "The service is in maintenance.",
  unavailable: "The service is busy. Try again.",
  login_code_unavailable: "No sender of sign-in codes is configured.",
  otp_failed: "The sender of sign-in codes did not answer. Try again in a moment.",
};

export type ApiErrorOptions = {
  message?: string;
  fields?: FieldErrors;
  details?: ErrorDetails;
  /** Seconds. Sent in the body and as the `Retry-After` header. */
  retryAfter?: number;
  cause?: unknown;
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly fields?: FieldErrors;
  readonly details?: ErrorDetails;
  readonly retryAfter?: number;

  constructor(code: ErrorCode, options: ApiErrorOptions = {}) {
    super(options.message ?? MESSAGES[code], options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ApiError";
    this.code = code;
    this.status = ERROR_STATUS[code];
    if (options.fields) this.fields = options.fields;
    if (options.details) this.details = options.details;
    if (options.retryAfter !== undefined) this.retryAfter = Math.max(1, Math.ceil(options.retryAfter));
  }

  toBody(requestId?: string): ApiErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.fields ? { fields: this.fields } : {}),
        ...(this.details ? { details: this.details } : {}),
        ...(this.retryAfter !== undefined ? { retryAfter: this.retryAfter } : {}),
        ...(requestId ? { requestId } : {}),
      },
    };
  }
}

export function apiError(code: ErrorCode, options?: ApiErrorOptions): ApiError {
  return new ApiError(code, options);
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** `validation_failed` for one field, the commonest refusal. */
export function invalidField(field: string, reason = "invalid"): ApiError {
  return new ApiError("validation_failed", { fields: { [field]: reason } });
}

type PgLikeError = { code?: unknown; constraint?: unknown };

/** The PostgreSQL error code of a driver error, or null when it is not one. */
export function pgCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const code = (error as PgLikeError).code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : null;
}

/** The constraint a unique, check, exclusion or foreign-key violation tripped. */
export function pgConstraint(error: unknown): string | null {
  if (pgCode(error) === null) return null;
  const constraint = (error as PgLikeError).constraint;
  return typeof constraint === "string" ? constraint : null;
}

/** True when `error` is a unique violation, optionally on one named constraint or index. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  return pgCode(error) === "23505" && (constraint === undefined || pgConstraint(error) === constraint);
}

/**
 * Last line of defence: what an error nobody mapped becomes.
 * A handler that expects a constraint to fire should catch it and throw the precise code.
 */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  // the socket to the database, not a statement: nothing a retry in a moment cannot fix
  const nodeCode = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (typeof nodeCode === "string" && ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENOTFOUND"].includes(nodeCode)) {
    return new ApiError("unavailable", { retryAfter: 2, cause: error });
  }
  if (error instanceof Error && /timeout exceeded when trying to connect|Connection terminated/i.test(error.message)) {
    return new ApiError("unavailable", { retryAfter: 2, cause: error });
  }
  switch (pgCode(error)) {
    case "55P03": // lock_not_available: another request holds this member's row
    case "40P01": // deadlock_detected: the loser of two transactions; a retry goes through
    case "40001": // serialization_failure
    case "57014": // query_canceled: statement_timeout
    case "53300": // too_many_connections
    case "08006":
    case "08001":
    case "57P01":
      return new ApiError("unavailable", { retryAfter: 2, cause: error });
    case "23505": // unique_violation
    case "23P01": // exclusion_violation
      return new ApiError("conflict", { cause: error });
    default:
      return new ApiError("internal", { cause: error });
  }
}
