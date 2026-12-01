import { createHmac, timingSafeEqual } from "node:crypto";

import type { IdentityReason } from "@/src/contract/api";

import type { IdentityDocumentType, IdentityRegistryMatch } from "../db/types";
import {
  IdentityProviderError,
  type CreateIdentitySessionInput,
  type IdentityDecision,
  type IdentityProvider,
  type IdentityProviderStatus,
  type IdentitySessionStart,
  type IdentityWebhookNotice,
  type RequestHeaders,
} from "./types";

/**
 * Didit (didit.me), built from its public documentation (docs.didit.me, read 2026-12-01):
 * «Create session», «Retrieve session», «Verification statuses», «Webhooks», «Database validation»
 * (Colombia: «Cédula verification», Registraduría / ANI), «Data retention», «Rate limiting».
 *
 *   Create   POST {base}/v3/session/  header `x-api-key`. Body: `workflow_id` (required, the
 *            workflow built in Didit's console: ID document + passive liveness + face match +
 *            database validation for Colombia), `vendor_data` (our session id), `callback` (where
 *            the member is sent back: the app's result page), `metadata`, `language`,
 *            `session_expiration_time` (seconds, 3600 to 2419200). Answer 201: `session_id`,
 *            `url` (the hosted verification page), `status` ("Not Started"), `expires_at`.
 *   Decision GET {base}/v3/session/{session_id}/decision/  header `x-api-key`. Top-level `status`
 *            and the V3 feature arrays: `id_verifications[]` (status, document_type,
 *            document_number, personal_number, issuing_state, warnings), `liveness_checks[]`,
 *            `face_matches[]`, `database_validations[]` (status, match_type: "full_match" |
 *            "partial_match" | "no_match", validations[]).
 *   Statuses "Not Started", "In Progress", "In Review", "Approved", "Declined", "Resubmitted",
 *            "Expired", "Abandoned", "Kyc Expired" (and "Awaiting User", KYB only). Matched
 *            case-insensitively: one example of the docs prints "APPROVED".
 *   Webhook  The webhook URL is set per destination in Didit's console, not per session. Headers
 *            `X-Timestamp` (Unix seconds; refused when more than 300 s away from now),
 *            `X-Signature` = HMAC-SHA256(secret, raw body) hex, `X-Signature-V2` =
 *            HMAC-SHA256(secret, the body as compact JSON with keys sorted recursively, Unicode
 *            unescaped) hex; for 24 h after a secret is rotated, the `-Previous` variants carry the
 *            old secret's. Either one checking is enough. Body: `session_id`, `status`,
 *            `webhook_type` ("status.updated", "data.updated", …), `vendor_data`, `event_id`,
 *            `decision` (on final statuses). Retried twice on 5xx/404/timeout. Order not guaranteed.
 *
 * The webhook only says "look again": the decision is always read back from the decision endpoint
 * with our key (`fetchDecision`), never taken from the notice's body.
 *
 * The API key and the webhook secret never leave this file except in the `x-api-key` header;
 * nothing here logs, and errors name the call and the HTTP status only (Didit's error body can
 * echo what it holds).
 */

export const DIDIT_PROVIDER = "didit";
export const DIDIT_DEFAULT_BASE_URL = "https://verification.didit.me";
/** Didit refuses a notice older (or newer) than this; so do we. */
export const DIDIT_WEBHOOK_WINDOW_SECONDS = 300;
/** Didit's own bounds for `session_expiration_time`. */
const MIN_EXPIRATION_SECONDS = 3600;
const MAX_EXPIRATION_SECONDS = 2_419_200;

export type DiditConfig = {
  apiKey: string;
  webhookSecret: string;
  workflowId: string;
  /** Without a trailing slash. Default `https://verification.didit.me`. */
  baseUrl: string;
};

export type DiditOptions = {
  fetch?: typeof fetch;
  /** Per request. Default 15 s. */
  timeoutMs?: number;
};

/** Didit's status words, normalised. Unknown words are "still on its way": the expiry deals with them. */
export function mapDiditStatus(status: unknown): IdentityProviderStatus {
  if (typeof status !== "string") return "pending";
  switch (status.trim().toLowerCase()) {
    case "approved":
      return "approved";
    case "declined":
      return "declined";
    case "resubmitted":
      return "resubmission";
    case "expired":
    case "abandoned":
    case "kyc expired":
      return "expired";
    default:
      // not started, in progress, in review, awaiting user
      return "pending";
  }
}

/* ---------- the webhook signature ---------- */

