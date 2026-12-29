/**
 * The one client of the Brújula API.
 *
 * Typed from the contract: `call("counter.registerPurchase", { body, idempotencyKey })` knows the
 * method and the path from `ROUTES` and the params, query, body and answer from `Endpoints`.
 * It never throws: every outcome is `{ ok: true, data }` or `{ ok: false, error }`, and what the
 * server did not say itself (no network, a timeout, a page of HTML where JSON was expected, a code
 * this build does not know) comes back under a small set of codes of its own.
 *
 * Pure: no window, no document, no global fetch. The fetch, the clock and the key generator are
 * handed in, so a test drives it with a fake. The instance the app uses is built in
 * `src/state/config.tsx`.
 *
 * What it sends, on every request: `credentials: "same-origin"` (the session is an HttpOnly cookie
 * the page never sees), `Accept: application/json`, `X-Client-Version`. On POST, PUT, PATCH and
 * DELETE also `X-LBT-CSRF: 1`. `Content-Type: application/json` only when there is a body, and
 * `Idempotency-Key` on the routes the contract marks `idempotent`.
 */

import {
  API_PREFIX,
  CLIENT_VERSION_HEADER,
  CSRF_HEADER,
  CSRF_HEADER_VALUE,
  IDEMPOTENCY_HEADER,
  ROUTES,
  type BodyOf,
  type HttpMethod,
  type ParamsOf,
  type QueryOf,
  type ResponseOf,
  type RouteId,
} from "@/src/contract/api";
import { isErrorCode, type ErrorCode, type ErrorDetails, type FieldErrors } from "@/src/contract/errors";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/src/data/rules";
import type { copy } from "@/src/i18n/strings";

/* ------------------------------------------------------------------ */
/* Results                                                             */
/* ------------------------------------------------------------------ */

/**
 * What the client says when the server did not get to say it.
 * - `network`: the request never got an answer (no signal, the server is down).
 * - `timeout`: no answer within the time limit.
 * - `aborted`: the caller cancelled it (a screen that closed). Nothing to show.
 * - `bad_response`: an answer that is not the API's JSON (a proxy page, the app shell, an empty body).
 * - `unknown`: a well-formed error whose code this build does not know (a newer server).
 */
export const CLIENT_ERROR_CODES = ["network", "timeout", "aborted", "bad_response", "unknown"] as const;
export type ClientErrorCode = (typeof CLIENT_ERROR_CODES)[number];

export type ApiFailureCode = ErrorCode | ClientErrorCode;

export type ApiFailure = {
  code: ApiFailureCode;
  /** HTTP status, or 0 when there was no answer. */
  status: number;
  /** Which fields failed and why (`required`, `invalid`, `too_short`…). Empty when none. */
  fields: FieldErrors;
  /** Seconds to wait before trying again, when the server said so. */
  retryAfter: number | null;
  /** Extra facts some codes carry (`missing`, `until`, `requiredLevel`…). Empty when none. */
  details: ErrorDetails;
  /** The id of the request in the server logs, to quote when asking for help. */
  requestId: string | null;
};

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiFailure };

/* ------------------------------------------------------------------ */
/* What is handed in                                                   */
/* ------------------------------------------------------------------ */

export type FetchInit = {
  method: HttpMethod;
  headers: Record<string, string>;
  body?: string;
  credentials: "same-origin";
  cache: "no-store";
  signal: AbortSignal;
};

export type ResponseLike = {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
};

/** The part of `fetch` the client uses. The browser's own `fetch` fits as it is. */
export type FetchLike = (input: string, init: FetchInit) => Promise<ResponseLike>;

