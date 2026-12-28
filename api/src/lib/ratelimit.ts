import crypto from "node:crypto";

import { sql, type RawBuilder } from "kysely";

import type { Queryable } from "../db/tx";
import { apiError } from "./errors";

/**
 * Two brakes, both soft.
 *
 * 1. PER IP, IN MEMORY. A fixed-window counter per (bucket, address). It runs before the body is
 *    looked at and before any password hash, so a flood costs a map lookup and not 19 MiB of
 *    argon2 each. In memory because there is one task; storing it in Postgres would turn every
 *    anonymous request into a write. It resets on a deploy, which is fine.
 *
 * 2. PER ACCOUNT, IN `auth_throttle`. A progressive delay after repeated wrong passwords for the
 *    same subject: free for the first three, then 1 s, 2 s, 4 s … up to 15 minutes. The caller
 *    chooses the subject; for a member sign-in it is cedula + client network, so a stranger
 *    hammering somebody's cedula from elsewhere slows only themselves.
 *
 *    The gate and the count are ONE statement (`beginAttempt`), taken before the hash. A check
 *    followed later by "record the failure" lets every guess that arrives during the hash
 *    through: parallel guesses would only be slowed by the per-IP limit.
 *
 *      const subject = throttleSubject(ctx.env.cedulaHmacKey, "member_login", hmacHex, ipPrefix);
 *      await beginAttempt(ctx.db, subject, "member_login", now);     // 429 while paused
 *      const ok = member ? await hasher.verify(password, member.password_hash) : await hasher.verifyDummy(password);
 *      if (!ok) throw apiError("invalid_credentials");               // the attempt stays counted
 *      await clearThrottle(ctx.db, subject);                         // the right password: clean slate
 *
 * Neither ever locks an account. A hard lock on an identifier other people know (a cedula) hands
 * anyone a way to shut the owner out.
 */

/* ---------- 1. per IP ---------- */

export type IpLimit = { windowMs: number; max: number };

/** Sized for a whole shop behind one NAT address, not for one phone. */
export const IP_LIMITS = {
  /**
   * Sign-up, sign-in, reset consume, password changes, staff sign-in and setup: everything that
   * would hash. Failed validations count too. 60, not 30: a whole team signing up over one store
   * Wi-Fi on the first morning shares one address.
   */
  auth: { windowMs: 5 * 60_000, max: 60 },
  /** Everything else under /api/v1. The open counter sheet polls every five seconds. */
  api: { windowMs: 60_000, max: 600 },
} as const satisfies Record<string, IpLimit>;

export type IpBucket = keyof typeof IP_LIMITS;

export type IpVerdict = { allowed: true; remaining: number } | { allowed: false; retryAfter: number };

type Counter = { count: number; resetAt: number };

const MAX_TRACKED_KEYS = 50_000;

export class IpRateLimiter {
  private readonly counters = new Map<string, Counter>();
  private lastSweep = 0;

  constructor(
    private readonly limits: Record<string, IpLimit> = IP_LIMITS,
    private readonly maxKeys: number = MAX_TRACKED_KEYS,
  ) {}

  hit(bucket: string, key: string, nowMs: number = Date.now()): IpVerdict {
    const limit = this.limits[bucket];
    if (!limit) throw new Error(`Unknown rate-limit bucket: ${bucket}`);
    this.sweep(nowMs);
    const id = `${bucket}|${key}`;
    let counter = this.counters.get(id);
    if (!counter || counter.resetAt <= nowMs) {
      // A full map means an address flood. Forget the oldest window rather than grow without
      // bound; refusing every new address instead would let the flood shut everybody else out.
      if (!counter && this.counters.size >= this.maxKeys) {
        const oldest = this.counters.keys().next();
        if (!oldest.done) this.counters.delete(oldest.value);
      }
      counter = { count: 0, resetAt: nowMs + limit.windowMs };
      // delete first, so a renewed key moves to the young end of the map's insertion order
      this.counters.delete(id);
      this.counters.set(id, counter);
    }
    counter.count += 1;
    if (counter.count > limit.max) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((counter.resetAt - nowMs) / 1000)) };
    }
    return { allowed: true, remaining: limit.max - counter.count };
  }

  /** Throws `429 rate_limited` with `retryAfter` when the bucket is full. */
  check(bucket: string, key: string, nowMs: number = Date.now()): void {
    const verdict = this.hit(bucket, key, nowMs);
    if (!verdict.allowed) throw apiError("rate_limited", { retryAfter: verdict.retryAfter });
  }

  private sweep(nowMs: number): void {
    if (nowMs - this.lastSweep < 30_000) return;
    this.lastSweep = nowMs;
    for (const [id, counter] of this.counters) {
      if (counter.resetAt <= nowMs) this.counters.delete(id);
    }
  }

  reset(): void {
    this.counters.clear();
  }

  get size(): number {
    return this.counters.size;
  }
}

/* ---------- 2. per account ---------- */

/** Wrong guesses that cost nothing. */
export const THROTTLE_FREE_FAILURES = 3;
export const THROTTLE_MAX_DELAY_SECONDS = 15 * 60;
/** A subject left alone for a day starts again from zero. */
export const THROTTLE_FORGET_HOURS = 24;

