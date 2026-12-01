import type { Tier } from "@/src/data/rules";
import { copy } from "@/src/i18n/strings";

/**
 * What both wallets share: the words (`copy.walletPass` and the card names of `copy.tiers`, in
 * `src/i18n/strings.ts`) and the colours of each card, roughly those of `web/src/ui/tier-card.css`.
 */

export const passCopy = copy.walletPass;

export function tierName(tier: Tier): string {
  return copy.tiers.names[tier];
}

export type TierColors = { background: string; foreground: string; label: string };

/** Hex `#rrggbb`. Apple wants `rgb(r, g, b)`: see `appleRgb`. */
export const TIER_COLORS: Readonly<Record<Tier, TierColors>> = {
  cafe: { background: "#3d2216", foreground: "#f6e7d6", label: "#e9bf98" },
  plata: { background: "#c3c9d0", foreground: "#27313c", label: "#4f5a66" },
  oro: { background: "#c59a55", foreground: "#3d2a10", label: "#5c4216" },
  negra: { background: "#141416", foreground: "#ecebe7", label: "#d8c08a" },
};

export function appleRgb(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}

/**
 * The seals of the card's front, ten at a time, as the app draws them (`web/src/core/seals.ts`):
 * 1 to 10 fill the first collection, 11 to 20 the second; a full row stays full until the next stamp.
 */
export const SEALS_PER_COLLECTION = 10;

export function sealsShown(stamps: number): number {
  const count = Number.isFinite(stamps) ? Math.max(0, Math.floor(stamps)) : 0;
  if (count > 0 && count % SEALS_PER_COLLECTION === 0) return SEALS_PER_COLLECTION;
  return count % SEALS_PER_COLLECTION;
}

export function stampsText(stamps: number): string {
  return passCopy.stampsValue(sealsShown(stamps), SEALS_PER_COLLECTION);
}

/** `•••• 4321`, or nothing for an account without it. */
export function maskedAccount(last4: string | null): string {
  return last4 ? `•••• ${last4}` : "••••";
}
