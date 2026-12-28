import type {
  ConsentPurpose,
  ConsentRecord,
  ConsentState,
  ContactView,
  LedgerEntryView,
  MemberNudge,
  MemberTierView,
  MemberView,
  PolicyView,
  ProfileDetailsView,
  RedemptionView,
  RewardBlock,
  RewardView,
  StampView,
  StoreView,
  VerificationLevel,
} from "@/src/contract/api";
import { CONSENT_PURPOSES } from "@/src/contract/api";
import type { Flags } from "@/src/contract/flags";
import { REWARDS, canRedeemAt, isOncePerMember, levelFor, levelHeld, requiredLevelForReward } from "@/src/data/rules";

import type { Queryable } from "../db/tx";
import type { ConsentRow, ContactRow, LedgerRow, MemberRow, PolicyRow, RedemptionRow, StampRow, StoreRow } from "../db/types";
import { maskCedula } from "../lib/cedula";
import { apiError } from "../lib/errors";
import { welcomeAvailable } from "./redemptions";
import { liveStamps } from "./stamps";
import { memberTierView } from "./tiers";

/**
 * Rows into the shapes of the contract. Shared by every module so a member, a stamp or a ledger
 * line looks the same wherever it is returned. Pure mapping, plus the reads `buildMemberView` needs.
 */

export function toStoreView(row: StoreRow): StoreView {
  return { id: row.id, name: row.name, city: row.city, pilot: row.pilot };
}

export function toPolicyView(row: PolicyRow): PolicyView {
  return {
    version: row.version,
    dataPolicyUrl: row.data_policy_url,
    termsUrl: row.terms_url,
    effectiveFrom: row.effective_from.toISOString(),
  };
}

/** Store id to display name ("Calle 93"): the one name every screen shows (browser review N10). */
export type StoreNames = ReadonlyMap<string, string>;

