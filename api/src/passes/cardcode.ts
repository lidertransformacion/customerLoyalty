import crypto from "node:crypto";

import { CARD_CODE_PREFIX } from "@/src/contract/api";

import { base32Encode } from "../lib/countertoken";

/**
 * The card code, the QR of the Wallet card (schema 10):
 *
 *   `BRJ1.` serial `.` version `.` mac
 *
 * - `serial`: the card's own random id, 16 characters of upper-case base32 (80 bits). It is also the
 *   Apple serial number and the Google object id. It carries no cédula and no member id.
 * - `version`: `wallet_passes.code_version`, 1 and up. Bumping it revokes every code printed before.
 * - `mac`: HMAC-SHA256 of `BRJ1.<serial>.<version>` under a key derived from
 *   `WALLET_CARD_CODE_SECRET`, base32, first 16 characters (80 bits).
 *
 * Every character is in the QR alphanumeric set and survives a keyboard-wedge scanner. Static: a
 * pass cannot rotate, so the code only identifies and earns at the counter, never redeems.
 *
 * The same secret derives, under another label, each Apple pass's `authenticationToken` (32
 * characters) from its serial: nothing to store, and a leaked token opens only the web service
 * calls of that one pass (register a device, download that pass).
 */

const SERIAL = /^[A-Z2-7]{16}$/;
const CODE = /^BRJ1\.([A-Z2-7]{16})\.([1-9][0-9]{0,6})\.([A-Z2-7]{16})$/;
const MAC_CHARS = 16;
const TOKEN_CHARS = 32;

export function isSerial(text: string): boolean {
  return SERIAL.test(text);
}

/** A new random serial: 10 bytes, exactly 16 base32 characters. */
export function newSerial(): string {
  return base32Encode(crypto.randomBytes(10));
}

/** Whether `text` is spelled like a card code (which verifier to ask), not whether it is valid. */
export function isCardCode(text: string): boolean {
  return text.trim().toUpperCase().startsWith(CARD_CODE_PREFIX);
}

export type CardCodes = {
  issue: (serial: string, version: number) => string;
  /** The serial and version of a card code that is ours, else null. The version is judged by the caller against the database. */
  read: (text: string) => { serial: string; version: number } | null;
  /** The `authenticationToken` of the Apple pass with this serial. */
  appleAuthToken: (serial: string) => string;
  /** Timing-safe: is `token` the Apple token of this serial? */
  appleTokenMatches: (serial: string, token: string) => boolean;
};

export function createCardCodes(secret: Buffer): CardCodes {
  if (secret.length < 32) throw new Error("WALLET_CARD_CODE_SECRET is too short");
  const derive = (label: string) => crypto.createHmac("sha256", secret).update(label).digest();
  const codeKey = derive("card-code:v1");
  const tokenKey = derive("apple-pass-token:v1");
  const macOf = (body: string) => base32Encode(crypto.createHmac("sha256", codeKey).update(body, "utf8").digest()).slice(0, MAC_CHARS);
  const tokenOf = (serial: string) => base32Encode(crypto.createHmac("sha256", tokenKey).update(serial, "utf8").digest()).slice(0, TOKEN_CHARS);
  const same = (a: string, b: string) => {
    const left = Buffer.from(a, "utf8");
    const right = Buffer.from(b, "utf8");
    return left.length === right.length && crypto.timingSafeEqual(left, right);
  };

  return {
    issue(serial, version) {
      if (!SERIAL.test(serial) || !Number.isInteger(version) || version < 1 || version > 1_000_000) throw new Error("not a card serial or version");
      const body = `${CARD_CODE_PREFIX}${serial}.${version}`;
      return `${body}.${macOf(body)}`;
    },

    read(text) {
      if (typeof text !== "string" || text.length > 100) return null;
      const match = CODE.exec(text.trim().toUpperCase());
      if (!match) return null;
      const [, serial = "", version = "", mac = ""] = match;
      if (!same(macOf(`${CARD_CODE_PREFIX}${serial}.${version}`), mac)) return null;
      return { serial, version: Number(version) };
    },

    appleAuthToken: tokenOf,

    appleTokenMatches(serial, token) {
      return SERIAL.test(serial) && typeof token === "string" && same(tokenOf(serial), token);
    },
  };
}
