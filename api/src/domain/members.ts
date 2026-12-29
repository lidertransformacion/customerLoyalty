import { sql } from "kysely";

import type { Queryable } from "../db/tx";
import type { MemberRow } from "../db/types";
import { cedulaParts } from "../lib/cedula";

/**
 * Finding a member. Every lookup here leaves out deleted accounts: the unique index on the
 * cedula is partial (`WHERE status <> 'deleted'`), so a deleted row and a live one can share a
 * cedula, and a query without the filter may return the dead one.
 *
 * Sign-in, the counter (typed cedula) and the admin search all come through these, so "who is
 * behind this cedula" has one answer.
 */

const MARKET = "CO";

/** The live account behind a keyed cedula hash, or null. */
export async function findMemberByCedulaHmac(db: Queryable, hmac: Buffer, market = MARKET): Promise<MemberRow | null> {
  const row = await db
    .selectFrom("members")
    .selectAll()
    .where("market", "=", market)
    .where("cedula_hmac", "=", hmac)
    .where("status", "<>", "deleted")
    .executeTakeFirst();
  return row ?? null;
}

/**
 * The live account behind a cedula as somebody typed it, or null when nobody has it.
 * Throws `400 validation_failed` on `field` when what was typed cannot be a cedula.
 * Returns the hash too: sign-in needs it for the throttle subject even when there is no account.
 */
export async function findMemberByCedula(
  db: Queryable,
  key: Buffer,
  input: string,
  field = "cedula",
): Promise<{ member: MemberRow | null; hmac: Buffer; last4: string }> {
  const { hmac, last4 } = cedulaParts(key, input, field);
  return { member: await findMemberByCedulaHmac(db, hmac), hmac, last4 };
}

/** The account by id, unless it was deleted. Not a lock: use `withMemberLock` before changing anything. */
export async function findMemberById(db: Queryable, memberId: string): Promise<MemberRow | null> {
  const row = await db.selectFrom("members").selectAll().where("id", "=", memberId).where("status", "<>", "deleted").executeTakeFirst();
  return row ?? null;
}

/** Does this typed cedula belong to that member? For "cédula vista": the document in hand against the account. An account without a cedula (0016) matches none. */
export function cedulaMatchesMember(key: Buffer, input: string, member: Pick<MemberRow, "cedula_hmac">, field = "cedula"): boolean {
  const { hmac } = cedulaParts(key, input, field);
  return sameHmac(hmac, member.cedula_hmac);
}

/** Two keyed hashes, the second possibly absent (an account without a cedula, 0016). */
export function sameHmac(a: Buffer | null, b: Buffer | null): boolean {
  return a !== null && b !== null && a.length === b.length && a.equals(b);
}

/**
 * The live account whose live phone contact is this number (E.164), with that contact, or null.
 * One at most: `member_contacts_phone_identity` (0016). The door of a sign-in by code.
 */
export async function findMemberByPhone(db: Queryable, phone: string): Promise<{ member: MemberRow; contact: { id: string } } | null> {
  const contact = await db
    .selectFrom("member_contacts")
    .select(["id", "member_id"])
    .where("kind", "=", "phone")
    .where("value", "=", phone)
    .where("removed_at", "is", null)
    .executeTakeFirst();
  if (!contact) return null;
  const member = await findMemberById(db, contact.member_id);
  return member ? { member, contact: { id: contact.id } } : null;
}

/**
 * 29-Dec (0022): the live account whose live, VERIFIED email is this one (lower case), with that
 * contact, or null. One at most: `member_contacts_email_identity`. The door of a sign-in by a
 * code to the email; an unverified email never opens it.
 */
export async function findMemberByVerifiedEmail(db: Queryable, email: string): Promise<{ member: MemberRow; contact: { id: string } } | null> {
  const contact = await db
    .selectFrom("member_contacts")
    .select(["id", "member_id"])
    .where("kind", "=", "email")
    .where("value", "=", email)
    .where("removed_at", "is", null)
    .where("verified_at", "is not", null)
    .executeTakeFirst();
  if (!contact) return null;
  const member = await findMemberById(db, contact.member_id);
  return member ? { member, contact: { id: contact.id } } : null;
}

/* ------------------------------------------------------------------ */
/* 0002: finding a member by name or by email                          */
/* ------------------------------------------------------------------ */

/**
 * The words of a typed name: split on everything that is not a letter or a digit, so `%`, `_`,
 * hyphens, apostrophes and dots never reach a LIKE. Case and accents are left for the database
 * (`lbt_fold`). Who checks how many words and how long is the caller (the counter wants two).
 */
export function nameWords(typed: string): string[] {
  return typed.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0);
}

/**
 * Live accounts whose name has every word, accent- and case-insensitive (`members.name_folded`,
 * trigram-indexed). `word_prefix`: each word starts a word of the name ("gomez lau" finds
 * "Laura Gómez"); `contains`: each word is anywhere in the name. Ordered by the folded name, then
 * id; at most `limit` rows (ask for one more than you show to know there are more).
 * A word that folds to nothing (no letter or digit the fold keeps) matches nobody.
 */
export async function searchMembersByName(
  db: Queryable,
  words: string[],
  mode: "word_prefix" | "contains",
  limit: number,
): Promise<MemberRow[]> {
  if (words.length === 0 || limit <= 0) return [];
  const folded = await sql<{ word: string | null }>`SELECT lbt_fold(w) AS word FROM unnest(${words}::text[]) AS w`.execute(db);
  const patterns = folded.rows.map((row) => row.word ?? "");
  if (patterns.some((word) => word === "")) return [];
  let query = db.selectFrom("members").selectAll().where("status", "<>", "deleted");
  for (const word of patterns) {
    // lbt_fold left only a-z, 0-9 and single spaces: nothing in `word` is a LIKE wildcard
    query = query.where("name_folded", "like", mode === "word_prefix" ? `% ${word}%` : `%${word}%`);
  }
  return query.orderBy("name_folded").orderBy("id").limit(limit).execute();
}

/**
 * Live accounts with this exact email as a live contact (trimmed, lower case). Normally one; the
 * schema does not forbid two members from typing the same address.
 */
export async function findMembersByEmail(db: Queryable, email: string, limit: number): Promise<MemberRow[]> {
  const value = email.trim().toLowerCase();
  if (!value || limit <= 0) return [];
  return db
    .selectFrom("members")
    .selectAll("members")
    .innerJoin("member_contacts", "member_contacts.member_id", "members.id")
    .where("member_contacts.kind", "=", "email")
    .where("member_contacts.value", "=", value)
    .where("member_contacts.removed_at", "is", null)
    .where("members.status", "<>", "deleted")
    .orderBy("members.id")
    .limit(limit)
    .execute();
}