/** Keys sorted recursively, as Didit's `X-Signature-V2` canonical form (`sort_keys=True`). */
export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) out[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

/**
 * The text `X-Signature-V2` signs: compact JSON (`separators=(",", ":")`), keys sorted, Unicode
 * unescaped (`ensure_ascii=False`). `JSON.stringify` already writes non-ASCII as is, and a whole
 * float (`1.0`) is already `1` once parsed in JavaScript, which is what Didit's `shorten_floats` does.
 */
export function canonicalJson(body: unknown): string {
  return JSON.stringify(sortKeysDeep(body));
}

export function hmacHex(secret: string, text: string): string {
  return createHmac("sha256", secret).update(text, "utf8").digest("hex");
}

function sameHex(given: string | undefined, expected: string): boolean {
  if (typeof given !== "string" || !/^[0-9a-fA-F]{64}$/.test(given.trim())) return false;
  const left = Buffer.from(given.trim().toLowerCase(), "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function header(headers: RequestHeaders, name: string): string | undefined {
  const value = headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

/** Does any of Didit's signatures (current or, after a rotation, previous) check against our secret? */
export function diditSignatureOk(headers: RequestHeaders, rawBody: string, secret: string): boolean {
  const raw = hmacHex(secret, rawBody);
  if (sameHex(header(headers, "x-signature"), raw) || sameHex(header(headers, "x-signature-previous"), raw)) return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return false;
  }
  const v2 = hmacHex(secret, canonicalJson(parsed));
  return sameHex(header(headers, "x-signature-v2"), v2) || sameHex(header(headers, "x-signature-v2-previous"), v2);
}

/** `X-Timestamp` within `DIDIT_WEBHOOK_WINDOW_SECONDS` of now. */
export function diditTimestampOk(headers: RequestHeaders, now: Date): boolean {
  const text = header(headers, "x-timestamp");
  if (typeof text !== "string" || !/^\d{1,12}$/.test(text.trim())) return false;
  const seconds = Number(text.trim());
  return Math.abs(Math.floor(now.getTime() / 1000) - seconds) <= DIDIT_WEBHOOK_WINDOW_SECONDS;
}

/* ---------- the decision ---------- */

type DiditFeature = {
  status?: unknown;
  document_type?: unknown;
  document_number?: unknown;
  personal_number?: unknown;
  issuing_state?: unknown;
  match_type?: unknown;
  warnings?: unknown;
};

export type DiditDecisionBody = {
  session_id?: unknown;
  status?: unknown;
  vendor_data?: unknown;
  id_verifications?: unknown;
  liveness_checks?: unknown;
  face_matches?: unknown;
  database_validations?: unknown;
};

function first(list: unknown): DiditFeature | null {
  if (Array.isArray(list)) return list.length > 0 && list[0] !== null && typeof list[0] === "object" ? (list[0] as DiditFeature) : null;
  // a V2-shaped single object, if a destination is pinned to the old payload
  return list !== null && typeof list === "object" ? (list as DiditFeature) : null;
}

function statusWord(feature: DiditFeature | null): string | null {
  return feature && typeof feature.status === "string" ? feature.status.trim().toLowerCase() : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : typeof value === "number" ? String(value) : null;
}

/** The risk codes of a feature's warnings (`[{ risk: "…" }]`), for the reason and the log. Codes only. */
function riskCodes(feature: DiditFeature | null): string[] {
  if (!feature || !Array.isArray(feature.warnings)) return [];
  return feature.warnings
    .map((warning) => (warning && typeof warning === "object" ? (warning as { risk?: unknown }).risk : warning))
    .filter((risk): risk is string => typeof risk === "string" && /^[A-Z0-9_]{1,60}$/.test(risk))
    .slice(0, 10);
}

export function documentTypeOf(feature: DiditFeature | null): IdentityDocumentType | null {
  if (!feature) return null;
  const type = text(feature.document_type)?.toLowerCase() ?? "";
  const state = text(feature.issuing_state)?.toUpperCase() ?? "";
  if (!type) return null;
  if (type.includes("passport")) return "PP";
  const colombian = state === "COL" || state === "CO";
  if (colombian && /(residen|foreign|extranjer)/.test(type)) return "CE";
  if (colombian && /(identity|id card|national|c[ée]dula)/.test(type)) return "CC";
  return "other";
}

export function registryMatchOf(list: unknown): IdentityRegistryMatch | null {
  const entry = first(list);
  if (!entry) return null;
  const match = text(entry.match_type)?.toLowerCase();
  if (match === "full_match" || match === "partial_match" || match === "no_match") return match;
  return "inconclusive";
}

/** Why a session was declined or must be repeated: the first check that did not pass. */
export function reasonOf(body: DiditDecisionBody): IdentityReason | null {
  const passed = (word: string | null) => word === null || word === "approved";
  const document = first(body.id_verifications);
  if (!passed(statusWord(document))) {
    return riskCodes(document).some((risk) => /(READ|BLUR|GLARE|QUALITY|CROP|LIGHT|PHOTOCOPY|SCREEN)/.test(risk)) ? "document_unreadable" : "document_not_accepted";
  }
  if (!passed(statusWord(first(body.liveness_checks)))) return "liveness_failed";
  if (!passed(statusWord(first(body.face_matches)))) return "face_mismatch";
  const registry = first(body.database_validations);
  if (!passed(statusWord(registry)) || (registry && registryMatchOf(body.database_validations) !== "full_match")) return "registry_invalid";
  return null;
}

/** Didit's decision, reduced to what the identity module uses. The numbers are for hashing only. */
export function decisionOf(body: DiditDecisionBody): IdentityDecision {
  const status = mapDiditStatus(body.status);
  const document = first(body.id_verifications);
  const reason = status === "declined" || status === "resubmission" ? reasonOf(body) : null;
  return {
    status,
    reason,
    documentNumber: text(document?.document_number),
    personalNumber: text(document?.personal_number),
    documentType: documentTypeOf(document),
    registryMatch: registryMatchOf(body.database_validations),
    summary: {
      status: typeof body.status === "string" ? body.status.slice(0, 40) : null,
      // no key may be named like a document or a cédula: `scrubPayload` would drop it
      checks: {
        idCheck: statusWord(document),
        liveness: statusWord(first(body.liveness_checks)),
        face: statusWord(first(body.face_matches)),
        registry: statusWord(first(body.database_validations)),
      },
      risks: [...riskCodes(document), ...riskCodes(first(body.liveness_checks)), ...riskCodes(first(body.face_matches))].slice(0, 15),
    },
  };
}

/* ---------- the provider ---------- */

export function createDiditProvider(config: DiditConfig, options: DiditOptions = {}): IdentityProvider {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const baseUrl = config.baseUrl.replace(/\/+$/, "");

  const call = async <T>(method: "GET" | "POST", path: string, label: string, body?: unknown): Promise<T> => {
    const headers: Record<string, string> = { accept: "application/json", "x-api-key": config.apiKey };
    if (body !== undefined) headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new IdentityProviderError(`Didit ${method} ${label} did not answer`, { cause: error instanceof Error ? error.name : undefined });
    }
    const answer = await response.text();
    if (!response.ok) throw new IdentityProviderError(`Didit ${method} ${label} answered ${response.status}`);
    try {
      return JSON.parse(answer) as T;
    } catch {
      throw new IdentityProviderError(`Didit ${method} ${label} answered something that is not JSON`);
    }
  };

  const createSession = async (input: CreateIdentitySessionInput): Promise<IdentitySessionStart> => {
    const created = await call<{ session_id?: unknown; url?: unknown }>("POST", "/v3/session/", "/v3/session/", {
      workflow_id: config.workflowId,
      vendor_data: input.sessionId,
      callback: input.returnUrl,
      // an opaque reference, so Didit's console can tell attempts of one member apart; never the cédula
      metadata: { member_ref: input.memberRef },
      language: "es",
      session_expiration_time: Math.min(MAX_EXPIRATION_SECONDS, Math.max(MIN_EXPIRATION_SECONDS, Math.round(input.expiresInSeconds))),
    });
    const sessionId = text(created.session_id);
    const url = text(created.url);
    if (!sessionId || sessionId.length > 128) throw new IdentityProviderError("Didit created no session id");
    if (!url || !/^https:\/\//.test(url)) throw new IdentityProviderError("Didit gave no https verification URL");
    return { providerSessionId: sessionId, redirectUrl: url };
  };

  const fetchDecision = async (providerSessionId: string): Promise<IdentityDecision> => {
    const body = await call<DiditDecisionBody>("GET", `/v3/session/${encodeURIComponent(providerSessionId)}/decision/`, "/v3/session/:id/decision/");
    return decisionOf(body ?? {});
  };

  const verifyWebhook = (headers: RequestHeaders, rawBody: string, now: Date): IdentityWebhookNotice | null => {
    if (!diditTimestampOk(headers, now)) return null;
    if (!diditSignatureOk(headers, rawBody, config.webhookSecret)) return null;
    let body: { session_id?: unknown; vendor_data?: unknown; status?: unknown; webhook_type?: unknown; event_id?: unknown };
    try {
      body = JSON.parse(rawBody) as typeof body;
    } catch {
      return null;
    }
    if (!body || typeof body !== "object") return null;
    const providerSessionId = text(body.session_id);
    const vendor = text(body.vendor_data);
    return {
      providerSessionId: providerSessionId && providerSessionId.length <= 128 ? providerSessionId : null,
      sessionId: vendor && /^[0-9a-f-]{36}$/i.test(vendor) ? vendor.toLowerCase() : null,
      status: typeof body.status === "string" ? mapDiditStatus(body.status) : null,
      summary: {
        webhookType: typeof body.webhook_type === "string" ? body.webhook_type.slice(0, 60) : null,
        eventId: typeof body.event_id === "string" ? body.event_id.slice(0, 80) : null,
        status: typeof body.status === "string" ? body.status.slice(0, 40) : null,
      },
    };
  };

  return { name: DIDIT_PROVIDER, createSession, fetchDecision, verifyWebhook };
}
