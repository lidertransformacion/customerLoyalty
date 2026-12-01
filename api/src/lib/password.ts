import crypto from "node:crypto";

import type { WeakPasswordReason } from "@/src/contract/errors";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/src/data/rules";

import { CEDULA_MAX_DIGITS, CEDULA_MIN_DIGITS, cedulaHmac } from "./cedula";
import { isCommonPassword } from "./common-passwords";
import { apiError } from "./errors";

/**
 * Password hashing and the password policy.
 *
 * Hashing: argon2id from `node:crypto` (m = 19456 KiB, t = 2, p = 1), with the pepper as the
 * algorithm's own `secret`: a stolen database is useless without the key in Secrets Manager.
 * No native dependency.
 *
 * If the runtime has no `crypto.argon2` the fallback is scrypt (N = 2^15, r = 8, p = 1) with
 * `maxmem` raised (Node's default limit is below what these parameters need) and the pepper
 * applied as an HMAC of the password first. The choice is made once at startup by
 * `initPasswordHashing`, which hashes for real and reports what it chose. It is never silent,
 * and a stored hash always says which algorithm made it, so both verify on any runtime.
 *
 * At most two hashes run at a time: one costs about 19 MiB and a burst of sign-ins must not
 * starve a 0.5 vCPU task. More wait in a short queue; a full queue answers `503 unavailable`.
 */

export const ARGON2 = { memoryKiB: 19_456, passes: 2, parallelism: 1, tagLength: 32, saltLength: 16 } as const;
export const SCRYPT = { logN: 15, r: 8, p: 1, keyLength: 32, saltLength: 16, maxmem: 64 * 1024 * 1024 } as const;

export const MAX_CONCURRENT_HASHES = 2;
const MAX_QUEUED_HASHES = 32;

export type PasswordBackend = "argon2id" | "scrypt";

type Argon2Params = {
  message: Buffer;
  nonce: Buffer;
  parallelism: number;
  tagLength: number;
  memory: number;
  passes: number;
  secret?: Buffer;
};
type Argon2Fn = (
  algorithm: "argon2id",
  params: Argon2Params,
  callback: (error: Error | null, derived: Buffer) => void,
) => void;

function argon2Fn(): Argon2Fn | null {
  const candidate = (crypto as unknown as { argon2?: unknown }).argon2;
  return typeof candidate === "function" ? (candidate as Argon2Fn) : null;
}

export function detectPasswordBackend(): PasswordBackend {
  return argon2Fn() ? "argon2id" : "scrypt";
}

/* ---------- concurrency cap ---------- */

let running = 0;
const waiting: (() => void)[] = [];

async function limited<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT_HASHES) {
    if (waiting.length >= MAX_QUEUED_HASHES) throw apiError("unavailable", { retryAfter: 2 });
    // the finishing hash hands its slot straight to us: `running` does not move
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    running += 1;
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

/** For tests and for the readiness log: how many hashes are in flight and queued. */
export function hashingLoad(): { running: number; waiting: number } {
  return { running, waiting: waiting.length };
}

/* ---------- primitives ---------- */

/**
 * The bytes that are hashed. NFC first: "é" typed on an iPhone (one code point) and on a Mac
 * keyboard with a dead key (two) must be the same password, or a member is locked out by
 * changing phone. Applied on hash and on verify alike.
 */
function passwordBytes(password: string): Buffer {
  return Buffer.from(password.normalize("NFC"), "utf8");
}

function b64(buffer: Buffer): string {
  return buffer.toString("base64").replace(/=+$/, "");
}

function unb64(text: string): Buffer {
  return Buffer.from(text, "base64");
}

function argon2id(password: string, salt: Buffer, pepper: Buffer, params: { m: number; t: number; p: number; len: number }) {
  const fn = argon2Fn();
  if (!fn) return Promise.reject(new Error("argon2 is not available in this runtime"));
  return new Promise<Buffer>((resolve, reject) => {
    fn(
      "argon2id",
      {
        message: passwordBytes(password),
        nonce: salt,
        parallelism: params.p,
        tagLength: params.len,
        memory: params.m,
        passes: params.t,
        secret: pepper,
      },
      (error, derived) => (error ? reject(error) : resolve(Buffer.from(derived))),
    );
  });
}

function scrypt(password: string, salt: Buffer, pepper: Buffer, params: { logN: number; r: number; p: number; len: number }) {
  // scrypt has no secret input: key the password first, so the pepper is still needed to test a guess
  const keyed = crypto.createHmac("sha256", pepper).update(passwordBytes(password)).digest();
  return new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      keyed,
      salt,
      params.len,
      { N: 2 ** params.logN, r: params.r, p: params.p, maxmem: SCRYPT.maxmem },
      (error, derived) => (error ? reject(error) : resolve(derived)),
    );
  });
}

