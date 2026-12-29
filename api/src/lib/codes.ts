import crypto from "node:crypto";

/**
 * Short codes a person reads aloud or types: staff setup codes, invite codes.
 *
 * The alphabet has no 0/O, 1/I/L or U, so a code survives being read across a counter.
 * Only a keyed hash of a setup code is stored: 8 characters are about 39 bits, far too
 * few to resist an offline search if the table leaked, unless the key is somewhere else.
 */

export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";

export function randomCode(length = 8): string {
  let code = "";
  for (let index = 0; index < length; index += 1) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

/** What a person typed, as we compare it: upper case, no spaces or dashes. */
export function normaliseCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "");
}

export type CodePurpose = "staff_setup" | "login_code" | "phone_proof";

/** The six digits sent to a member's phone (21-Dec): digits only, so the phone's keyboard is the numeric one. */
export function randomDigits(length = 6): string {
  let code = "";
  for (let index = 0; index < length; index += 1) code += String(crypto.randomInt(10));
  return code;
}

/**
 * HMAC-SHA256 under a key derived for that purpose, so one kind of code never matches another.
 * Modules use `setupCodeHash` below, which fixes the key.
 */
export function hashCode(key: Buffer, purpose: CodePurpose, code: string): Buffer {
  const purposeKey = crypto.createHmac("sha256", key).update(`code:${purpose}:v1`).digest();
  return crypto.createHmac("sha256", purposeKey).update(normaliseCode(code), "utf8").digest();
}

export function codesMatch(expected: Buffer, actual: Buffer): boolean {
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/**
 * THE key of these codes, chosen once: the password pepper. A code is a credential (it sets a
 * password), so it hangs on the same secret as the passwords. The module that issues a code and
 * the module that checks it both call these two and nothing else; `hashCode` with a key of the
 * caller's choosing is for this file only.
 */
type CodeKeys = { passwordPepper: Buffer };

/** The stored form of a member's sign-in code (`login_codes.code_hash`, 0016). Not written since 0019: Verify keeps the codes. */
export function loginCodeHash(keys: CodeKeys, code: string): Buffer {
  return hashCode(keys.passwordPepper, "login_code", code);
}

/** A phone proof token (0019): 32 random bytes, base64url, handed to the phone that just received a code. */
export function randomProofToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/** The stored form of a phone proof (`phone_proofs.token_hash`, 0019). Case matters: the token is not typed by a person. */
export function phoneProofHash(keys: CodeKeys, token: string): Buffer {
  const purposeKey = crypto.createHmac("sha256", keys.passwordPepper).update("code:phone_proof:v1").digest();
  return crypto.createHmac("sha256", purposeKey).update(token, "utf8").digest();
}

/** The stored form of a staff setup code (`staff_users.setup_code_hash`). */
export function setupCodeHash(keys: CodeKeys, code: string): Buffer {
  return hashCode(keys.passwordPepper, "staff_setup", code);
}

/** An invite code for a cohort: readable, upper case, e.g. `AMIGOS-7K3Q`. */
export function randomInviteCode(prefix = "BRUJULA"): string {
  return `${prefix}-${randomCode(4)}`;
}

/** Invite codes are stored upper case and compared exactly; nothing is folded. */
export function normaliseInviteCode(input: string): string {
  return input.trim().toUpperCase().replace(/\s+/g, "");
}
