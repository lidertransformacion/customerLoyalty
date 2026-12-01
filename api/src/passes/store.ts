import { sql } from "kysely";

import type { Tier } from "@/src/data/rules";

import type { Queryable } from "../db/tx";
import type { WalletPassRow } from "../db/types";
import { pgCode } from "../lib/errors";
import { newSerial } from "./cardcode";

/**
 * The card's row (`wallet_passes`, migration 0010) and what a pass shows. A member has no row until
 * they first ask for a pass; the counter's card code, the Apple web service and the update worker
 * all start from it.
 */

export type PassPlatform = "apple" | "google";

/**
 * The member's card, made on first use. `platform` records that the member took that pass, so the
 * update worker knows whom to push to (Apple) or patch (Google).
 */
export async function ensureWalletPass(db: Queryable, memberId: string, platform: PassPlatform | null, now: Date): Promise<WalletPassRow> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await db
        .insertInto("wallet_passes")
        // the database's clock, as the worker's `updated_at`: Apple's tags must only move forward
        .values({ member_id: memberId, serial: newSerial() })
        .onConflict((oc) => oc.column("member_id").doNothing())
        .execute();
      break;
    } catch (error) {
      // 80 random bits colliding is not going to happen; if it does, draw again
      if (pgCode(error) !== "23505" || attempt === 2) throw error;
    }
  }
  if (platform === "apple") {
    await db.updateTable("wallet_passes").set({ apple_issued_at: now }).where("member_id", "=", memberId).where("apple_issued_at", "is", null).execute();
  } else if (platform === "google") {
    await db.updateTable("wallet_passes").set({ google_issued_at: now }).where("member_id", "=", memberId).where("google_issued_at", "is", null).execute();
  }
  return db.selectFrom("wallet_passes").selectAll().where("member_id", "=", memberId).executeTakeFirstOrThrow();
}

export function passBySerial(db: Queryable, serial: string): Promise<WalletPassRow | undefined> {
  return db.selectFrom("wallet_passes").selectAll().where("serial", "=", serial).executeTakeFirst();
}

/**
 * Revokes the member's card code: the version goes up, the counter refuses every code printed
 * before, and the update worker sends the pass with the new one. False when the member has no card.
 * A counter password reset calls it (a lost phone takes its pass with it).
 */
export async function revokeCardCode(db: Queryable, memberId: string): Promise<boolean> {
  const result = await db
    .updateTable("wallet_passes")
    .set({ code_version: sql`code_version + 1`, change_seq: sql`change_seq + 1` } as never)
    .where("member_id", "=", memberId)
    .executeTakeFirst();
  return Number(result.numUpdatedRows) > 0;
}

/** Everything a pass shows, read now. */
export type PassContent = {
  serial: string;
  codeVersion: number;
  name: string;
  tier: Tier;
  cerezas: number;
  /** Live stamps (not revoked), as `MemberView.stampCount`. */
  stamps: number;
  cedulaLast4: string | null;
  /** Suspended or deleted: the pass is voided (Apple) or inactive (Google). */
  active: boolean;
  updatedAt: Date;
};

export async function passContent(db: Queryable, pass: WalletPassRow): Promise<PassContent> {
  const member = await db
    .selectFrom("members")
    .leftJoin("member_tiers", "member_tiers.member_id", "members.id")
    .select(["members.name", "members.cerezas", "members.cedula_last4", "members.status", "member_tiers.tier"])
    .where("members.id", "=", pass.member_id)
    .executeTakeFirstOrThrow();
  const stamps = await db
    .selectFrom("stamps")
    .select((eb) => eb.fn.countAll<string>().as("n"))
    .where("member_id", "=", pass.member_id)
    .where("revoked_at", "is", null)
    .executeTakeFirstOrThrow();
  const active = member.status === "active";
  return {
    serial: pass.serial,
    codeVersion: pass.code_version,
    name: active ? (member.name ?? "").trim() : "",
    tier: member.tier ?? "cafe",
    cerezas: member.cerezas,
    stamps: Number(stamps.n),
    cedulaLast4: active ? member.cedula_last4 : null,
    active,
    updatedAt: pass.updated_at,
  };
}