/* ---------- public API ---------- */

export type PasswordHasher = {
  backend: PasswordBackend;
  /** Returns a self-describing string: `$argon2id$v=19$m=19456,t=2,p=1$salt$hash`. */
  hash: (password: string) => Promise<string>;
  /** Constant-time comparison. False for a malformed stored hash, never a throw. */
  verify: (password: string, stored: string) => Promise<boolean>;
  /** Burns the same time as a real verification, for sign-ins against an account that does not exist. */
  verifyDummy: (password: string) => Promise<false>;
  /** True when the stored hash was not made with today's algorithm and parameters. */
  needsRehash: (stored: string) => boolean;
};

export function createPasswordHasher(pepper: Buffer, backend: PasswordBackend = detectPasswordBackend()): PasswordHasher {
  if (pepper.length < 16) throw new Error("The password pepper is too short");

  const hash = (password: string): Promise<string> =>
    limited(async () => {
      if (backend === "argon2id") {
        const salt = crypto.randomBytes(ARGON2.saltLength);
        const derived = await argon2id(password, salt, pepper, {
          m: ARGON2.memoryKiB,
          t: ARGON2.passes,
          p: ARGON2.parallelism,
          len: ARGON2.tagLength,
        });
        return `$argon2id$v=19$m=${ARGON2.memoryKiB},t=${ARGON2.passes},p=${ARGON2.parallelism}$${b64(salt)}$${b64(derived)}`;
      }
      const salt = crypto.randomBytes(SCRYPT.saltLength);
      const derived = await scrypt(password, salt, pepper, {
        logN: SCRYPT.logN,
        r: SCRYPT.r,
        p: SCRYPT.p,
        len: SCRYPT.keyLength,
      });
      return `$scrypt$ln=${SCRYPT.logN},r=${SCRYPT.r},p=${SCRYPT.p}$${b64(salt)}$${b64(derived)}`;
    });

  const derive = async (password: string, stored: string): Promise<{ expected: Buffer; actual: Buffer } | null> => {
    const parts = stored.split("$");
    if (parts[1] === "argon2id" && parts.length === 6) {
      const match = /^m=(\d+),t=(\d+),p=(\d+)$/.exec(parts[3] ?? "");
      if (parts[2] !== "v=19" || !match) return null;
      const [m, t, p] = [Number(match[1]), Number(match[2]), Number(match[3])];
      // refuse absurd parameters from a tampered row instead of allocating for them
      if (m < 8 || m > 262_144 || t < 1 || t > 10 || p < 1 || p > 4) return null;
      const expected = unb64(parts[5] ?? "");
      if (expected.length < 16) return null;
      const actual = await argon2id(password, unb64(parts[4] ?? ""), pepper, { m, t, p, len: expected.length });
      return { expected, actual };
    }
    if (parts[1] === "scrypt" && parts.length === 5) {
      const match = /^ln=(\d+),r=(\d+),p=(\d+)$/.exec(parts[2] ?? "");
      if (!match) return null;
      const [logN, r, p] = [Number(match[1]), Number(match[2]), Number(match[3])];
      if (logN < 10 || logN > 17 || r < 1 || r > 16 || p < 1 || p > 4) return null;
      const expected = unb64(parts[4] ?? "");
      if (expected.length < 16) return null;
      const actual = await scrypt(password, unb64(parts[3] ?? ""), pepper, { logN, r, p, len: expected.length });
      return { expected, actual };
    }
    return null;
  };

  const verify = (password: string, stored: string): Promise<boolean> =>
    limited(async () => {
      try {
        const result = await derive(password, stored);
        if (!result || result.expected.length !== result.actual.length) return false;
        return crypto.timingSafeEqual(result.expected, result.actual);
      } catch {
        return false;
      }
    });

  let dummy: Promise<string> | null = null;
  const verifyDummy = async (password: string): Promise<false> => {
    dummy ??= hash(crypto.randomBytes(18).toString("base64"));
    await verify(password, await dummy);
    return false;
  };

  const needsRehash = (stored: string): boolean => {
    if (backend === "argon2id") {
      return !stored.startsWith(`$argon2id$v=19$m=${ARGON2.memoryKiB},t=${ARGON2.passes},p=${ARGON2.parallelism}$`);
    }
    return !stored.startsWith(`$scrypt$ln=${SCRYPT.logN},r=${SCRYPT.r},p=${SCRYPT.p}$`);
  };

  return { backend, hash, verify, verifyDummy, needsRehash };
}