/** The pause after the nth consecutive failure: 0, 0, 0, 1, 2, 4, 8 … capped at 15 minutes. */
export function throttleDelaySeconds(failures: number): number {
  if (failures <= THROTTLE_FREE_FAILURES) return 0;
  const exponent = Math.min(failures - THROTTLE_FREE_FAILURES - 1, 20);
  return Math.min(2 ** exponent, THROTTLE_MAX_DELAY_SECONDS);
}

/**
 * `password_change`: a signed-in member or staff member proving their current password. Its own
 * kind, so its subject can never collide with a sign-in's and the table says what was guessed at.
 */
export type ThrottleKind = "member_login" | "staff_login" | "password_reset" | "staff_setup" | "password_change" | "login_code";

/**
 * The row key: a keyed hash of what is being protected, so the table holds no cedula hash,
 * username or address that could be read back.
 * Member sign-in: `throttleSubject(key, "member_login", cedulaHmac.toString("hex"), ipPrefix)`.
 */
export function throttleSubject(key: Buffer, kind: ThrottleKind, ...parts: (string | null | undefined)[]): Buffer {
  const material = [kind, ...parts.map((part) => part ?? "-")].join("|");
  const throttleKey = crypto.createHmac("sha256", key).update("auth-throttle:v1").digest();
  return crypto.createHmac("sha256", throttleKey).update(material, "utf8").digest();
}

export type ThrottleVerdict = { allowed: true } | { allowed: false; retryAfter: number };

/**
 * A read-only look at the pause, for a screen or a test. It is NOT the gate: between this read
 * and the hash any number of parallel guesses pass. The gate is `beginAttempt`.
 */
export async function checkThrottle(db: Queryable, subject: Buffer, now: Date): Promise<ThrottleVerdict> {
  const row = await db
    .selectFrom("auth_throttle")
    .select(["next_allowed_at"])
    .where("subject_hash", "=", subject)
    .executeTakeFirst();
  if (!row || row.next_allowed_at <= now) return { allowed: true };
  return { allowed: false, retryAfter: Math.max(1, Math.ceil((row.next_allowed_at.getTime() - now.getTime()) / 1000)) };
}

/** `throttleDelaySeconds` as SQL, over the failure count the statement is about to store. */
function delaySql(failures: RawBuilder<number>): RawBuilder<number> {
  return sql<number>`CASE WHEN ${failures} <= ${THROTTLE_FREE_FAILURES} THEN 0
    ELSE LEAST(power(2, LEAST(${failures} - ${THROTTLE_FREE_FAILURES} - 1, 20))::int, ${THROTTLE_MAX_DELAY_SECONDS}) END`;
}

/**
 * The gate. Call it BEFORE verifying a password or a code, and `clearThrottle` when the guess was
 * right. One atomic statement both asks "is this subject still paused?" and counts the attempt,
 * so of any number of guesses arriving together exactly as many pass as the pause allows:
 * the row lock makes them take turns, and each sees the pause the one before it set.
 *
 * Throws `429 rate_limited` with the seconds left while the subject is paused. Otherwise returns
 * the attempts counted so far and the pause that now applies to the next one.
 */
export async function beginAttempt(
  db: Queryable,
  subject: Buffer,
  kind: ThrottleKind,
  now: Date,
): Promise<{ failures: number; retryAfter: number }> {
  const forgetBefore = new Date(now.getTime() - THROTTLE_FORGET_HOURS * 3_600_000);
  const next = sql<number>`(CASE WHEN auth_throttle.last_failure_at < ${forgetBefore} THEN 1 ELSE auth_throttle.failures + 1 END)`;
  const result = await sql<{ failures: number }>`
    INSERT INTO auth_throttle (subject_hash, kind, failures, first_failure_at, last_failure_at, next_allowed_at)
    VALUES (${subject}, ${kind}, 1, ${now}, ${now}, ${now})
    ON CONFLICT (subject_hash) DO UPDATE SET
      failures = ${next},
      first_failure_at = CASE WHEN auth_throttle.last_failure_at < ${forgetBefore} THEN ${now}::timestamptz ELSE auth_throttle.first_failure_at END,
      last_failure_at = ${now},
      next_allowed_at = ${now}::timestamptz + make_interval(secs => ${delaySql(next)})
    WHERE auth_throttle.next_allowed_at <= ${now}
    RETURNING failures
  `.execute(db);
  const failures = result.rows[0]?.failures;
  if (failures === undefined) {
    // no row came back: the subject is inside its pause and this attempt was not let through
    const verdict = await checkThrottle(db, subject, now);
    throw apiError("rate_limited", { retryAfter: verdict.allowed ? 1 : verdict.retryAfter });
  }
  return { failures, retryAfter: throttleDelaySeconds(failures) };
}

/** The right password: the slate is clean. */
export async function clearThrottle(db: Queryable, subject: Buffer): Promise<void> {
  await db.deleteFrom("auth_throttle").where("subject_hash", "=", subject).execute();
}

/** Housekeeping: drops subjects nobody has failed on for a day. Safe to call from any request. */
export async function sweepThrottle(db: Queryable, now: Date): Promise<number> {
  const before = new Date(now.getTime() - THROTTLE_FORGET_HOURS * 3_600_000);
  const result = await db.deleteFrom("auth_throttle").where("last_failure_at", "<", before).executeTakeFirst();
  return Number(result.numDeletedRows);
}
