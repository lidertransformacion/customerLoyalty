import {
  CAMPAIGN_SURFACES,
  type CampaignContent,
  type CampaignInput,
  type CampaignStats,
  type CampaignStatus,
  type CampaignSurface,
  type CampaignView,
  type VerificationLevel,
} from "@/src/contract/api";
import { LEVEL_TIERS, TIERS, type Tier } from "@/src/data/rules";

import { localDateTimeIso, localDateTimeOf } from "./dates";
import { cleanLine, hasIssues, parseWhole, type Checked, type Issues } from "./forms";

/**
 * Campañas: in-app messages of the house (a Home card or a sheet that opens once). Draft, then
 * active, paused or ended. The sizes mirror `api/src/modules/campaigns/schemas.ts`.
 */

export const CAMPAIGN_LIMITS = {
  name: 80,
  kicker: 40,
  title: 80,
  body: 280,
  ctaLabel: 30,
  joinedWithinDays: 3650,
  impressionsMin: 1,
  impressionsMax: 20,
  priorityMin: -100,
  priorityMax: 100,
} as const;

/** The in-app places a message's button can open. Never an outside link. */
export const CAMPAIGN_ROUTES = ["/menu", "/home", "/table", "/settings"] as const;

/** Photos of the member app's library a message can carry (`web/src/core/photos.ts`). */
export const CAMPAIGN_IMAGES = ["coffee.jpg", "espresso.jpg", "filter.jpg", "drinks.jpg", "bar.jpg", "brunch.jpg", "bread.jpg", "cakes.jpg", "cookies.jpg", "matcha.jpg"] as const;

export type CampaignField =
  | "name"
  | "surface"
  | "kicker"
  | "title"
  | "body"
  | "ctaLabel"
  | "ctaRoute"
  | "imageKey"
  | "audience"
  | "joinedWithinDays"
  | "startsAt"
  | "endsAt"
  | "maxImpressions"
  | "priority";

export const CAMPAIGN_FIELD_PATHS: Readonly<Record<CampaignField, readonly string[]>> = {
  name: ["name"],
  surface: ["surface"],
  kicker: ["content.es.kicker"],
  title: ["content.es.title"],
  body: ["content.es.body", "content"],
  ctaLabel: ["content.es.ctaLabel"],
  ctaRoute: ["ctaRoute"],
  imageKey: ["imageKey"],
  audience: ["audience.tiers", "audience.levels", "audience.storeIds", "audience.minVerificationLevel", "audience"],
  joinedWithinDays: ["audience.joinedWithinDays"],
  startsAt: ["startsAt"],
  endsAt: ["endsAt"],
  maxImpressions: ["maxImpressionsPerMember"],
  priority: ["priority"],
};

export type CampaignDraft = {
  name: string;
  surface: CampaignSurface;
  kicker: string;
  title: string;
  body: string;
  ctaLabel: string;
  ctaRoute: string | null;
  imageKey: string | null;
  /** Schema 7: the cards. A campaign stored with the old levels opens with them read as cards (`LEVEL_TIERS`) and is saved with cards. */
  tiers: Tier[];
  storeIds: string[];
  minVerificationLevel: VerificationLevel | null;
  joinedWithinDays: string;
  /** `YYYY-MM-DDTHH:mm`, Bogotá; empty for "from when it is activated" / "no end". */
  startsAt: string;
  endsAt: string;
  maxImpressions: string;
  priority: string;
  excludesControl: boolean;
  /** An English version made elsewhere is kept as it is; the form edits the Spanish one. */
  en: CampaignContent | null;
};

export const EMPTY_CAMPAIGN_DRAFT: CampaignDraft = {
  name: "",
  surface: "home_card",
  kicker: "",
  title: "",
  body: "",
  ctaLabel: "",
  ctaRoute: null,
  imageKey: "coffee.jpg",
  tiers: [],
  storeIds: [],
  minVerificationLevel: null,
  joinedWithinDays: "",
  startsAt: "",
  endsAt: "",
  maxImpressions: "1",
  priority: "0",
  excludesControl: true,
  en: null,
};

export function draftFromCampaign(view: CampaignView): CampaignDraft {
  const es = view.content.es;
  return {
    name: view.name,
    surface: view.surface,
    kicker: es.kicker ?? "",
    title: es.title,
    body: es.body,
    ctaLabel: es.ctaLabel ?? "",
    ctaRoute: view.ctaRoute,
    imageKey: view.imageKey,
    tiers: TIERS.filter((tier) => (view.audience.tiers ?? []).includes(tier) || (view.audience.levels ?? []).some((level) => LEVEL_TIERS[level].includes(tier))),
    storeIds: [...(view.audience.storeIds ?? [])],
    minVerificationLevel: view.audience.minVerificationLevel ?? null,
    joinedWithinDays: view.audience.joinedWithinDays === undefined ? "" : String(view.audience.joinedWithinDays),
    startsAt: localDateTimeOf(view.startsAt),
    endsAt: localDateTimeOf(view.endsAt),
    maxImpressions: String(view.maxImpressionsPerMember),
    priority: String(view.priority),
    excludesControl: view.excludesControl,
    en: view.content.en ?? null,
  };
}

function parseSigned(value: string): number | null {
  const text = value.trim();
  if (!/^-?\d{1,4}$/.test(text)) return null;
  return Number(text);
}

