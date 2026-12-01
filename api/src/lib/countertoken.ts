import crypto from "node:crypto";

import { COUNTER_TOKEN_PREFIX, type IdentifiedBy, type ScanInput } from "@/src/contract/api";
import { CANDIDATE_REF_MINUTES, COUNTER_TOKEN_SECONDS, MEMBER_REF_MINUTES, PRESENCE_MINUTES } from "@/src/data/rules";

import { apiError } from "./errors";

/**
 * Four signed, stateless blobs of the counter flow. None has a table.
 *
 * 1. THE COUNTER TOKEN, the QR on the member's phone.
 *    `LBT1.` + base32( version(1) | memberId(16) | expires(4, seconds) | mac(16) )
 *    HMAC-SHA256, truncated to 128 bits. Upper-case base32 keeps the QR in alphanumeric mode
 *    and survives a keyboard-wedge scanner. It lives 120 seconds and the app refreshes it every
 *    60, so a screenshot is dead in two minutes. It is not single use: a cashier who scans twice
 *    by mistake must not be stuck. It carries no cedula and no name.
 *
 * 2. THE MEMBER REFERENCE, what the counter page holds after resolving a member.
 *    `LBR1.` + base64url( version(1) | memberId(16) | staffId(16) | expires(4) | how(1) |
 *                         storeLen(1) | storeId | mac(16) )
 *    It binds this member to this staff member at this store, says how they were identified
 *    (QR or typed cedula) and expires in ten minutes. Every counter action sends it back, so a
 *    cashier never handles a member id and cannot act on somebody who was not resolved at
 *    their till a moment ago.
 *
 * 3. THE CANDIDATE REFERENCE (0002), what a name or email search at the counter hands back per hit.
 *    `LBC1.` + base64url( version(1) | memberId(16) | staffId(16) | expires(4) | by(1) |
 *                         storeLen(1) | storeId | mac(16) )
 *    Five minutes, this cashier and store. It opens nothing but the scanner: the counter sends it
 *    as `expect` of a QR resolve, and the QR must then belong to that member.
 *
 * 4. THE PRESENCE REFERENCE (0002), what a QR read with `purpose: "redeem"` mints.
 *    `LBP1.` + base64url( version(1) | memberId(16) | staffId(16) | expires(4) | via(1) | input(1) |
 *                         proof(16) | storeLen(1) | storeId | mac(16) )
 *    Three minutes, this cashier and store. `proof` is the first 16 bytes of SHA-256 of the QR as
 *    read (its one spelling), stored on the redemption under a unique index: one code, one reward.
 *    `readPresenceRef` does not judge expiry: the redeem handler replays a finished redemption
 *    before it looks at the clock.
 *
 * All use keys derived from COUNTER_TOKEN_KEY with a label, so one can never pass for another.
 */

const TOKEN_VERSION = 1;
const MAC_BYTES = 16;
const MEMBER_REF_PREFIX = "LBR1.";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0x1fff;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

