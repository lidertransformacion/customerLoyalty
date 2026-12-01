import crypto from "node:crypto";

import { CEDULA_MAX_DIGITS, CEDULA_MIN_DIGITS, normaliseCedula } from "@/src/data/rules";

import { invalidField } from "./errors";

/**
 * The Colombian cedula, which is the member's login and is never stored in full.
 *
 * What the database keeps is `cedula_hmac` (HMAC-SHA256 under a key held in Secrets Manager)
 * and the last four digits. Why keyed: there are only about 10^10 possible numbers, so a plain
 * hash is reversed in seconds; with the key outside the database a dump, a snapshot or a
 * read-only role reveals no number and cannot be searched offline.
 *
 * A cedula must never reach a log line, a URL or an audit row. These helpers return the digits
 * only to the caller that is about to hash them.
 */

/** The reading of a typed cedula lives in `src/data/rules.ts`, so the browser's forms read the same one. */
export { CEDULA_MAX_DIGITS, CEDULA_MIN_DIGITS, normaliseCedula };

/** The normalised digits, or `400 validation_failed` on the given field. */
export function requireCedula(input: string, field = "cedula"): string {
  const digits = normaliseCedula(input);
  if (!digits) throw invalidField(field, "invalid");
  return digits;
}

/** The blind index: same person, same 32 bytes; nothing to learn from it without the key. */
export function cedulaHmac(key: Buffer, digits: string, market = "CO"): Buffer {
  if (!/^\d{6,10}$/.test(digits)) throw new Error("cedulaHmac needs normalised digits");
  return crypto.createHmac("sha256", key).update(`${market}|CC|${digits}`, "utf8").digest();
}

export function cedulaLast4(digits: string): string {
  return digits.slice(-4);
}

/** `•••• 4321`, the only form a screen ever shows. */
export function maskCedula(last4: string | null): string {
  return last4 ? `•••• ${last4}` : "••••";
}

export type CedulaParts = { hmac: Buffer; last4: string };

/** Everything the database stores about a cedula, straight from what was typed. */
export function cedulaParts(key: Buffer, input: string, field = "cedula"): CedulaParts {
  const digits = requireCedula(input, field);
  return { hmac: cedulaHmac(key, digits), last4: cedulaLast4(digits) };
}
