import crypto from "node:crypto";

import { getCountryCallingCode, isSupportedCountry, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";

/**
 * Mobiles (29-Dec). The one reading of a phone number on the server: `libphonenumber`, with the
 * country of the app's selector for a number typed without its `+`. What comes out is E.164
 * (`+573001234567`), which is how `member_contacts.value` keeps it and how Twilio wants it.
 *
 * Only numbers that can receive a text are accepted: a mobile, or a line the plan cannot tell
 * from one (`FIXED_LINE_OR_MOBILE`, common outside Colombia). A landline, a premium number or a
 * number that is not valid for its country is refused as `validation_failed { phone: invalid }`.
 *
 * The browser does not carry this library (it is heavy): it checks the shape and the server reads.
 */

export type ParsedPhone = {
  /** `+573001234567`. */
  e164: string;
  /** ISO 3166-1 alpha-2 (`CO`). */
  country: string;
  /** The last four digits, for a masked view (`•••• 4567`) and the `otp_requests` row. */
  last4: string;
};

const MOBILE_TYPES = new Set(["MOBILE", "FIXED_LINE_OR_MOBILE", "PERSONAL_NUMBER", undefined]);

/** True for a country `libphonenumber` knows (and can therefore validate numbers of). */
export function isKnownCountry(code: string): code is CountryCode {
  return /^[A-Z]{2}$/.test(code) && isSupportedCountry(code as CountryCode);
}

/** The dialling code of a country, without the plus (`57`), or null for one the library does not know. */
export function dialCodeOf(code: string): string | null {
  return isKnownCountry(code) ? getCountryCallingCode(code) : null;
}

/**
 * A mobile as the account keeps it, or null when what was typed cannot be one. `defaultCountry`
 * (the selector) applies to a number without `+`; with `+` the number says its own country.
 */
export function parsePhone(input: string, defaultCountry: string | undefined): ParsedPhone | null {
  if (typeof input !== "string" || input.length > 40) return null;
  const typed = input.trim();
  if (typed === "" || /[^\d\s+().-]/.test(typed)) return null;
  const country = defaultCountry && isKnownCountry(defaultCountry) ? defaultCountry : undefined;
  let parsed;
  try {
    parsed = country ? parsePhoneNumberFromString(typed, country) : parsePhoneNumberFromString(typed);
  } catch {
    return null;
  }
  if (!parsed || !parsed.isValid() || !parsed.country) return null;
  if (!MOBILE_TYPES.has(parsed.getType())) return null;
  const e164 = parsed.number;
  return { e164, country: parsed.country, last4: e164.slice(-4) };
}

/** Keyed hash of a number, for the rows that count codes and proofs: nobody can read the numbers back from the table. */
export function phoneHmac(key: Buffer, e164: string): Buffer {
  if (!/^\+[1-9]\d{6,14}$/.test(e164)) throw new Error("phoneHmac needs a number in E.164");
  const phoneKey = crypto.createHmac("sha256", key).update("phone:v1").digest();
  return crypto.createHmac("sha256", phoneKey).update(e164, "utf8").digest();
}

/** Keyed hash of an email (29-Dec, 0022), lower case as the contact table keeps it: the same purpose as `phoneHmac`, under its own derived key. */
export function emailHmac(key: Buffer, email: string): Buffer {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email !== email.toLowerCase()) throw new Error("emailHmac needs a normalised email");
  const emailKey = crypto.createHmac("sha256", key).update("email:v1").digest();
  return crypto.createHmac("sha256", emailKey).update(email, "utf8").digest();
}
