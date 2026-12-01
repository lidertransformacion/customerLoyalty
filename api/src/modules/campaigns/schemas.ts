import { CAMPAIGN_SURFACES, type CampaignInput, type SetCampaignStatusRequest } from "@/src/contract/api";
import { LEVELS, TIERS, type Level, type Tier } from "@/src/data/rules";

import { z, zIsoDateTime, zStoreId, zUuid } from "../../lib/validate";

/**
 * What the admin may type into a campaign. The contract fixes the shape (`CampaignInput`); the
 * sizes below are this module's, chosen so a message fits the card and the sheet that draw it.
 *
 * Text is cleaned before it is measured: a title made of spaces is an empty title.
 * Unknown keys are refused, so a typo (`startAt`) is an error and not a campaign without a date.
 */

export const NAME_MAX = 80;
export const KICKER_MAX = 40;
export const TITLE_MAX = 80;
export const BODY_MAX = 280;
export const CTA_LABEL_MAX = 30;
export const ROUTE_MAX = 120;
export const IMAGE_KEY_MAX = 120;
export const AUDIENCE_STORES_MAX = 20;
export const JOINED_WITHIN_DAYS_MAX = 3650;
/** `max_impressions_per_member` in the schema: 1 to 20. */
export const IMPRESSIONS_MIN = 1;
export const IMPRESSIONS_MAX = 20;
export const PRIORITY_MIN = -100;
export const PRIORITY_MAX = 100;

/** Anything a keyboard cannot type on purpose: control characters other than a line break. */
const CONTROL_CHARS = /[\u0000-\u0009\u000B-\u001F\u007F]/;

/** One line: runs of white space become one space. */
function line(max: number) {
  return z
    .string()
    .max(max * 8)
    .transform((value) => value.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1).max(max));
}

/** A paragraph: line breaks are kept (two in a row at most), everything else as `line`. */
function paragraph(max: number) {
  return z
    .string()
    .max(max * 8)
    .transform((value) =>
      value
        .replace(/\r\n?/g, "\n")
        .replace(/[^\S\n]+/g, " ")
        .replace(/ ?\n ?/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim(),
    )
    .pipe(z.string().min(1).max(max).refine((value) => !CONTROL_CHARS.test(value)));
}

/** An optional line: left out, or left blank in the form, both mean "none". */
function optionalLine(max: number) {
  return z
    .string()
    .max(max * 8)
    .transform((value) => value.replace(/\s+/g, " ").trim())
    .pipe(z.string().max(max))
    .transform((value) => (value === "" ? undefined : value))
    .optional();
}

const content = z.strictObject({
  kicker: optionalLine(KICKER_MAX),
  title: line(TITLE_MAX),
  body: paragraph(BODY_MAX),
  ctaLabel: optionalLine(CTA_LABEL_MAX),
});

/** An in-app route, never an outside link: the same pattern the table checks, and no `//host`. */
const route = z
  .string()
  .min(1)
  .max(ROUTE_MAX)
  .regex(/^\/[A-Za-z0-9/_-]*$/)
  .refine((value) => !value.includes("//"));

/** A key of the photo library (`coffee.jpg`), not a URL and not a path that climbs. */
const imageKey = z
  .string()
  .min(1)
  .max(IMAGE_KEY_MAX)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_./-]*$/)
  .refine((value) => !value.includes("..") && !value.includes("//"));

const level = z.custom<Level>((value) => typeof value === "string" && (LEVELS as readonly string[]).includes(value));
const tier = z.custom<Tier>((value) => typeof value === "string" && (TIERS as readonly string[]).includes(value));

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

/**
 * Every condition present must hold. An empty list is refused: it would be an audience of nobody,
 * and "everyone" is said by leaving the condition out.
 */
const audience = z.strictObject({
  levels: z.array(level).min(1).max(LEVELS.length * 2).transform(unique).optional(),
  tiers: z.array(tier).min(1).max(TIERS.length * 2).transform(unique).optional(),
  storeIds: z.array(zStoreId).min(1).max(AUDIENCE_STORES_MAX).transform(unique).optional(),
  minVerificationLevel: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional(),
  joinedWithinDays: z.number().int().min(1).max(JOINED_WITHIN_DAYS_MAX).optional(),
});

const fields = {
  name: line(NAME_MAX),
  surface: z.enum(CAMPAIGN_SURFACES),
  content: z.strictObject({ es: content, en: content.optional() }),
  ctaRoute: route.nullable().optional(),
  imageKey: imageKey.nullable().optional(),
  audience,
  startsAt: zIsoDateTime.nullable().optional(),
  endsAt: zIsoDateTime.nullable().optional(),
  maxImpressionsPerMember: z.number().int().min(IMPRESSIONS_MIN).max(IMPRESSIONS_MAX),
  priority: z.number().int().min(PRIORITY_MIN).max(PRIORITY_MAX).optional(),
  excludesControl: z.boolean().optional(),
};

/** `POST /admin/campaigns`. The window (`startsAt`, `endsAt`) is judged in the handler, which knows the time. */
export const campaignInput: z.ZodType<CampaignInput> = z.strictObject(fields);

/** `PATCH /admin/campaigns/:id`: any of the same fields. `content` and `audience` are replaced whole. */
export const campaignPatch: z.ZodType<Partial<CampaignInput>> = z.strictObject(fields).partial();

export const campaignStatus: z.ZodType<SetCampaignStatusRequest> = z.strictObject({
  status: z.enum(["active", "paused", "ended"]),
});

export const idParams = z.strictObject({ id: zUuid });
