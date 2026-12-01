/**
 * The seals on the front of the card: the member's stamps shown ten at a time, as collections. Stamps
 * 1 to 10 fill «Colección 1», 11 to 20 «Colección 2», and so on. Display only: how stamps are earned,
 * and what they do for the level, is the server's (`src/data/rules.ts`), never this file's.
 */
export const SEALS_PER_COLLECTION = 10;

export type SealCollection = {
  /** 1 for stamps 1 to 10, 2 for 11 to 20… */
  collection: number;
  /** Seals filled in the row shown, 0 to 10. */
  filled: number;
  /** The row shown is full. It stays full until the next stamp starts the next collection. */
  complete: boolean;
};

export function sealCollection(stamps: number): SealCollection {
  const count = Number.isFinite(stamps) ? Math.max(0, Math.floor(stamps)) : 0;
  if (count > 0 && count % SEALS_PER_COLLECTION === 0) return { collection: count / SEALS_PER_COLLECTION, filled: SEALS_PER_COLLECTION, complete: true };
  return { collection: Math.floor(count / SEALS_PER_COLLECTION) + 1, filled: count % SEALS_PER_COLLECTION, complete: false };
}

/** A collection was just completed: the stamps went from below a multiple of ten to it. */
export function completedNow(before: number, after: number): boolean {
  return after > before && sealCollection(after).complete;
}
