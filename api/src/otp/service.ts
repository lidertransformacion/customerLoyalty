import type { Locale } from "@/src/contract/api";
import type { OtpLimit } from "@/src/contract/errors";
import { LOGIN_CODE_MINUTES, OTP_PER_NETWORK_PER_HOUR, OTP_PER_PHONE_PER_DAY, OTP_PER_PHONE_PER_HOUR, OTP_RESEND_SECONDS } from "@/src/data/rules";

import { sql } from "kysely";

import { withTransaction, type Queryable, type Trx } from "../db/tx";
import type { OtpPurpose } from "../db/types";
import type { AppContext } from "../http/context";
import { audit } from "../lib/audit";
import { phoneProofHash, randomProofToken } from "../lib/codes";
import { apiError, invalidField } from "../lib/errors";
import { ipPrefix } from "../lib/ip";
import { parsePhone, phoneHmac, type ParsedPhone } from "../lib/phone";
import { beginAttempt, clearThrottle, throttleSubject } from "../lib/ratelimit";
import { addMinutes } from "../lib/time";
import { OtpSendError, type OtpStartResult } from "./types";

/**
 * What the handlers of the door share (29-Dec): reading the number, counting the requests, asking
 * the sender, judging its answer, and the proof a sign-up carries. The sender is `ctx.otp`
 * (`LOGIN_CODE_PROVIDER`); without one nothing here sends and nothing opens.
 *
 * Counting (each code costs the house money; a shop's Wi-Fi puts many customers behind one
 * address): per number (`OTP_RESEND_SECONDS` between two, `OTP_PER_PHONE_PER_HOUR`,
 * `OTP_PER_PHONE_PER_DAY`), per network (`OTP_PER_NETWORK_PER_HOUR`) and for the whole house
 * (`OTP_DAILY_LIMIT`). The count and the row are one transaction behind an advisory lock on the
 * number, so two taps on «Enviar» cannot both pass; the sender is asked AFTER the commit, and a
 * failed send still counts: paying twice for the same failure is what the limits are for.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How long the app waits when Twilio's own limit on a number says no (60202 / 60203). */
const SENDER_PAUSE_SECONDS = 600;

export type RequestedCode = {
  phone: ParsedPhone;
  receipt: OtpStartResult;
  expiresAt: Date;
  resendAfter: number;
};

/** The number as typed and the selector's country, or `400 validation_failed { [field]: "invalid" }`; then the house's list of countries. */
export function readPhone(ctx: AppContext, input: string, country: string | undefined, field = "phone"): ParsedPhone {
  const parsed = parsePhone(input, country ?? ctx.env.otp.allowedCountries[0]);
  if (!parsed) throw invalidField(field);
  if (!ctx.env.otp.allowedCountries.includes(parsed.country)) throw apiError("otp_country_not_allowed", { details: { country: parsed.country } });
  return parsed;
}

function tooMany(limit: OtpLimit, retryAfter: number): never {
  throw apiError("rate_limited", { retryAfter: Math.max(1, retryAfter), details: { otpLimit: limit } });
}

/** The throttle row of a number from a network: guesses at the code are slowed like guesses at a password. */
export function codeSubject(ctx: AppContext, e164: string, ip: string | undefined): Buffer {
  return throttleSubject(ctx.env.cedulaHmacKey, "login_code", e164, ipPrefix(ip));
}

/**
 * Counts and sends. Throws `503 login_code_unavailable` without a sender, `429 rate_limited` with
 * `details.otpLimit` when an allowance says no, `400 validation_failed { phone }` when the sender
 * refuses the number, `403 otp_number_blocked` when it blocks it, `503 otp_failed` when it fails.
 */
