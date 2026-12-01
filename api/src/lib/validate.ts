import { z } from "zod";

import type { FieldErrors } from "@/src/contract/errors";
import { NAME_MAX_LENGTH, NAME_MIN_LENGTH } from "@/src/data/rules";

import { apiError } from "./errors";

/**
 * Request validation with zod, reported in the contract's shape:
 * `400 validation_failed` with `fields: { "amountCop": "out_of_range" }`.
 * Reasons are short machine words; the app owns the sentences.
 */

type Issue = z.core.$ZodIssue;

/** What arrived at the place an issue points to, or undefined when nothing did. */
function valueAt(root: unknown, path: readonly PropertyKey[]): unknown {
  let value = root;
  for (const key of path) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<PropertyKey, unknown>)[key];
  }
  return value;
}

function reasonOf(issue: Issue, missing: boolean): string {
  switch (issue.code) {
    case "invalid_type":
      return missing || issue.message.endsWith("received undefined") ? "required" : "invalid";
    case "invalid_value":
      // an enum or a literal that was not sent at all is missing, not wrong
      return missing ? "required" : "invalid";
    case "too_small":
      return issue.origin === "string" || issue.origin === "array" ? "too_short" : "out_of_range";
    case "too_big":
      return issue.origin === "string" || issue.origin === "array" ? "too_long" : "out_of_range";
    case "unrecognized_keys":
      return "unknown";
    default:
      return "invalid";
  }
}

/**
 * The name of a key nobody asked for, as it may be said back. A key is chosen by the sender, so
 * it is echoed only when it looks like a field name; anything else (a number the length of a
 * cedula sent as a key, a sentence) is reported as `_`, and never reaches an answer or a log.
 */
function unknownKeyName(key: string): string {
  return /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key) && !/\d{5,}/.test(key) ? key : "_";
}

/**
 * Zod issues as the contract's `fields`. `input` is what was parsed: with it a missing enum or
 * literal reads `required` like every other missing field, instead of `invalid`.
 */
export function fieldErrors(error: z.ZodError, prefix = "", input?: unknown): FieldErrors {
  const fields: FieldErrors = {};
  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) fields[[prefix, ...issue.path.map(String), unknownKeyName(key)].filter(Boolean).join(".")] ??= "unknown";
      continue;
    }
    const name = [prefix, ...issue.path.map(String)].filter(Boolean).join(".") || prefix || "body";
    const missing = input !== undefined && issue.path.length > 0 && valueAt(input, issue.path) === undefined;
    fields[name] ??= reasonOf(issue, missing);
  }
  return fields;
}

/** Parses or throws `validation_failed`. `where` prefixes the field names of params and query. */
export function parseWith<T>(schema: z.ZodType<T>, value: unknown, where: "body" | "query" | "params" = "body"): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw apiError("validation_failed", { fields: fieldErrors(result.error, where === "body" ? "" : where, value) });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A body with two (or more) shapes (`StaffPasswordRequest`, `ResolveMemberRequest`). `z.union`
 * reports a failure as one `invalid_union` issue with no path, which becomes `{ body: "invalid" }`
 * and tells the page nothing. Here `choose` looks at the keys that arrived and names the one shape
 * the request must then satisfy, so the answer is `validation_failed` with the fields of THAT
 * shape. The `ApiError` thrown by `parseWith` passes straight through zod to the error handler.
 */
export function oneShapeOf<T>(choose: (raw: Record<string, unknown>) => z.ZodType<T>): z.ZodType<T> {
  return z.unknown().transform((value): T => {
    const raw = isRecord(value) ? value : {};
    return parseWith(choose(raw), raw);
  });
}

/* ---------- pieces every module needs ---------- */

export const zUuid = z.uuid();

/** As typed: the cedula library normalises and judges it. Bounded so nothing huge gets hashed. */
export const zCedulaInput = z.string().min(5).max(40);

/** Bounded only; the policy (`assertPasswordAcceptable`) says whether it is good enough. */
export const zPasswordInput = z.string().min(1).max(1024);

export const zName = z
  .string()
  .transform((value) => value.replace(/\s+/g, " ").trim())
  .pipe(z.string().min(NAME_MIN_LENGTH).max(NAME_MAX_LENGTH));

export const zStoreId = z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/);

/**
 * A calendar date that exists (`YYYY-MM-DD`). The shape alone would let `2026-02-30` reach
 * PostgreSQL, which refuses it with 22008: a 500 where the request deserved a 400.
 */
export const zIsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  });

export const zIsoDateTime = z.iso.datetime({ offset: true });

/** Integer pesos. */
export const zCop = z.number().int().min(0).max(100_000_000);

export const zLocale = z.enum(["es", "en"]);

/** `?limit=&cursor=` as they arrive in a query string. */
export const zPageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().min(1).max(200).optional(),
});

export const DEFAULT_PAGE_SIZE = 50;

export { z };
