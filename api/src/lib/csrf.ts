import { CSRF_HEADER, CSRF_HEADER_VALUE } from "@/src/contract/api";

/**
 * Cross-site request forgery defence for a cookie session, without a token to store:
 *
 * 1. `SameSite=Lax` cookies already keep the session out of cross-site POSTs.
 * 2. Every state-changing request must carry an `Origin` we serve the app from.
 * 3. It must carry the custom header `X-LBT-CSRF: 1`. A plain HTML form cannot add a header,
 *    and a cross-origin `fetch` that adds one triggers a preflight we never answer (no CORS).
 * 4. If the browser sends `Sec-Fetch-Site`, it must say `same-origin`. iOS before 16.4 does
 *    not send it at all, so a missing header is accepted; a present and wrong one is not.
 *
 * GET, HEAD and OPTIONS never change state and are not checked.
 */

export type CsrfInput = {
  method: string;
  origin: string | undefined;
  secFetchSite: string | undefined;
  csrfHeader: string | undefined;
};

export type CsrfVerdict = { ok: true } | { ok: false; reason: "origin_missing" | "origin_not_allowed" | "header_missing" | "cross_site" };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function isStateChanging(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

export function checkCsrf(input: CsrfInput, allowedOrigins: readonly string[]): CsrfVerdict {
  if (!isStateChanging(input.method)) return { ok: true };
  if (!input.origin || input.origin === "null") return { ok: false, reason: "origin_missing" };
  if (!allowedOrigins.includes(input.origin)) return { ok: false, reason: "origin_not_allowed" };
  if (input.csrfHeader !== CSRF_HEADER_VALUE) return { ok: false, reason: "header_missing" };
  if (input.secFetchSite !== undefined && input.secFetchSite !== "same-origin") return { ok: false, reason: "cross_site" };
  return { ok: true };
}

export { CSRF_HEADER, CSRF_HEADER_VALUE };
