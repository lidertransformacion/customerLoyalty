import type { ProfileDetailsView } from "@/src/contract/api";
import { copy } from "@/src/i18n/strings";
import { describe, expect, it } from "vitest";

import { en } from "../i18n/en";
import {
  answered,
  birthYears,
  canSave,
  DECLINE,
  draftFrom,
  ERASE,
  GENDER_CHOICES,
  hasAnswers,
  PREFER_NOT,
  profileState,
  requestFrom,
  showProfileCard,
  showProfileSection,
  yearInRange,
  type ProfileDraft,
} from "./profile-details";

const YEAR = 2026;

function view(over: Partial<ProfileDetailsView> = {}): ProfileDetailsView {
  return { gender: null, birthYear: null, askedAt: null, consent: { granted: false, at: null, policyVersion: null }, ...over };
}

function draft(over: Partial<ProfileDraft> = {}): ProfileDraft {
  return { gender: null, birthYear: null, consent: false, ...over };
}

describe("the questions", () => {
  it("the gender chips are the four of the contract and 'Prefiero no decirlo', in that order, with no free text", () => {
    expect(GENDER_CHOICES).toEqual(["woman", "man", "non_binary", "other", PREFER_NOT]);
    expect(GENDER_CHOICES.filter((choice) => choice !== PREFER_NOT).map((choice) => copy.profileDetails.genders[choice as keyof typeof copy.profileDetails.genders])).toEqual([
      "Mujer",
      "Hombre",
      "No binario",
      "Otro",
    ]);
    expect(copy.profileDetails.preferNot).toBe("Prefiero no decirlo");
  });

  it("the years go from this year minus 18 down to this year minus 100", () => {
    const years = birthYears(YEAR);
    expect(years[0]).toBe(2008);
    expect(years[years.length - 1]).toBe(1926);
    expect(years).toHaveLength(83);
    expect(yearInRange(2008, YEAR)).toBe(true);
    expect(yearInRange(2009, YEAR)).toBe(false);
    expect(yearInRange(1925, YEAR)).toBe(false);
    expect(yearInRange(1990.5, YEAR)).toBe(false);
  });
});

describe("draftFrom: where the sheet starts", () => {
  it("a member who never answered starts with nothing chosen and the box unticked", () => {
    expect(draftFrom(undefined, "v1")).toEqual({ gender: null, birthYear: null, consent: false });
    expect(draftFrom(view(), "v1")).toEqual({ gender: null, birthYear: null, consent: false });
  });

  it("answers already given come back, and the box stays ticked only under the same policy", () => {
    const given = view({ gender: "man", birthYear: 1985, consent: { granted: true, at: "2026-11-30T15:00:00.000Z", policyVersion: "v1" } });
    expect(draftFrom(given, "v1")).toEqual({ gender: "man", birthYear: 1985, consent: true });
    expect(draftFrom(given, "v2").consent).toBe(false);
    expect(draftFrom(given, null).consent).toBe(false);
  });

  it("a value outside the contract is not trusted", () => {
    expect(draftFrom(view({ gender: "robot" as never }), "v1").gender).toBeNull();
  });
});

describe("Guardar", () => {
  it("needs the box and at least one answer", () => {
    expect(canSave(draft({ gender: "woman" }))).toBe(false);
    expect(canSave(draft({ consent: true }))).toBe(false);
    expect(canSave(draft({ consent: true, gender: "woman" }))).toBe(true);
    expect(canSave(draft({ consent: true, birthYear: PREFER_NOT }))).toBe(true);
    expect(answered(draft({ birthYear: 1990 }))).toBe(true);
  });

  it("sends both values and the consent", () => {
    expect(requestFrom(draft({ consent: true, gender: "non_binary", birthYear: 1990 }), view(), YEAR)).toEqual({ action: "save", gender: "non_binary", birthYear: 1990, consent: true });
  });

  it("'Prefiero no decirlo' on one question sends that value as empty", () => {
    expect(requestFrom(draft({ consent: true, gender: PREFER_NOT, birthYear: 1990 }), view({ gender: "woman", birthYear: 1990 }), YEAR)).toEqual({ action: "save", gender: null, birthYear: 1990, consent: true });
    expect(requestFrom(draft({ consent: true, gender: "other" }), view(), YEAR)).toEqual({ action: "save", gender: "other", birthYear: null, consent: true });
  });

  it("'Prefiero no decirlo' on both is a decline, or an erase when there were answers", () => {
    const none = draft({ consent: true, gender: PREFER_NOT, birthYear: PREFER_NOT });
    expect(requestFrom(none, view(), YEAR)).toEqual(DECLINE);
    expect(requestFrom(none, view({ birthYear: 1980 }), YEAR)).toEqual(ERASE);
  });

  it("sends nothing without the box, without an answer, or with a year the server would refuse", () => {
    expect(requestFrom(draft({ gender: "woman" }), view(), YEAR)).toBeNull();
    expect(requestFrom(draft({ consent: true }), view(), YEAR)).toBeNull();
    expect(requestFrom(draft({ consent: true, birthYear: 2015 }), view(), YEAR)).toBeNull();
  });

  it("decline and erase carry nothing but the action", () => {
    expect(DECLINE).toEqual({ action: "decline" });
    expect(ERASE).toEqual({ action: "erase" });
  });
});

describe("where the member stands", () => {
  it("answered, declined or never asked", () => {
    expect(profileState(undefined)).toBe("open");
    expect(profileState(view())).toBe("open");
    expect(profileState(view({ askedAt: "2026-11-30T15:00:00.000Z" }))).toBe("declined");
    expect(profileState(view({ askedAt: "2026-11-30T15:00:00.000Z", birthYear: 1990 }))).toBe("answered");
    expect(hasAnswers(view({ gender: "woman" }))).toBe(true);
  });

  it("the Home card shows only when the switch is on, the server asks, the slot is free and it was not just dismissed", () => {
    const base = { flagOn: true, nudged: true, slotTaken: false, dismissed: false };
    expect(showProfileCard(base)).toBe(true);
    expect(showProfileCard({ ...base, flagOn: false })).toBe(false);
    expect(showProfileCard({ ...base, nudged: false })).toBe(false);
    expect(showProfileCard({ ...base, slotTaken: true })).toBe(false);
    expect(showProfileCard({ ...base, dismissed: true })).toBe(false);
  });

  it("Settings keeps the section while the switch is on, and with it off only to erase answers given before", () => {
    expect(showProfileSection(true, view())).toBe(true);
    expect(showProfileSection(false, view())).toBe(false);
    expect(showProfileSection(false, view({ gender: "man" }))).toBe(true);
  });
});

describe("the copy", () => {
  it("says what the spec says, and English has its own words", () => {
    expect(copy.profileDetails.cardTitle).toBe("Cuéntanos un poco de ti");
    expect(copy.profileDetails.cardBody).toBe("Dos datos opcionales. Nos ayudan a entender quiénes vienen a la casa.");
    expect(copy.profileDetails.title).toBe("Sobre ti (opcional)");
    expect(copy.profileDetails.erased).toBe("Listo. Borramos tus respuestas.");
    expect(en.profileDetails?.preferNot).toBe("I prefer not to say");
    expect(Object.keys(en.profileDetails ?? {}).sort()).toEqual(Object.keys(copy.profileDetails).sort());
    expect(Object.keys(en.counterRedeemed ?? {}).sort()).toEqual(Object.keys(copy.counterRedeemed).sort());
  });
});
