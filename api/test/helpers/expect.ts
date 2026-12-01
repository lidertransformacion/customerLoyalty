import { expect } from "vitest";

import type { ErrorCode } from "@/src/contract/errors";

/**
 * "The request got past the door": the pipeline in front of every route (per-IP limit, CSRF,
 * session, role, store, client version, maintenance, feature flag) let it through.
 *
 * Tests of that pipeline assert THIS and not a status. While a route is a stub the answer behind
 * the door is 501; once a track writes the handler it becomes 200, 204 or a business error. A
 * test that says `toBe(501)` would then fail in a file its author never opened; this one keeps
 * passing, because it only says which refusals did NOT happen.
 */
export const DOOR_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "unauthenticated",
  "forbidden",
  "csrf_failed",
  "rate_limited",
  "feature_off",
  "client_outdated",
  "maintenance",
  "store_scope",
  "store_required",
  "password_change_required",
]);

type Answered = { status?: number; statusCode?: number; error?: { code: string } | null; body?: unknown };

function codeOf(res: Answered): string | null {
  if (res.error) return res.error.code;
  const body = typeof res.body === "string" ? safeParse(res.body) : res.body;
  if (body && typeof body === "object" && "error" in body) {
    const error = (body as { error?: { code?: unknown } }).error;
    return typeof error?.code === "string" ? error.code : null;
  }
  return null;
}

function safeParse(text: string): unknown {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** Passes for 2xx, for `501 not_implemented` and for any refusal that only a handler can give. */
export function expectPastTheDoor(res: Answered, hint?: string): void {
  const code = codeOf(res);
  const status = res.status ?? res.statusCode;
  expect(code === null || !DOOR_CODES.has(code as ErrorCode), `${hint ?? "request"} was stopped at the door: ${status} ${code}`).toBe(true);
}

/** The opposite: stopped by the pipeline with exactly this code. */
export function expectStoppedAtTheDoor(res: Answered, code: ErrorCode, hint?: string): void {
  expect(codeOf(res), hint).toBe(code);
}