/** Time, handed in: the client reads no clock and starts no timer of its own. */
export type ApiClock = {
  /** Milliseconds since 1970. */
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export type ApiDeps = {
  fetch: FetchLike;
  clock: ApiClock;
  /** A new `Idempotency-Key` (a UUID). Made when a form opens, sent with every try of that form. */
  newKey: () => string;
  /** The build number of this app (`CLIENT_VERSION`). */
  clientVersion: number;
  /** How long a request may take. 15 seconds unless a call says otherwise. */
  timeoutMs?: number;
  /** Prefix for another origin. Empty in the app: the API is on the same origin. */
  baseUrl?: string;
};

export const DEFAULT_TIMEOUT_MS = 15_000;

/* ------------------------------------------------------------------ */
/* The call                                                            */
/* ------------------------------------------------------------------ */

type Part<Key extends string, T> = [T] extends [undefined] ? { [K in Key]?: undefined } : { [K in Key]: T };

type KeyPart<Id extends RouteId> = (typeof ROUTES)[Id] extends { idempotent: true }
  ? { idempotencyKey: string }
  : { idempotencyKey?: undefined };

/**
 * What a call takes. `params` and `body` are required exactly when the route has them, `query`
 * is always optional, and `idempotencyKey` is required exactly on the routes marked `idempotent`.
 */
export type CallOptions<Id extends RouteId> = Part<"params", ParamsOf<Id>> &
  Part<"body", BodyOf<Id>> &
  KeyPart<Id> & {
    query?: QueryOf<Id>;
    /** Cancels the request; the result is `{ ok: false, error: { code: "aborted" } }`. */
    signal?: AbortSignal;
    timeoutMs?: number;
  };

type CallArgs<Id extends RouteId> =
  Record<never, never> extends CallOptions<Id> ? [options?: CallOptions<Id>] : [options: CallOptions<Id>];

export type FailureEvent = { route: RouteId; error: ApiFailure };

export type Api = {
  call<Id extends RouteId>(id: Id, ...args: CallArgs<Id>): Promise<ApiResult<ResponseOf<Id>>>;
  /** A fresh `Idempotency-Key`. Ask for it when the form opens, not when it is sent. */
  newKey(): string;
  /**
   * Hears every failed call, whoever made it: how the session notices `unauthenticated` and the
   * app notices `client_outdated` and `maintenance`. Returns the way to stop listening.
   */
  onFailure(listener: (event: FailureEvent) => void): () => void;
  readonly clientVersion: number;
};

type LooseOptions = {
  params?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
};

const STATE_CHANGING: readonly HttpMethod[] = ["POST", "PUT", "PATCH", "DELETE"];

/**
 * The path of a route under `/api/v1`, with its `:name` parameters filled in and its query
 * appended. Undefined, null and empty values are left out of the query. Null when a parameter
 * is missing or empty: that request is never sent.
 */
export function buildPath(id: RouteId, params?: Record<string, unknown>, query?: Record<string, unknown>): string | null {
  let missing = false;
  const path = ROUTES[id].path.replace(/:([A-Za-z][A-Za-z0-9]*)/g, (_match, name: string) => {
    const value = params?.[name];
    if (typeof value !== "string" && typeof value !== "number") {
      missing = true;
      return "";
    }
    const text = String(value);
    if (text === "") missing = true;
    return encodeURIComponent(text);
  });
  if (missing) return null;

  const pairs: string[] = [];
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") continue;
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return `${API_PREFIX}${path}${pairs.length > 0 ? `?${pairs.join("&")}` : ""}`;
}

function failure(code: ApiFailureCode, status = 0, extra: Partial<ApiFailure> = {}): ApiFailure {
  return { code, status, fields: {}, retryAfter: null, details: {}, requestId: null, ...extra };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  if (text.trim() === "") return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function stringFields(value: unknown): FieldErrors {
  const out: FieldErrors = {};
  if (!isRecord(value)) return out;
  for (const [key, reason] of Object.entries(value)) {
    if (typeof reason === "string") out[key] = reason;
  }
  return out;
}

/** Seconds from the body's `retryAfter`, else from the `Retry-After` header (seconds or a date). */
function retryAfterOf(body: unknown, header: string | null, now: number): number | null {
  if (typeof body === "number" && Number.isFinite(body) && body >= 0) return Math.ceil(body);
  if (!header) return null;
  const text = header.trim();
  if (/^\d+$/.test(text)) return Number(text);
  const at = Date.parse(text);
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

function failureFromResponse(status: number, parsed: { ok: true; value: unknown } | { ok: false }, headers: ResponseLike["headers"], now: number): ApiFailure {
  const requestIdHeader = headers.get("x-request-id");
  const envelope = parsed.ok && isRecord(parsed.value) && isRecord(parsed.value.error) ? parsed.value.error : null;
  if (!envelope || typeof envelope.code !== "string") {
    return failure("bad_response", status, {
      retryAfter: retryAfterOf(undefined, headers.get("retry-after"), now),
      requestId: requestIdHeader,
    });
  }
  return failure(isErrorCode(envelope.code) ? envelope.code : "unknown", status, {
    fields: stringFields(envelope.fields),
    retryAfter: retryAfterOf(envelope.retryAfter, headers.get("retry-after"), now),
    details: isRecord(envelope.details) ? (envelope.details as ErrorDetails) : {},
    requestId: typeof envelope.requestId === "string" ? envelope.requestId : requestIdHeader,
  });
}

export function createApi(deps: ApiDeps): Api {
  const listeners = new Set<(event: FailureEvent) => void>();
  const baseUrl = deps.baseUrl ?? "";

  function tell(route: RouteId, error: ApiFailure): ApiResult<never> {
    if (error.code !== "aborted") {
      for (const listener of [...listeners]) {
        try {
          listener({ route, error });
        } catch {
          /* a listener that fails does not change the answer */
        }
      }
    }
    return { ok: false, error };
  }

  async function send(id: RouteId, options: LooseOptions): Promise<ApiResult<unknown>> {
    const route = ROUTES[id];
    const method: HttpMethod = route.method;
    const path = buildPath(id, options.params, options.query);
    if (path === null) return tell(id, failure("bad_request"));

    const headers: Record<string, string> = {
      accept: "application/json",
      [CLIENT_VERSION_HEADER]: String(deps.clientVersion),
    };
    if (STATE_CHANGING.includes(method)) headers[CSRF_HEADER] = CSRF_HEADER_VALUE;
    let body: string | undefined;
    if (options.body !== undefined) {
      try {
        body = JSON.stringify(options.body);
      } catch {
        return tell(id, failure("bad_request"));
      }
      headers["content-type"] = "application/json";
    }
    if (options.idempotencyKey) headers[IDEMPOTENCY_HEADER] = options.idempotencyKey;

    if (options.signal?.aborted) return tell(id, failure("aborted"));

    const controller = new AbortController();
    let timedOut = false;
    let cancelled = false;
    const onCallerAbort = () => {
      cancelled = true;
      controller.abort();
    };
    options.signal?.addEventListener("abort", onCallerAbort);
    const timer = deps.clock.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs ?? deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    try {
      const response = await deps.fetch(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        credentials: "same-origin",
        cache: "no-store",
        signal: controller.signal,
      });
      const status = response.status;
      const ok = status >= 200 && status < 300;
      if (ok && (status === 204 || status === 205 || route.status === 204)) return { ok: true, data: undefined };

      const parsed = parseJson(await response.text());
      if (!ok) return tell(id, failureFromResponse(status, parsed, response.headers, deps.clock.now()));
      if (!parsed.ok) return tell(id, failure("bad_response", status, { requestId: response.headers.get("x-request-id") }));
      return { ok: true, data: parsed.value };
    } catch {
      if (cancelled) return tell(id, failure("aborted"));
      return tell(id, failure(timedOut ? "timeout" : "network"));
    } finally {
      deps.clock.clearTimeout(timer);
      options.signal?.removeEventListener("abort", onCallerAbort);
    }
  }

  return {
    call: ((id: RouteId, options?: LooseOptions) => send(id, options ?? {})) as unknown as Api["call"],
    newKey: () => deps.newKey(),
    onFailure(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    clientVersion: deps.clientVersion,
  };
}

/** A version 4 UUID from sixteen random bytes, for the places where `crypto.randomUUID` is missing (plain http on a phone). */
export function uuidFromBytes(bytes: ArrayLike<number>): string {
  const hex: string[] = [];
  for (let i = 0; i < 16; i += 1) {
    let byte = (bytes[i] ?? 0) & 0xff;
    if (i === 6) byte = (byte & 0x0f) | 0x40;
    if (i === 8) byte = (byte & 0x3f) | 0x80;
    hex.push(byte.toString(16).padStart(2, "0"));
  }
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}

/* ------------------------------------------------------------------ */
/* Error copy                                                          */
/* ------------------------------------------------------------------ */

type CustomerErrorTexts = (typeof copy)["errors"];

/** The sentences of `copy.errors` in `src/i18n/strings.ts` (the plain ones, not the groups). */
export type ErrorTextKey = {
  [K in keyof CustomerErrorTexts]: CustomerErrorTexts[K] extends string ? K : never;
}[keyof CustomerErrorTexts];

/**
 * Which sentence of `copy.errors` answers each code, for the member's app. Codes only the
 * counter or the panel can meet fall on `generic` here; the staff pages have their own
 * sentence per code in `src/staff/i18n/errors.ts`.
 */
const CUSTOMER_TEXT: Record<ApiFailureCode, ErrorTextKey> = {
  bad_request: "generic",
  validation_failed: "checkFields",
  token_invalid: "generic",
  member_ref_invalid: "generic",
  reset_code_invalid: "resetCodeInvalid",
  unauthenticated: "sessionEnded",
  invalid_credentials: "invalidCredentials",
  forbidden: "forbidden",
  csrf_failed: "reload",
  store_scope: "forbidden",
  verification_required: "verificationRequired",
  account_suspended: "accountSuspended",
  feature_off: "featureOff",
  self_accrual_blocked: "forbidden",
  invite_required: "inviteRequired",
  invite_invalid: "inviteInvalid",
  reversal_window_closed: "forbidden",
  redemptions_frozen: "redemptionsFrozen",
  password_change_required: "forbidden",
  store_not_pilot: "featureOff",
  not_found: "notFound",
  member_not_found: "notFound",
  cedula_taken: "cedulaTaken",
  phone_taken: "phoneTaken",
  email_taken: "emailTaken",
  login_code_invalid: "loginCodeInvalid",
  login_code_unavailable: "loginCodeUnavailable",
  // 29-Dec: the door is the mobile and the code Twilio Verify sends to it
  login_code_expired: "loginCodeExpired",
  phone_proof_invalid: "phoneProofInvalid",
  reauth_required: "reauthRequired",
  otp_country_not_allowed: "otpCountryNotAllowed",
  otp_number_blocked: "otpNumberBlocked",
  otp_failed: "otpFailed",
  captcha_failed: "captchaFailed",
  receipt_already_registered: "conflict",
  policy_outdated: "policyOutdated",
  already_reversed: "conflict",
  redemption_already_active: "redemptionAlreadyActive",
  redemption_not_active: "redemptionNotActive",
  insufficient_cerezas: "insufficientCerezas",
  idempotency_key_reused: "conflict",
  username_taken: "conflict",
  invite_code_taken: "conflict",
  store_required: "generic",
  conflict: "conflict",
  token_expired: "generic",
  member_ref_expired: "generic",
  payload_too_large: "generic",
  unsupported_media_type: "generic",
  weak_password: "weakPassword",
  consent_required: "consentRequired",
  amount_out_of_range: "checkFields",
  receipt_format_invalid: "checkFields",
  grain_exceeds_total: "checkFields",
  cedula_mismatch: "checkFields",
  checks_incomplete: "checkFields",
  reason_required: "checkFields",
  client_outdated: "clientOutdated",
  rate_limited: "rateLimited",
  member_daily_limit: "rateLimited",
  // 0002: the member meets only the daily cap; the rest are the till's and the panel's
  redemption_daily_limit: "redemptionDailyLimit",
  // schema 12: the welcome experience, once per member
  reward_already_claimed: "rewardAlreadyClaimed",
  // schema 11: identity verification
  identity_already_verified: "identityAlreadyVerified",
  identity_attempts_exhausted: "identityAttemptsExhausted",
  presence_invalid: "generic",
  self_redemption_blocked: "generic",
  void_window_closed: "generic",
  presence_used: "generic",
  already_voided: "generic",
  presence_expired: "generic",
  presence_mismatch: "generic",
  // schema 10: the counter's, never the member's
  card_code_not_for_redeem: "generic",
  internal: "generic",
  not_implemented: "featureOff",
  maintenance: "maintenance",
  unavailable: "unavailable",
  network: "network",
  timeout: "timeout",
  aborted: "generic",
  bad_response: "unavailable",
  unknown: "generic",
};

/** From an error code to the key of its sentence in `copy.errors`. */
export function errorTextKey(code: ApiFailureCode): ErrorTextKey {
  return CUSTOMER_TEXT[code];
}

export type WeakPasswordTextKey = "tooShort" | "tooLong" | "common" | "containsCedula";

/** From `fields.password` of a `weak_password` answer to its sentence in `copy.errors.password`. Null when the reason is not one we know. */
export function weakPasswordTextKey(reason: string | undefined): WeakPasswordTextKey | null {
  if (reason === "too_short") return "tooShort";
  if (reason === "too_long") return "tooLong";
  if (reason === "common") return "common";
  if (reason === "contains_cedula") return "containsCedula";
  return null;
}

/** The texts `errorText` needs: `copy.errors`, in Spanish or with the English override on top. */
export type ErrorTexts = Record<ErrorTextKey, string> & {
  password: {
    tooShort: (min: number) => string;
    tooLong: (max: number) => string;
    common: string;
    containsCedula: string;
  };
  wait: (seconds: number) => string;
};

/**
 * The sentence to show a member for a failed call: `errorText(copy.errors, result.error)`.
 * A refused password says why, and "slow down" says for how long when the server told us.
 */
export function errorText(texts: ErrorTexts, error: Pick<ApiFailure, "code" | "fields" | "retryAfter">): string {
  if (error.code === "weak_password") {
    const key = weakPasswordTextKey(error.fields.password);
    if (key === "tooShort") return texts.password.tooShort(PASSWORD_MIN_LENGTH);
    if (key === "tooLong") return texts.password.tooLong(PASSWORD_MAX_LENGTH);
    if (key) return texts.password[key];
  }
  if (error.code === "rate_limited" && error.retryAfter && error.retryAfter > 0) return texts.wait(error.retryAfter);
  return texts[errorTextKey(error.code)];
}
