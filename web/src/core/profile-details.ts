import { GENDERS, type Gender, type ProfileDetailsView, type SetProfileDetailsRequest } from "@/src/contract/api";

/**
 * The two optional details: gender and birth year.
 *
 * Never asked at sign-up. The member decides: every question has "Prefiero no decirlo", saying no
 * stores nothing but the fact that it was asked, and the answers can be changed or erased at any
 * time. Nothing here goes into usage events, storage or a URL: the answers live in the sheet's
 * memory until they are sent, and in the server's answer after that.
 *
 * Pure: the year is handed in.
 */

/** "Prefiero no decirlo": an answer, but not a value. */
export const PREFER_NOT = "none" as const;
export type PreferNot = typeof PREFER_NOT;

export type GenderChoice = Gender | PreferNot;
export type YearChoice = number | PreferNot;

/** The chips, in the order the sheet shows them. */
export const GENDER_CHOICES: readonly GenderChoice[] = [...GENDERS, PREFER_NOT];

/** Youngest and oldest age the question admits, as the server checks it. */
export const YOUNGEST_AGE = 18;
export const OLDEST_AGE = 100;

/** The years of the select, newest first: this year minus 18 down to this year minus 100. */
export function birthYears(thisYear: number): number[] {
  const years: number[] = [];
  for (let year = thisYear - YOUNGEST_AGE; year >= thisYear - OLDEST_AGE; year -= 1) years.push(year);
  return years;
}

export function isGender(value: unknown): value is Gender {
  return typeof value === "string" && (GENDERS as readonly string[]).includes(value);
}

/**
 * What the sheet holds while the member answers. `null` is "not answered yet"; `"none"` is
 * "Prefiero no decirlo". The box is the consent for these two details only.
 */
export type ProfileDraft = {
  gender: GenderChoice | null;
  birthYear: YearChoice | null;
  consent: boolean;
};

/** Values the member already gave. */
export function hasAnswers(view: ProfileDetailsView | null | undefined): boolean {
  return !!view && (view.gender !== null || view.birthYear !== null);
}

/**
 * Where the sheet starts: the answers already given, and the box ticked only if the consent in force
 * was given under the policy published now (a new policy is read and accepted again).
 */
export function draftFrom(view: ProfileDetailsView | null | undefined, policyVersion: string | null): ProfileDraft {
  const consentStands = !!view && view.consent.granted && policyVersion !== null && view.consent.policyVersion === policyVersion;
  return {
    gender: view && isGender(view.gender) ? view.gender : null,
    birthYear: view && typeof view.birthYear === "number" ? view.birthYear : null,
    consent: consentStands,
  };
}

function valueOf<T>(choice: T | PreferNot | null): T | null {
  return choice === null || choice === PREFER_NOT ? null : choice;
}

/** At least one question has an answer, "Prefiero no decirlo" included. */
export function answered(draft: ProfileDraft): boolean {
  return draft.gender !== null || draft.birthYear !== null;
}

/** "Guardar" works when the box is ticked and at least one answer is given. */
export function canSave(draft: ProfileDraft): boolean {
  return draft.consent && answered(draft);
}

/** A year the server will take for this year. */
export function yearInRange(year: number, thisYear: number): boolean {
  return Number.isInteger(year) && year <= thisYear - YOUNGEST_AGE && year >= thisYear - OLDEST_AGE;
}

/**
 * What "Guardar" sends.
 * - Some value given: `save`, with both fields (null for "Prefiero no decirlo" or not answered), and the consent.
 * - Only "Prefiero no decirlo": nothing is stored. If answers were stored before they are erased;
 *   otherwise it is a `decline`, which records only that the question was asked.
 * Null while "Guardar" would not work, or the year is out of range.
 */
export function requestFrom(draft: ProfileDraft, stored: ProfileDetailsView | null | undefined, thisYear: number): SetProfileDetailsRequest | null {
  if (!canSave(draft)) return null;
  const gender = valueOf(draft.gender);
  const birthYear = valueOf(draft.birthYear);
  if (birthYear !== null && !yearInRange(birthYear, thisYear)) return null;
  if (gender === null && birthYear === null) return hasAnswers(stored) ? { action: "erase" } : { action: "decline" };
  return { action: "save", gender, birthYear, consent: true };
}

/** "Ahora no" on Home and "Prefiero no decirlo" under the sheet: the question is not asked again. */
export const DECLINE: SetProfileDetailsRequest = { action: "decline" };

/** "Borrar mis respuestas". Works even with the flag off, for anyone who answered before. */
export const ERASE: SetProfileDetailsRequest = { action: "erase" };

/**
 * Where the member stands, for Settings.
 * - `answered`: at least one value is stored.
 * - `declined`: asked (or dismissed) and nothing stored.
 * - `open`: never asked.
 */
export type ProfileState = "answered" | "declined" | "open";

export function profileState(view: ProfileDetailsView | null | undefined): ProfileState {
  if (hasAnswers(view)) return "answered";
  return view?.askedAt ? "declined" : "open";
}

/**
 * Whether the quiet card shows on Home: the switch is on, the server asks for it (`profile_details`
 * among the nudges), nothing else holds the slot, and the member has not just said "Ahora no".
 */
export function showProfileCard(input: { flagOn: boolean; nudged: boolean; slotTaken: boolean; dismissed: boolean }): boolean {
  return input.flagOn && input.nudged && !input.slotTaken && !input.dismissed;
}

/** Whether Settings shows "Sobre ti": while the switch is on, and always for someone with answers to erase. */
export function showProfileSection(flagOn: boolean, view: ProfileDetailsView | null | undefined): boolean {
  return flagOn || hasAnswers(view);
}