export async function sendCode(
  ctx: AppContext,
  input: {
    phone: ParsedPhone;
    purpose: OtpPurpose;
    /** The signed-in member (purpose `contact`), or the account behind the number if there is one (purpose `login`): only for the audit row. */
    memberId: string | null;
    locale: Locale;
    ip: string | undefined;
    requestId: string;
    now: Date;
    log: { warn: (object: object, message: string) => void; info: (object: object, message: string) => void };
  },
): Promise<RequestedCode> {
  const provider = ctx.otp;
  if (!provider) throw apiError("login_code_unavailable");
  const { phone, now } = input;
  const hmac = phoneHmac(ctx.env.cedulaHmacKey, phone.e164);
  const network = ipPrefix(input.ip);

  const requestId = await withTransaction(ctx.db, async (trx) => {
    // one number at a time: two taps on «Enviar» take turns here, and the second one sees the first
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${hmac.toString("hex")}, 0))`.execute(trx);
    const since = (ms: number) => new Date(now.getTime() - ms);
    const countRows = async (where: (q: ReturnType<typeof trx.selectFrom<"otp_requests">>) => typeof q, after: Date) => {
      const row = await where(trx.selectFrom("otp_requests"))
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("created_at", ">", after)
        .executeTakeFirstOrThrow();
      return Number(row.n);
    };

    const last = await trx.selectFrom("otp_requests").select("created_at").where("phone_hmac", "=", hmac).orderBy("created_at", "desc").limit(1).executeTakeFirst();
    if (last && last.created_at.getTime() + OTP_RESEND_SECONDS * 1000 > now.getTime()) {
      tooMany("resend", Math.ceil((last.created_at.getTime() + OTP_RESEND_SECONDS * 1000 - now.getTime()) / 1000));
    }
    if ((await countRows((q) => q.where("phone_hmac", "=", hmac), since(HOUR))) >= OTP_PER_PHONE_PER_HOUR) tooMany("phone", 15 * 60);
    if ((await countRows((q) => q.where("phone_hmac", "=", hmac), since(DAY))) >= OTP_PER_PHONE_PER_DAY) tooMany("phone", 6 * 3600);
    if (network && (await countRows((q) => q.where("ip_prefix", "=", network), since(HOUR))) >= OTP_PER_NETWORK_PER_HOUR) tooMany("network", 15 * 60);
    if ((await countRows((q) => q, since(DAY))) >= ctx.env.otp.dailyLimit) tooMany("house", 3600);

    const inserted = await trx
      .insertInto("otp_requests")
      .values({
        phone_hmac: hmac,
        phone_last4: phone.last4,
        country: phone.country,
        purpose: input.purpose,
        channel: provider.channel,
        member_id: input.memberId,
        ip_prefix: network,
        created_at: now,
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await audit(trx, {
      action: "member.login_code_sent",
      actor: { type: "member", id: input.purpose === "contact" ? input.memberId : null },
      ...(input.memberId ? { target: { type: "member", id: input.memberId } as const } : {}),
      requestId: input.requestId,
      ipPrefix: network,
      // which request row, how and why; never the number
      details: { otpRequestId: inserted.id, channel: provider.channel, purpose: input.purpose },
      at: now,
    });
    return inserted.id;
  });

  // after the commit: the sender is never asked inside a transaction
  let receipt: OtpStartResult;
  try {
    receipt = await provider.start({ to: phone.e164, locale: input.locale });
  } catch (error) {
    const failure = error instanceof OtpSendError ? error : new OtpSendError("failed", null, null);
    input.log.warn({ otp: { reason: failure.reason, senderCode: failure.senderCode, httpStatus: failure.httpStatus, to: `•••• ${phone.last4}`, otpRequestId: requestId } }, "login code not sent");
    await ctx.db.updateTable("otp_requests").set({ status: "failed", sender_error_code: failure.senderCode }).where("id", "=", requestId).execute().catch(() => undefined);
    if (failure.reason === "invalid_number") throw invalidField("phone");
    if (failure.reason === "too_many") tooMany("sender", SENDER_PAUSE_SECONDS);
    if (failure.reason === "blocked") throw apiError("otp_number_blocked");
    throw apiError("otp_failed");
  }
  await ctx.db.updateTable("otp_requests").set({ status: "sent", verification_sid: receipt.sid }).where("id", "=", requestId).execute().catch(() => undefined);
  input.log.info({ otp: { to: `•••• ${phone.last4}`, channel: receipt.channel, verificationSid: receipt.sid, otpRequestId: requestId } }, "login code sent");

  return { phone, receipt, expiresAt: addMinutes(now, LOGIN_CODE_MINUTES), resendAfter: OTP_RESEND_SECONDS };
}

/**
 * Asks the sender whether the code is the one it sent to that number. Returns only when it is;
 * every other outcome throws: `400 login_code_invalid` (a wrong code, counted by the sender and
 * slowed by the throttle), `410 login_code_expired` (none open: expired or already used),
 * `429 rate_limited` (the sender stopped taking guesses), `503 otp_failed` (the sender failed:
 * nothing is approved on a failure). The throttle is the gate before the sender is asked, as
 * before a password hash.
 */
export async function checkCode(ctx: AppContext, input: { phone: ParsedPhone; code: string; ip: string | undefined; now: Date }): Promise<void> {
  const provider = ctx.otp;
  if (!provider) throw apiError("login_code_unavailable");
  const subject = codeSubject(ctx, input.phone.e164, input.ip);
  await beginAttempt(ctx.db, subject, "login_code", input.now);
  let result;
  try {
    result = await provider.check({ to: input.phone.e164, code: input.code.replace(/\s+/g, "") });
  } catch {
    throw apiError("otp_failed");
  }
  if (result === "approved") {
    await clearThrottle(ctx.db, subject);
    return;
  }
  if (result === "wrong") throw apiError("login_code_invalid");
  if (result === "expired") throw apiError("login_code_expired");
  tooMany("sender", SENDER_PAUSE_SECONDS / 2);
}

/* ---------- the proof a sign-up carries ---------- */

/** Mints the proof for a number that just received a code and has no account: random token, hashed in the row, ten minutes. */
export async function issuePhoneProof(ctx: AppContext, db: Queryable, input: { phone: ParsedPhone; ip: string | undefined; now: Date }): Promise<{ token: string; expiresAt: Date }> {
  const token = randomProofToken();
  const expiresAt = addMinutes(input.now, LOGIN_CODE_MINUTES);
  await db
    .insertInto("phone_proofs")
    .values({
      phone_hmac: phoneHmac(ctx.env.cedulaHmacKey, input.phone.e164),
      token_hash: phoneProofHash({ passwordPepper: ctx.env.passwordPepper }, token),
      created_at: input.now,
      expires_at: expiresAt,
      ip_prefix: ipPrefix(input.ip),
    })
    .execute();
  return { token, expiresAt };
}

/** The proof's row if it is still good for this number at this instant: a read, before the sign-up's transaction orders its refusals. */
export async function findPhoneProof(ctx: AppContext, db: Queryable, token: string, phone: ParsedPhone, now: Date): Promise<{ id: string } | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const row = await db
    .selectFrom("phone_proofs")
    .select("id")
    .where("token_hash", "=", phoneProofHash({ passwordPepper: ctx.env.passwordPepper }, token))
    .where("phone_hmac", "=", phoneHmac(ctx.env.cedulaHmacKey, phone.e164))
    .where("used_at", "is", null)
    .where("expires_at", ">", now)
    .executeTakeFirst();
  return row ?? null;
}

/**
 * Spends the proof for the member it created: one UPDATE that only lands while the proof is still
 * open, so two sign-ups with the same proof cannot both pass. Throws `403 phone_proof_invalid`.
 */
export async function consumePhoneProof(trx: Trx, proofId: string, memberId: string, now: Date): Promise<void> {
  const spent = await trx
    .updateTable("phone_proofs")
    .set({ used_at: now, member_id: memberId })
    .where("id", "=", proofId)
    .where("used_at", "is", null)
    .where("expires_at", ">", now)
    .returning("id")
    .executeTakeFirst();
  if (!spent) throw apiError("phone_proof_invalid");
}
