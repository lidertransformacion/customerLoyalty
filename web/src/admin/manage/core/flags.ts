import { FLAG_KEYS, type FlagKey } from "@/src/contract/flags";
import type { FlagRow } from "@/src/contract/api";

/**
 * Interruptores: the switches, grouped the way an owner thinks about them, and the ones that ask
 * before they move because they stop or open something for every store at once.
 */

export type FlagGroup = "system" | "program" | "data" | "later";

export const FLAG_GROUPS: readonly { id: FlagGroup; keys: readonly FlagKey[] }[] = [
  { id: "system", keys: ["maintenance"] },
  { id: "program", keys: ["signup_open", "invite_required", "earn_counter", "grain_at_counter", "redeem", "counter_redeem", "counter_search"] },
  { id: "data", keys: ["profile_details", "events_capture", "personalisation", "taste_questions", "feedback", "ai_recommendations", "ai_sentiment"] },
  { id: "later", keys: ["campaigns", "courtesies", "wallet", "payments", "wallet_passes", "push_notifications", "table_order", "bookings", "identity_verification", "leal_migration"] },
];

/** These ask in a sheet before they change (spec 5.4). */
export const CONFIRMED_FLAGS: readonly FlagKey[] = ["maintenance", "signup_open", "redeem", "counter_redeem", "profile_details"];

export function needsConfirmation(key: FlagKey): boolean {
  return CONFIRMED_FLAGS.includes(key);
}

/**
 * The rows in the order of `FLAG_GROUPS`. A key the API sends that no group names (a newer
 * server) goes to the last group, so nothing the server has is ever hidden.
 */
export function groupFlags(rows: readonly FlagRow[]): { id: FlagGroup; rows: FlagRow[] }[] {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const placed = new Set<string>();
  const groups = FLAG_GROUPS.map((group) => ({
    id: group.id,
    rows: group.keys.flatMap((key) => {
      const row = byKey.get(key);
      if (!row) return [];
      placed.add(key);
      return [row];
    }),
  }));
  const rest = rows.filter((row) => !placed.has(row.key));
  if (rest.length > 0) groups[groups.length - 1]!.rows.push(...rest);
  return groups.filter((group) => group.rows.length > 0);
}

/** Every key of the contract sits in exactly one group (checked by the tests). */
export function groupedKeys(): FlagKey[] {
  return FLAG_GROUPS.flatMap((group) => group.keys);
}

export { FLAG_KEYS };
