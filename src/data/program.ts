import { copy } from "@/src/i18n/strings";

import type { RewardId, StoreId } from "./rules";

/**
 * Brújula, the house program. The rules (constants and pure functions) live in `rules.ts`,
 * which the API compiles too; this file adds what needs customer copy or the Expo environment.
 */
export * from "./rules";

export function storeName(id: string): string {
  return copy.stores.names[id as StoreId] ?? id;
}

export function storeLedgerName(id: string): string {
  return copy.stores.ledger[id as StoreId] ?? id;
}

export function rewardName(id: RewardId): string {
  return copy.rewards[id].name;
}

export function rewardNote(id: RewardId): string {
  return copy.rewards[id].note;
}

export function productionBlocked(): boolean {
  return (process.env.EXPO_PUBLIC_ODOO_URL ?? "").includes(
    "libertariocoffee.odoo.com",
  );
}