/** Paragraph rules of the API: line breaks kept (two in a row at most), other white space as one space. */
export function cleanParagraph(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isRoute(value: string): boolean {
  return value.length <= 120 && /^\/[A-Za-z0-9/_-]*$/.test(value) && !value.includes("//");
}

/** Every field of the form, judged as the API would. The whole input is sent on create and on edit. */
export function checkCampaign(draft: CampaignDraft): Checked<CampaignInput, CampaignField> {
  const issues: Issues<CampaignField> = {};
  const L = CAMPAIGN_LIMITS;
  const name = cleanLine(draft.name);
  const kicker = cleanLine(draft.kicker);
  const title = cleanLine(draft.title);
  const body = cleanParagraph(draft.body);
  const ctaLabel = cleanLine(draft.ctaLabel);
  if (!name) issues.name = "required";
  else if (name.length > L.name) issues.name = "too_long";
  if (!(CAMPAIGN_SURFACES as readonly string[]).includes(draft.surface)) issues.surface = "invalid";
  if (kicker.length > L.kicker) issues.kicker = "too_long";
  if (!title) issues.title = "required";
  else if (title.length > L.title) issues.title = "too_long";
  if (!body) issues.body = "required";
  else if (body.length > L.body) issues.body = "too_long";
  if (ctaLabel.length > L.ctaLabel) issues.ctaLabel = "too_long";
  if (draft.ctaRoute !== null && !isRoute(draft.ctaRoute)) issues.ctaRoute = "invalid";

  let joined: number | null = null;
  if (draft.joinedWithinDays.trim()) {
    joined = parseWhole(draft.joinedWithinDays);
    if (joined === null) issues.joinedWithinDays = "invalid";
    else if (joined < 1 || joined > L.joinedWithinDays) issues.joinedWithinDays = "out_of_range";
  }

  const startsAt = draft.startsAt ? localDateTimeIso(draft.startsAt) : null;
  const endsAt = draft.endsAt ? localDateTimeIso(draft.endsAt) : null;
  if (draft.startsAt && startsAt === null) issues.startsAt = "invalid";
  if (draft.endsAt && endsAt === null) issues.endsAt = "invalid";
  if (startsAt && endsAt && endsAt <= startsAt) issues.endsAt = "out_of_range";

  const impressions = parseWhole(draft.maxImpressions);
  if (!draft.maxImpressions.trim()) issues.maxImpressions = "required";
  else if (impressions === null) issues.maxImpressions = "invalid";
  else if (impressions < L.impressionsMin || impressions > L.impressionsMax) issues.maxImpressions = "out_of_range";

  const priority = draft.priority.trim() ? parseSigned(draft.priority) : 0;
  if (priority === null) issues.priority = "invalid";
  else if (priority < L.priorityMin || priority > L.priorityMax) issues.priority = "out_of_range";

  if (hasIssues(issues) || impressions === null || priority === null) return { ok: false, issues };

  const tiers = TIERS.filter((tier) => draft.tiers.includes(tier));
  const storeIds = [...new Set(draft.storeIds)];
  const es: CampaignContent = { title, body, ...(kicker ? { kicker } : {}), ...(ctaLabel ? { ctaLabel } : {}) };
  return {
    ok: true,
    value: {
      name,
      surface: draft.surface,
      content: draft.en ? { es, en: draft.en } : { es },
      ctaRoute: draft.ctaRoute,
      imageKey: draft.imageKey,
      audience: {
        ...(tiers.length > 0 ? { tiers } : {}),
        ...(storeIds.length > 0 ? { storeIds } : {}),
        ...(draft.minVerificationLevel !== null ? { minVerificationLevel: draft.minVerificationLevel } : {}),
        ...(joined !== null ? { joinedWithinDays: joined } : {}),
      },
      startsAt,
      endsAt,
      maxImpressionsPerMember: impressions,
      priority,
      excludesControl: draft.excludesControl,
    },
  };
}

/** Mirrors the API's `TRANSITIONS`: what each status can become. */
export const CAMPAIGN_TRANSITIONS: Readonly<Record<CampaignStatus, readonly Exclude<CampaignStatus, "draft">[]>> = {
  draft: ["active", "ended"],
  active: ["paused", "ended"],
  paused: ["active", "ended"],
  ended: [],
};

export function nextStatuses(status: CampaignStatus): readonly Exclude<CampaignStatus, "draft">[] {
  return CAMPAIGN_TRANSITIONS[status];
}

/** An ended campaign is read only. */
export function canEdit(status: CampaignStatus): boolean {
  return status !== "ended";
}

/** Taps and closes per time shown, 0..1, or null before it was shown. */
export function campaignRates(stats: CampaignStats): { tapped: number | null; dismissed: number | null } {
  if (stats.shown <= 0) return { tapped: null, dismissed: null };
  return { tapped: Math.min(1, stats.tapped / stats.shown), dismissed: Math.min(1, stats.dismissed / stats.shown) };
}

/** What the preview draws: the member's card as it would look, with the form's text so far. */
export function previewContent(draft: CampaignDraft): { kicker: string; title: string; body: string; ctaLabel: string } {
  return {
    kicker: cleanLine(draft.kicker),
    title: cleanLine(draft.title),
    body: cleanParagraph(draft.body),
    ctaLabel: cleanLine(draft.ctaLabel),
  };
}

const STATUS_ORDER: Record<CampaignStatus, number> = { active: 0, paused: 1, draft: 2, ended: 3 };

/** Live ones first, then paused, drafts and ended; newest first inside each. */
export function sortCampaigns(items: readonly CampaignView[]): CampaignView[] {
  return [...items].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.updatedAt.localeCompare(a.updatedAt));
}
