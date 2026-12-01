import { CARD_CODE_PREFIX, COUNTER_TOKEN_PREFIX } from "@/src/contract/api";

import { normaliseCedula } from "../../../core/forms";

/**
 * What the one field of the counter holds: "Nombre y apellido, cédula o correo", or a member's
 * code typed by a USB scanner. Pure: the page decides which call to make from this.
 *
 * - starts with `LBT1.` (the app's rotating QR) or `BRJ1.` (the card in Apple or Google Wallet) →
 *   a code (a keyboard-wedge scanner types it, then Enter). A `BRJ1.` card code identifies and
 *   lets a purchase earn; the server refuses it for a redemption (`card_code_not_for_redeem`);
 * - only digits once dots, spaces and dashes are gone → a cedula (`counter.resolve`);
 * - has an `@` → an email (`counter.search`);
 * - anything else → a name (`counter.search`), two words at least.
 *
 * Nothing here is kept: the field's text lives in the field and in this answer, never in storage.
 */
export type QueryKind =
  | { kind: "empty" }
  | { kind: "code"; token: string; whole: boolean }
  | { kind: "cedula"; cedula: string }
  | { kind: "email"; email: string }
  | { kind: "name"; name: string }
  /** Something the server would refuse anyway: no round trip, one sentence. */
  | { kind: "invalid"; reason: QueryProblem };

/**
 * - `cedula`: digits, but not a whole cedula (6 to 10 digits, a 10-digit one starts with 1).
 * - `email`: has an `@` but does not look like an address.
 * - `name_short`: fewer than two words, or words too short (the server's rule).
 * - `name_chars`: digits or signs in a name. A name with digits is never searched.
 */
export type QueryProblem = "cedula" | "email" | "name_short" | "name_chars";

/** The code is upper-case base32 after the prefix: 37 bytes, 60 characters. */
export const COUNTER_TOKEN_PATTERN = /^LBT1\.[A-Z2-7]{60}$/;

/** The card code of a Wallet pass (`api/src/passes/cardcode.ts`): serial, version, MAC. */
export const CARD_CODE_PATTERN = /^BRJ1\.[A-Z2-7]{16}\.[1-9][0-9]{0,6}\.[A-Z2-7]{16}$/;

/** Either code the counter reads: the app's rotating QR or a Wallet pass. */
export function isWholeCode(text: string): boolean {
  return COUNTER_TOKEN_PATTERN.test(text) || CARD_CODE_PATTERN.test(text);
}

/** Separators a cashier types inside a cedula: `1.020.304.050`, `1020 304 050`, `1020-304050`. */
const CEDULA_SEPARATORS = /[\s.\-]/g;

/** Letters (any language), spaces, apostrophes and hyphens: what the server accepts as a name. */
const NAME_CHARS = /^[\p{L}\p{M}' ’-]+$/u;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The words of a name as the server splits them (on anything that is not a letter or a digit). */
export function nameWords(name: string): string[] {
  return name.split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word.length > 0);
}

/**
 * The server's rule for a name search: at least two words of two letters or more, one of them of
 * three or more. "Ana Gómez" and "Li Wei Zhou" pass; "Ana", "A Gómez" and "Al Bo" do not.
 */
export function nameIsSearchable(name: string): boolean {
  const words = nameWords(name).filter((word) => [...word].length >= 2);
  return words.length >= 2 && words.some((word) => [...word].length >= 3);
}

export function classifyQuery(raw: string): QueryKind {
  const text = raw.trim();
  if (text === "") return { kind: "empty" };

  if (text.startsWith(COUNTER_TOKEN_PREFIX) || text.startsWith(CARD_CODE_PREFIX)) return { kind: "code", token: text, whole: isWholeCode(text) };

  const compact = text.replace(CEDULA_SEPARATORS, "");
  if (/^\d+$/.test(compact)) {
    const cedula = normaliseCedula(compact);
    return cedula ? { kind: "cedula", cedula } : { kind: "invalid", reason: "cedula" };
  }

  if (text.includes("@")) {
    const email = text.toLowerCase();
    return EMAIL.test(email) ? { kind: "email", email } : { kind: "invalid", reason: "email" };
  }

  const name = text.replace(/\s+/g, " ");
  if (!NAME_CHARS.test(name)) return { kind: "invalid", reason: "name_chars" };
  if (!nameIsSearchable(name)) return { kind: "invalid", reason: "name_short" };
  return { kind: "name", name };
}
