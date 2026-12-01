import type { ConsentState, ContactKind, ContactView } from "@/src/contract/api";

/**
 * What a permission row says under its title. Every permission keeps its own date: the day it was
 * turned on, the day it was turned off, or nothing when the member never answered.
 */
export type ConsentLine = { kind: "on"; at: string } | { kind: "off"; at: string } | { kind: "never" };

export function consentLine(state: ConsentState): ConsentLine {
  if (!state.at) return { kind: "never" };
  return state.granted ? { kind: "on", at: state.at } : { kind: "off", at: state.at };
}

/** The member's recovery contact of that kind, if any (the server keeps at most one of each). */
export function contactOf(contacts: readonly ContactView[], kind: ContactKind): ContactView | null {
  return contacts.find((entry) => entry.kind === kind) ?? null;
}

/** The first letter of the name for the round avatar, upper case; a dot when there is no name. */
export function initialOf(name: string): string {
  const first = [...name.trim()][0];
  return first ? first.toLocaleUpperCase("es") : "·";
}