/** Null when a character is outside the alphabet. */
export function base32Decode(text: string): Buffer | null {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of text) {
    const index = BASE32.indexOf(char);
    if (index < 0) return null;
    value = ((value << 5) | index) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function uuidToBytes(uuid: string): Buffer {
  const hex = uuid.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error("not a uuid");
  return Buffer.from(hex, "hex");
}

function bytesToUuid(bytes: Buffer): string {
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function seconds(at: Date): number {
  return Math.floor(at.getTime() / 1000);
}

function uint32(value: number): Buffer {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
}

export type CounterTokens = {
  /** For `GET /me/counter-token`. */
  issueCounterToken: (memberId: string, now: Date) => { token: string; expiresAt: Date };
  /**
   * Throws `400 token_invalid` or `410 token_expired`. `proof`: the first 16 bytes of SHA-256 of the
   * token in its one spelling (trimmed, upper case), what a redemption at the till stores.
   */
  verifyCounterToken: (token: string, now: Date) => { memberId: string; expiresAt: Date; proof: Buffer };
  /** For `POST /counter/members/resolve`. */
  issueMemberRef: (ref: MemberRefInput, now: Date) => { memberRef: string; expiresAt: Date };
  /**
   * Throws `400 member_ref_invalid` (not ours, or issued to another staff member or store)
   * or `410 member_ref_expired`.
   */
  verifyMemberRef: (memberRef: string, holder: { staffId: string; storeId: string }, now: Date) => MemberRef;
  /** For `POST /counter/members/search`: one per hit, `LBC1.`, five minutes. */
  issueCandidateRef: (ref: CandidateRefInput, now: Date) => { candidateRef: string; expiresAt: Date };
  /**
   * Throws `400 member_ref_invalid` (not ours, or issued to another staff member or store) or
   * `410 member_ref_expired`.
   */
  verifyCandidateRef: (candidateRef: string, holder: { staffId: string; storeId: string }, now: Date) => { memberId: string; by: CandidateBy };
  /** For a QR resolve with `purpose: "redeem"`: `LBP1.`, three minutes (`PRESENCE_MINUTES`). */
  issuePresenceRef: (ref: PresenceRefInput, now: Date) => { presenceRef: string; expiresAt: Date };
  /**
   * Throws `400 presence_invalid` (not ours, altered, or issued to another staff member or store).
   * Does NOT judge expiry: compare `expiresAt` with `now` after the replay check.
   */
  readPresenceRef: (presenceRef: string, holder: { staffId: string; storeId: string }) => PresenceRef;
};

/** How a search found the member before the code was read. */
export type CandidateBy = "name" | "email";

export type CandidateRefInput = { memberId: string; staffId: string; storeId: string; by: CandidateBy };

/** How the member was found before the code was read: the code itself, a typed cedula, a name or an email search. */
export type PresenceVia = "scan" | "cedula" | "name" | "email";

export type PresenceRefInput = { memberId: string; staffId: string; storeId: string; proof: Buffer; via: PresenceVia; input: ScanInput };

export type PresenceRef = { memberId: string; proof: Buffer; via: PresenceVia; input: ScanInput; expiresAt: Date };

/** The first 16 bytes of SHA-256 of a counter token in its one spelling. */
export function tokenProof(canonicalToken: string): Buffer {
  return crypto.createHash("sha256").update(canonicalToken, "utf8").digest().subarray(0, PROOF_BYTES);
}

export type MemberRefInput = {
  memberId: string;
  staffId: string;
  storeId: string;
  identifiedBy: IdentifiedBy;
  /** Schema 10: the QR was a Wallet card code (`BRJ1.`): it identifies and earns, it never hands over a reward. */
  card?: boolean;
};

export type MemberRef = MemberRefInput & { card: boolean; expiresAt: Date };

const HOW: Record<IdentifiedBy, number> = { qr: 1, cedula: 2 };
/** A QR read from a Wallet card: `identifiedBy` stays `qr`, the reference remembers it was the card. */
const HOW_CARD = 3;

/** The prefix of a candidateRef. Exported so `expect` of a QR resolve can be told apart from a memberRef. */
export const CANDIDATE_REF_PREFIX = "LBC1.";
const PRESENCE_REF_PREFIX = "LBP1.";

/**
 * Whether `text` is spelled like a candidateRef (`LBC1.`): which verifier to ask, not whether it is
 * valid. `verifyCandidateRef` still judges the signature, the holder and the expiry.
 */
export function isCandidateRef(text: string): boolean {
  return text.startsWith(CANDIDATE_REF_PREFIX);
}
const PROOF_BYTES = 16;

const BY: Record<CandidateBy, number> = { name: 1, email: 2 };
const VIA: Record<PresenceVia, number> = { scan: 1, cedula: 2, name: 3, email: 4 };
const INPUT: Record<ScanInput, number> = { camera: 1, keyboard: 2 };

function keyOf<T extends string>(table: Record<T, number>, value: number | undefined): T | null {
  const found = (Object.keys(table) as T[]).find((key) => table[key] === value);
  return found ?? null;
}

/**
 * The bytes of a signed base64url blob after `prefix`, or null when it is not one: wrong prefix,
 * too long, not base64url, or not in its one spelling.
 */
function decodeBlob(text: unknown, prefix: string, maxLength: number): Buffer | null {
  if (typeof text !== "string" || !text.startsWith(prefix) || text.length > maxLength) return null;
  const encoded = text.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  const bytes = Buffer.from(encoded, "base64url");
  return bytes.toString("base64url") === encoded ? bytes : null;
}

export function createCounterTokens(key: Buffer): CounterTokens {
  if (key.length < 32) throw new Error("COUNTER_TOKEN_KEY is too short");
  const derive = (label: string) => crypto.createHmac("sha256", key).update(label).digest();
  const tokenKey = derive("counter-token:v1");
  const refKey = derive("member-ref:v1");
  const candidateKey = derive("candidate-ref:v1");
  const presenceKey = derive("presence-ref:v1");
  const mac = (macKey: Buffer, body: Buffer) => crypto.createHmac("sha256", macKey).update(body).digest().subarray(0, MAC_BYTES);
  const sameMac = (a: Buffer, b: Buffer) => a.length === b.length && crypto.timingSafeEqual(a, b);

  return {
    issueCounterToken(memberId, now) {
      const expires = seconds(now) + COUNTER_TOKEN_SECONDS;
      const body = Buffer.concat([Buffer.from([TOKEN_VERSION]), uuidToBytes(memberId), uint32(expires)]);
      const token = COUNTER_TOKEN_PREFIX + base32Encode(Buffer.concat([body, mac(tokenKey, body)]));
      return { token, expiresAt: new Date(expires * 1000) };
    },

    verifyCounterToken(token, now) {
      const text = token.trim().toUpperCase();
      if (!text.startsWith(COUNTER_TOKEN_PREFIX) || text.length > 100) throw apiError("token_invalid");
      const encoded = text.slice(COUNTER_TOKEN_PREFIX.length);
      const bytes = base32Decode(encoded);
      if (!bytes || bytes.length !== 1 + 16 + 4 + MAC_BYTES || bytes[0] !== TOKEN_VERSION) throw apiError("token_invalid");
      // one token, one spelling: the spare bits of the last character must be zero
      if (base32Encode(bytes) !== encoded) throw apiError("token_invalid");
      const body = bytes.subarray(0, 21);
      if (!sameMac(mac(tokenKey, body), bytes.subarray(21))) throw apiError("token_invalid");
      const expires = body.readUInt32BE(17);
      if (seconds(now) >= expires) throw apiError("token_expired");
      return { memberId: bytesToUuid(body.subarray(1, 17)), expiresAt: new Date(expires * 1000), proof: tokenProof(text) };
    },

    issueMemberRef(ref, now) {
      const expires = seconds(now) + MEMBER_REF_MINUTES * 60;
      const store = Buffer.from(ref.storeId, "utf8");
      if (store.length === 0 || store.length > 64) throw new Error("store id out of range");
      const body = Buffer.concat([
        Buffer.from([TOKEN_VERSION]),
        uuidToBytes(ref.memberId),
        uuidToBytes(ref.staffId),
        uint32(expires),
        Buffer.from([ref.card && ref.identifiedBy === "qr" ? HOW_CARD : HOW[ref.identifiedBy], store.length]),
        store,
      ]);
      const memberRef = MEMBER_REF_PREFIX + Buffer.concat([body, mac(refKey, body)]).toString("base64url");
      return { memberRef, expiresAt: new Date(expires * 1000) };
    },

    verifyMemberRef(memberRef, holder, now) {
      if (typeof memberRef !== "string" || !memberRef.startsWith(MEMBER_REF_PREFIX) || memberRef.length > 300) {
        throw apiError("member_ref_invalid");
      }
      const encoded = memberRef.slice(MEMBER_REF_PREFIX.length);
      if (!/^[A-Za-z0-9_-]+$/.test(encoded)) throw apiError("member_ref_invalid");
      const bytes = Buffer.from(encoded, "base64url");
      if (bytes.toString("base64url") !== encoded) throw apiError("member_ref_invalid");
      const fixed = 1 + 16 + 16 + 4 + 2;
      if (bytes.length < fixed + 1 + MAC_BYTES || bytes[0] !== TOKEN_VERSION) throw apiError("member_ref_invalid");
      const storeLength = bytes[fixed - 1] ?? 0;
      if (bytes.length !== fixed + storeLength + MAC_BYTES) throw apiError("member_ref_invalid");
      const body = bytes.subarray(0, fixed + storeLength);
      if (!sameMac(mac(refKey, body), bytes.subarray(fixed + storeLength))) throw apiError("member_ref_invalid");

      const how = body[fixed - 2];
      const identifiedBy: IdentifiedBy | null = how === HOW.qr || how === HOW_CARD ? "qr" : how === HOW.cedula ? "cedula" : null;
      const staffId = bytesToUuid(body.subarray(17, 33));
      const storeId = body.subarray(fixed).toString("utf8");
      // a reference lifted from another till or another cashier is not valid here
      if (!identifiedBy || staffId !== holder.staffId.toLowerCase() || storeId !== holder.storeId) {
        throw apiError("member_ref_invalid");
      }
      const expires = body.readUInt32BE(33);
      if (seconds(now) >= expires) throw apiError("member_ref_expired");
      return { memberId: bytesToUuid(body.subarray(1, 17)), staffId, storeId, identifiedBy, card: how === HOW_CARD, expiresAt: new Date(expires * 1000) };
    },

    issueCandidateRef(ref, now) {
      const expires = seconds(now) + CANDIDATE_REF_MINUTES * 60;
      const store = Buffer.from(ref.storeId, "utf8");
      if (store.length === 0 || store.length > 64) throw new Error("store id out of range");
      const body = Buffer.concat([
        Buffer.from([TOKEN_VERSION]),
        uuidToBytes(ref.memberId),
        uuidToBytes(ref.staffId),
        uint32(expires),
        Buffer.from([BY[ref.by], store.length]),
        store,
      ]);
      const candidateRef = CANDIDATE_REF_PREFIX + Buffer.concat([body, mac(candidateKey, body)]).toString("base64url");
      return { candidateRef, expiresAt: new Date(expires * 1000) };
    },

    verifyCandidateRef(candidateRef, holder, now) {
      const bytes = decodeBlob(candidateRef, CANDIDATE_REF_PREFIX, 300);
      const fixed = 1 + 16 + 16 + 4 + 2;
      if (!bytes || bytes.length < fixed + 1 + MAC_BYTES || bytes[0] !== TOKEN_VERSION) throw apiError("member_ref_invalid");
      const storeLength = bytes[fixed - 1] ?? 0;
      if (bytes.length !== fixed + storeLength + MAC_BYTES) throw apiError("member_ref_invalid");
      const body = bytes.subarray(0, fixed + storeLength);
      if (!sameMac(mac(candidateKey, body), bytes.subarray(fixed + storeLength))) throw apiError("member_ref_invalid");

      const by = keyOf(BY, body[fixed - 2]);
      const staffId = bytesToUuid(body.subarray(17, 33));
      const storeId = body.subarray(fixed).toString("utf8");
      if (!by || staffId !== holder.staffId.toLowerCase() || storeId !== holder.storeId) throw apiError("member_ref_invalid");
      if (seconds(now) >= body.readUInt32BE(33)) throw apiError("member_ref_expired");
      return { memberId: bytesToUuid(body.subarray(1, 17)), by };
    },

    issuePresenceRef(ref, now) {
      const expires = seconds(now) + PRESENCE_MINUTES * 60;
      const store = Buffer.from(ref.storeId, "utf8");
      if (store.length === 0 || store.length > 64) throw new Error("store id out of range");
      if (ref.proof.length !== PROOF_BYTES) throw new Error("a presence proof is 16 bytes");
      const body = Buffer.concat([
        Buffer.from([TOKEN_VERSION]),
        uuidToBytes(ref.memberId),
        uuidToBytes(ref.staffId),
        uint32(expires),
        Buffer.from([VIA[ref.via], INPUT[ref.input]]),
        ref.proof,
        Buffer.from([store.length]),
        store,
      ]);
      const presenceRef = PRESENCE_REF_PREFIX + Buffer.concat([body, mac(presenceKey, body)]).toString("base64url");
      return { presenceRef, expiresAt: new Date(expires * 1000) };
    },

    readPresenceRef(presenceRef, holder) {
      const bytes = decodeBlob(presenceRef, PRESENCE_REF_PREFIX, 300);
      // version, member, staff, expires, via, input, proof, store length
      const fixed = 1 + 16 + 16 + 4 + 2 + PROOF_BYTES + 1;
      if (!bytes || bytes.length < fixed + 1 + MAC_BYTES || bytes[0] !== TOKEN_VERSION) throw apiError("presence_invalid");
      const storeLength = bytes[fixed - 1] ?? 0;
      if (bytes.length !== fixed + storeLength + MAC_BYTES) throw apiError("presence_invalid");
      const body = bytes.subarray(0, fixed + storeLength);
      if (!sameMac(mac(presenceKey, body), bytes.subarray(fixed + storeLength))) throw apiError("presence_invalid");

      const via = keyOf(VIA, body[37]);
      const input = keyOf(INPUT, body[38]);
      const staffId = bytesToUuid(body.subarray(17, 33));
      const storeId = body.subarray(fixed).toString("utf8");
      if (!via || !input || staffId !== holder.staffId.toLowerCase() || storeId !== holder.storeId) throw apiError("presence_invalid");
      return {
        memberId: bytesToUuid(body.subarray(1, 17)),
        proof: Buffer.from(body.subarray(39, 39 + PROOF_BYTES)),
        via,
        input,
        expiresAt: new Date(body.readUInt32BE(33) * 1000),
      };
    },
  };
}