/** Every store's display name, for the ledger lines of one answer. A handful of rows. */
export async function storeNames(db: Queryable): Promise<Map<string, string>> {
  const rows = await db.selectFrom("stores").select(["id", "name"]).execute();
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** One ledger row as the app and the panel read it. `names` from `storeNames`. */
export function toLedgerEntryView(row: LedgerRow, names?: StoreNames): LedgerEntryView {
  return {
    id: row.id,
    at: row.created_at.toISOString(),
    kind: row.kind,
    delta: row.delta,
    balanceAfter: row.balance_after,
    storeId: row.store_id,
    purchaseId: row.purchase_id,
    redemptionId: row.redemption_id,
    labelArgs: row.label_args,
    storeName: row.store_id ? (names?.get(row.store_id) ?? null) : null,
    debtDelta: row.debt_delta,
    debtAfter: row.debt_after,
  };
}

export function toStampView(row: StampRow): StampView {
  return {
    id: row.id,
    family: row.family,
    key: row.stamp_key,
    storeId: row.store_id,
    at: row.earned_at.toISOString(),
    freshUntil: row.fresh_until.toISOString(),
    revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
  };
}

export function toRedemptionView(row: RedemptionRow): RedemptionView {
  return {
    id: row.id,
    rewardId: row.reward_id,
    cost: row.cost,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    consumedAt: row.consumed_at ? row.consumed_at.toISOString() : null,
    consumedStoreId: row.consumed_store_id,
    initiatedBy: row.initiated_by,
    voidedAt: row.voided_at ? row.voided_at.toISOString() : null,
  };
}

/** One line of the consent book, as the member's export and the admin profile show it. */
export function toConsentRecord(row: ConsentRow): ConsentRecord {
  return {
    id: row.id,
    purpose: row.purpose,
    granted: row.granted,
    policyVersion: row.policy_version,
    source: row.source,
    at: row.created_at.toISOString(),
    textVersion: row.text_version,
  };
}

/** `•••• 4567` for a phone, `s•••@gmail.com` for an email. The full value never leaves the server. */
export function maskContact(kind: ContactRow["kind"], value: string): string {
  if (kind === "phone") return `•••• ${value.slice(-4)}`;
  const at = value.lastIndexOf("@");
  return at < 1 ? "•••" : `${value[0]}•••${value.slice(at)}`;
}

export function toContactView(row: ContactRow): ContactView {
  return {
    id: row.id,
    kind: row.kind,
    masked: maskContact(row.kind, row.value),
    verified: row.verified_at !== null,
    createdAt: row.created_at.toISOString(),
  };
}

/** First name and the initial of what follows, as the counter greets a member: `Laura G.` */
export function counterName(name: string | null): { firstName: string; lastInitial: string } {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  const last = parts.length > 1 ? (parts[1] ?? "") : "";
  return { firstName: parts[0] ?? "", lastInitial: last ? `${[...last][0]?.toUpperCase() ?? ""}.` : "" };
}

/** True while redemptions rest after a counter password reset. */
export function redemptionsFrozen(member: Pick<MemberRow, "redemptions_frozen_until">, now: Date): boolean {
  return member.redemptions_frozen_until !== null && member.redemptions_frozen_until > now;
}

/** Verification is enough and nothing is frozen. Says nothing about the balance. */
export function memberCanRedeem(member: Pick<MemberRow, "verification_level" | "redemptions_frozen_until" | "status">, now: Date): boolean {
  return member.status === "active" && canRedeemAt(member.verification_level) && !redemptionsFrozen(member, now);
}

function isConsentPurpose(purpose: string): purpose is ConsentPurpose {
  return (CONSENT_PURPOSES as readonly string[]).includes(purpose);
}

/**
 * The answer in force for each purpose of the sign-up and the settings; a purpose never answered
 * reads as not granted. Purposes outside `CONSENT_PURPOSES` (`demographics`) are left out: that
 * one travels in `profileDetails.consent` (`demographicsConsent`).
 */
export async function currentConsents(db: Queryable, memberId: string): Promise<Record<ConsentPurpose, ConsentState>> {
  const rows = await db.selectFrom("member_consents_current").selectAll().where("member_id", "=", memberId).execute();
  const consents = {} as Record<ConsentPurpose, ConsentState>;
  for (const purpose of CONSENT_PURPOSES) consents[purpose] = { granted: false, at: null, policyVersion: null };
  for (const row of rows) {
    if (!isConsentPurpose(row.purpose)) continue;
    consents[row.purpose] = { granted: row.granted, at: row.created_at.toISOString(), policyVersion: row.policy_version };
  }
  return consents;
}

const NOT_ANSWERED: ConsentState = { granted: false, at: null, policyVersion: null };

/** The `demographics` consent in force (the optional details), or "never answered". */
export async function demographicsConsent(db: Queryable, memberId: string): Promise<ConsentState> {
  const row = await db
    .selectFrom("member_consents_current")
    .select(["granted", "created_at", "policy_version"])
    .where("member_id", "=", memberId)
    .where("purpose", "=", "demographics")
    .executeTakeFirst();
  return row ? { granted: row.granted, at: row.created_at.toISOString(), policyVersion: row.policy_version } : NOT_ANSWERED;
}

/** The optional details as their owner sees them. */
export function profileDetailsView(
  member: Pick<MemberRow, "gender" | "birth_year" | "demographics_asked_at">,
  consent: ConsentState = NOT_ANSWERED,
): ProfileDetailsView {
  return {
    gender: member.gender,
    birthYear: member.birth_year,
    askedAt: member.demographics_asked_at ? member.demographics_asked_at.toISOString() : null,
    consent,
  };
}

/** How long a member who has not bought yet waits before the app asks for the optional details. */
const PROFILE_DETAILS_ASK_AFTER_MS = 24 * 3_600_000;

/**
 * Ask for the optional details when the flag is on, the member never answered nor dismissed the
 * question, and they have a purchase or the account is older than 24 hours.
 */
export function shouldAskProfileDetails(
  member: Pick<MemberRow, "demographics_asked_at" | "last_purchase_at" | "created_at">,
  options: MemberViewOptions,
): boolean {
  if (!options.flags.profile_details || member.demographics_asked_at !== null) return false;
  return member.last_purchase_at !== null || options.now.getTime() - member.created_at.getTime() > PROFILE_DETAILS_ASK_AFTER_MS;
}

export async function hasConsent(db: Queryable, memberId: string, purpose: ConsentPurpose): Promise<boolean> {
  const row = await db
    .selectFrom("member_consents_current")
    .select("granted")
    .where("member_id", "=", memberId)
    .where("purpose", "=", purpose)
    .executeTakeFirst();
  return row?.granted === true;
}

export type MemberViewOptions = { now: Date; flags: Flags };

/**
 * The member as their own app sees them: the answer of sign-up, sign-in, `GET /me` and every
 * member mutation. Reads the row again, so call it after the transaction that changed it.
 */
export async function buildMemberView(db: Queryable, memberId: string, options: MemberViewOptions): Promise<MemberView> {
  const member = await db.selectFrom("members").selectAll().where("id", "=", memberId).executeTakeFirst();
  if (!member || member.status === "deleted") throw apiError("unauthenticated");
  const [stamps, contacts, consents, lastLedger, tasteCount, held, demographics, tier, welcome] = await Promise.all([
    liveStamps(db, memberId),
    db.selectFrom("member_contacts").selectAll().where("member_id", "=", memberId).where("removed_at", "is", null).orderBy("kind", "desc").orderBy("created_at").execute(), // phone, then email
    currentConsents(db, memberId),
    db.selectFrom("cereza_ledger").select("id").where("member_id", "=", memberId).orderBy("id", "desc").limit(1).executeTakeFirst(),
    db.selectFrom("taste_answers").select((eb) => eb.fn.countAll<string>().as("n")).where("member_id", "=", memberId).executeTakeFirst(),
    // a hold past its time is no longer waiting, even before anything has given its cerezas back
    db.selectFrom("redemptions").select("id").where("member_id", "=", memberId).where("status", "=", "held").where("expires_at", ">", options.now).executeTakeFirst(),
    demographicsConsent(db, memberId),
    memberTierView(db, member, options.now),
    welcomeAvailable(db, memberId),
  ]);
  return memberViewFrom(
    member,
    {
      stamps,
      contacts,
      consents,
      lastLedgerId: lastLedger?.id ?? null,
      tasteAnswers: Number(tasteCount?.n ?? 0),
      activeRedemptionId: held?.id ?? null,
      welcomeAvailable: welcome,
      demographicsConsent: demographics,
      tier,
    },
    options,
  );
}

export type MemberViewParts = {
  stamps: StampRow[];
  contacts: ContactRow[];
  consents: Record<ConsentPurpose, ConsentState>;
  lastLedgerId: string | null;
  tasteAnswers: number;
  /** The held redemption that has not run out, if any. */
  activeRedemptionId: string | null;
  /** Schema 12: the member has not received the welcome experience (`welcomeAvailable()`). */
  welcomeAvailable: boolean;
  /**
   * The `demographics` consent in force (`demographicsConsent`). Left out, `profileDetails.consent`
   * reads as never answered: a caller that builds the parts itself (`GET /me/home`) passes it.
   */
  demographicsConsent?: ConsentState;
  /** Schema 7: the card (`memberTierView`). Every caller on schema 7 passes it. */
  tier?: MemberTierView;
};

export function memberViewFrom(member: MemberRow, parts: MemberViewParts, options: MemberViewOptions): MemberView {
  const lastPurchaseAt = member.last_purchase_at ? member.last_purchase_at.toISOString() : null;
  const nudges: MemberNudge[] = [];
  if (parts.contacts.length === 0) nudges.push("add_contact");
  // an account without a cedula (0016) has nothing to show at the counter yet
  if (member.verification_level === 0 && member.cedula_hmac !== null) nudges.push("show_cedula_at_counter");
  // schema 5: the quiz asks for the consent in its first step, so it is offered with or without it
  if (options.flags.taste_questions && parts.tasteAnswers === 0) nudges.push("taste_questions");
  if (shouldAskProfileDetails(member, options)) nudges.push("profile_details");
  return {
    id: member.id,
    name: member.name ?? "",
    cedulaMasked: maskCedula(member.cedula_last4),
    hasCedula: member.cedula_hmac !== null,
    hasPassword: member.password_hash !== null,
    verificationLevel: member.verification_level,
    cerezas: member.cerezas,
    level: {
      earned: levelFor(parts.stamps),
      held: levelHeld(parts.stamps, lastPurchaseAt ?? undefined, options.now),
    },
    stampCount: parts.stamps.length,
    visits: member.visits,
    lastPurchaseAt,
    homeStoreId: member.home_store_id,
    locale: member.locale,
    createdAt: member.created_at.toISOString(),
    contacts: parts.contacts.map(toContactView),
    consents: parts.consents,
    canRedeem: memberCanRedeem(member, options.now),
    redemptionsFrozenUntil:
      member.redemptions_frozen_until && member.redemptions_frozen_until > options.now
        ? member.redemptions_frozen_until.toISOString()
        : null,
    lastLedgerId: parts.lastLedgerId,
    activeRedemptionId: parts.activeRedemptionId,
    welcomeAvailable: parts.welcomeAvailable,
    nudges,
    profileDetails: profileDetailsView(member, parts.demographicsConsent),
    debt: member.debt,
    ...(parts.tier ? { tier: parts.tier } : {}),
  };
}

/**
 * The reward list of Home, each with the one reason it cannot be taken right now (if any).
 * Schema 12: a once-per-member reward (the welcome) is left out once the member received it
 * (`welcomeAvailable` false, from `welcomeAvailable()` in `domain/redemptions.ts`).
 */
export function rewardViews(
  member: Pick<MemberRow, "cerezas" | "verification_level" | "redemptions_frozen_until" | "status">,
  options: { now: Date; flags: Flags; hasActiveRedemption: boolean; welcomeAvailable: boolean },
): RewardView[] {
  return REWARDS.filter((reward) => options.welcomeAvailable || !isOncePerMember(reward)).map((reward) => {
    const requiredLevel: VerificationLevel = requiredLevelForReward(reward);
    let blockedBy: RewardBlock | null = null;
    if (!options.flags.redeem) blockedBy = "feature_off";
    else if (member.verification_level < requiredLevel) blockedBy = "verification_required";
    else if (redemptionsFrozen(member, options.now)) blockedBy = "redemptions_frozen";
    else if (options.hasActiveRedemption) blockedBy = "hold_active";
    else if (member.cerezas < reward.points) blockedBy = "insufficient";
    return { id: reward.id, cost: reward.points, requiredLevel, available: blockedBy === null, blockedBy };
  });
}