/**
 * Called once at boot: proves that the chosen algorithm really runs with its parameters
 * (a scrypt `maxmem` that is too low only fails at the first sign-up otherwise) and returns the
 * hasher with a note for the startup log. Throws when neither algorithm works.
 */
export async function initPasswordHashing(pepper: Buffer): Promise<{ hasher: PasswordHasher; note: string; degraded: boolean }> {
  const backend = detectPasswordBackend();
  const hasher = createPasswordHasher(pepper, backend);
  const started = Date.now();
  const probe = await hasher.hash("startup-self-test");
  if (!(await hasher.verify("startup-self-test", probe)) || (await hasher.verify("wrong", probe))) {
    throw new Error(`Password hashing self-test failed (${backend})`);
  }
  const ms = Date.now() - started;
  if (backend === "argon2id") {
    return { hasher, degraded: false, note: `password hashing: argon2id m=${ARGON2.memoryKiB} t=${ARGON2.passes} p=${ARGON2.parallelism} (hash + 2 verifies in ${ms} ms)` };
  }
  return {
    hasher,
    degraded: true,
    note: `password hashing: this runtime has no crypto.argon2, using scrypt N=2^${SCRYPT.logN} r=${SCRYPT.r} p=${SCRYPT.p} instead (hash + 2 verifies in ${ms} ms). Run on Node 26 to get argon2id.`,
  };
}

/* ---------- policy ---------- */

/** The separators people put inside a cedula: `1.032.456.789`, `1 032 456 789`. */
const CEDULA_SEPARATORS = /[\s.\-_,]/g;

/**
 * What the password is judged against.
 * - `cedula`: the digits as typed, when the request carries them (sign-up, the reset code).
 * - `account`: the keyed hash on file, when nobody has the digits any more (a signed-in change by
 *   a member, or by a staff member whose own cedula was registered). `hmac` null means "no cedula
 *   on file": nothing to compare with.
 */
export type PasswordContext = {
  cedula?: string;
  account?: { key: Buffer; hmac: Buffer | null };
};

/**
 * Does any run of 6 to 10 digits inside the password hash to this cedula? The question
 * `passwordProblem` asks with the digits in hand, turned round for when only the keyed hash is
 * known. Same reading: the password as typed, and with the separators of a cedula removed.
 * At most a few hundred HMACs for the longest password allowed.
 */
export function passwordContainsCedulaOf(key: Buffer, rawPassword: string, hmac: Buffer | null): boolean {
  if (!hmac) return false;
  const password = rawPassword.normalize("NFC");
  const candidates = new Set<string>();
  for (const text of [password, password.replace(CEDULA_SEPARATORS, "")]) {
    for (const run of text.match(/\d+/g) ?? []) {
      for (let length = CEDULA_MIN_DIGITS; length <= CEDULA_MAX_DIGITS; length += 1) {
        for (let start = 0; start + length <= run.length; start += 1) candidates.add(run.slice(start, start + length));
      }
    }
  }
  for (const digits of candidates) {
    // a stored cedula has no leading zero
    if (digits.startsWith("0")) continue;
    const candidate = cedulaHmac(key, digits);
    if (candidate.length === hmac.length && crypto.timingSafeEqual(candidate, hmac)) return true;
  }
  return false;
}

/**
 * The password rules, in the order the guest should hear about them. No composition rules:
 * length, not being one of the usual suspects, and not being built from the cedula.
 * Returns null when the password is fine.
 */
export function passwordProblem(rawPassword: string, context: PasswordContext = {}): WeakPasswordReason | null {
  // judged as it will be hashed
  const password = rawPassword.normalize("NFC");
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH) return "too_short";
  if (length > PASSWORD_MAX_LENGTH) return "too_long";
  const cedula = (context.cedula ?? "").replace(/\D/g, "").replace(/^0+/, "");
  if (cedula.length >= 5) {
    // "1.032.456.789" and "cc 1032456789!" both contain it once the separators are gone
    const digitsOnly = password.replace(CEDULA_SEPARATORS, "");
    if (password.includes(cedula) || digitsOnly.includes(cedula)) return "contains_cedula";
  }
  if (context.account && passwordContainsCedulaOf(context.account.key, password, context.account.hmac)) return "contains_cedula";
  if (isCommonPassword(password)) return "common";
  return null;
}

/**
 * Throws `422 weak_password` with the reason in `fields.password`: ALWAYS that key, whatever the
 * request calls its field (`password`, `newPassword`). The contract fixes it and both web clients
 * read the reason from there.
 */
export function assertPasswordAcceptable(password: string, context: PasswordContext = {}): void {
  const problem = passwordProblem(password, context);
  if (problem) throw apiError("weak_password", { fields: { password: problem } });
}
