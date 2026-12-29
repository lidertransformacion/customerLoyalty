/**
 * The Brújula API contract: every Monday endpoint, its request and its answer.
 *
 * TYPES AND LITERALS ONLY. This file is compiled by the Expo root, by `web/` and by `api/`,
 * so it imports nothing but types and touches no Node or DOM API. The API implements it,
 * the web client calls it, and a change to either side starts here.
 *
 * Conventions
 * - Base path `/api/v1` (`API_PREFIX`). Health and `/api/where` are unversioned.
 * - JSON in camelCase. Money is an integer in COP. Times are ISO-8601 UTC strings
 *   (`2026-11-30T14:05:00.000Z`). Business dates are `YYYY-MM-DD` in the store's time zone.
 * - Ids are UUID strings, except ledger, consent and audit rows, whose ids are decimal strings.
 * - Errors are `ApiErrorBody` from `./errors`, whatever the status.
 * - Every answer under `/api` carries `Cache-Control: no-store`.
 * - The session is an HttpOnly cookie set by the server; the client never sees a token.
 *   One cookie for members, another for staff, so a phone can hold both.
 * - Every state-changing request (POST, PUT, PATCH, DELETE) must be same-origin and carry
 *   `X-LBT-CSRF: 1` and `Content-Type: application/json` when it has a body.
 * - Requests marked `idempotent` must carry an `Idempotency-Key` header (a UUID made when
 *   the form opens). Repeating the request with the same key returns the first answer.
 * - A cedula, a password or a code never travels in a URL: lookups by cedula are POSTs.
 *
 * `ROUTES` is the registry: the API registers its handlers from it, the authorisation tests
 * walk it, and `Endpoints` gives each route its params, query, body and response types.
 */

import type { AiSegment, FeedbackTopic, Level, RewardId, StampFamily, Tier, TierPerkIcon } from "../data/rules";

import type { FlagKey, Flags } from "./flags";

/* ------------------------------------------------------------------ */
/* Wire constants                                                      */
/* ------------------------------------------------------------------ */

/** Bumped when an answer changes shape in a way an old app cannot read. */
export const API_VERSION = 1;

export const API_PREFIX = "/api/v1";

/** Custom header every state-changing request carries. A cross-site form cannot set it. */
export const CSRF_HEADER = "x-lbt-csrf";
export const CSRF_HEADER_VALUE = "1";

/** The app's build number (an integer). Below `minClientVersion` the API answers `426 client_outdated`. */
export const CLIENT_VERSION_HEADER = "x-client-version";

/** A UUID, on the routes marked `idempotent` in `ROUTES`. */
export const IDEMPOTENCY_HEADER = "idempotency-key";

/** Prefix of the member's counter QR. The staff page recognises it and posts the whole string. */
export const COUNTER_TOKEN_PREFIX = "LBT1.";

/* ------------------------------------------------------------------ */
/* Scalars and small unions                                            */
/* ------------------------------------------------------------------ */

export type Uuid = string;
/** ISO-8601 instant in UTC. */
export type IsoDateTime = string;
/** `YYYY-MM-DD`, a store-local business date. */
export type IsoDate = string;
/** Integer pesos. */
export type Cop = number;

export type MarketId = "CO";
export type Locale = "es" | "en";

/**
 * 0 = registered, 1 = cedula seen at the counter, 2 = identity verified (schema 11): either with a
 * provider (document + liveness, optional, with the biometric consent) or in person at a store by a
 * lead or an admin with the physical cédula (`counter.identityInPerson`), never only the first.
 */
export const VERIFICATION_LEVELS = [0, 1, 2] as const;
export type VerificationLevel = (typeof VERIFICATION_LEVELS)[number];

/** Enforced on Monday: `cashier`, `store_lead`, `admin`. The other three are reserved and open no route yet. */
export const STAFF_ROLES = ["cashier", "store_lead", "admin", "marketing", "support", "analyst"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export const ENFORCED_STAFF_ROLES = ["cashier", "store_lead", "admin"] as const;
export type EnforcedStaffRole = (typeof ENFORCED_STAFF_ROLES)[number];

export type MemberStatus = "active" | "suspended" | "deleted";

/**
 * What a member can authorise. One row in `consents` per purpose, with the policy version and the time.
 * The first three are the single required box of the sign-up; the rest are optional and start unticked.
 */
export const CONSENT_PURPOSES = [
  "adult",
  "data_treatment",
  "terms",
  "personalisation",
  "marketing_whatsapp",
  "marketing_email",
  "marketing_sms",
] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

export const REQUIRED_CONSENT_PURPOSES = ["adult", "data_treatment", "terms"] as const;
export type RequiredConsentPurpose = (typeof REQUIRED_CONSENT_PURPOSES)[number];

export const OPTIONAL_CONSENT_PURPOSES = [
  "personalisation",
  "marketing_whatsapp",
  "marketing_email",
  "marketing_sms",
] as const;
export type OptionalConsentPurpose = (typeof OPTIONAL_CONSENT_PURPOSES)[number];

/** Consent purposes that are never part of the sign-up box. Same `consents` book. */
export const PROFILE_CONSENT_PURPOSES = ["demographics"] as const;
export type ProfileConsentPurpose = (typeof PROFILE_CONSENT_PURPOSES)[number];
/**
 * Schema 11: the separate, optional consent for biometric data (Ley 1581, art. 6), given when the
 * member starts an identity check with a provider (`identity.start`) and withdrawn with
 * `PUT /me/consents/biometrics` `{ granted: false }`. Never part of the sign-up box. Its rows carry
 * the version of the consent text (`ConsentRecord.textVersion`).
 */
export const IDENTITY_CONSENT_PURPOSES = ["biometrics"] as const;
export type IdentityConsentPurpose = (typeof IDENTITY_CONSENT_PURPOSES)[number];
/** Every purpose a row of the `consents` book can carry. */
export type AnyConsentPurpose = ConsentPurpose | ProfileConsentPurpose | IdentityConsentPurpose;

/** The optional answer to "¿Con qué género te identificas?". Never asked at sign-up. */
export const GENDERS = ["woman", "man", "non_binary", "other"] as const;
export type Gender = (typeof GENDERS)[number];

export type ConsentSource = "signup" | "settings" | "counter" | "admin";

export const CONTACT_KINDS = ["phone", "email"] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];

export type IdentifiedBy = "qr" | "cedula";

export type PurchaseStatus = "posted" | "reversed";

export const REVERSAL_REASONS = ["wrong_amount", "wrong_member", "duplicate", "refund", "other"] as const;
export type ReversalReason = (typeof REVERSAL_REASONS)[number];

export type RedemptionStatus = "held" | "consumed" | "released" | "expired";

export const LEDGER_KINDS = [
  "welcome",
  "purchase",
  "grain_bonus",
  "prepaid_bonus",
  "stamp_bonus",
  "redemption",
  "redemption_release",
  "invitation",
  "migration",
  "adjustment",
  "reversal",
  "expiry",
  /**
   * Schema 3: cerezas a credit brought that went straight to pay the member's debt (what a
   * reversal could not take back). Always right after the credit it pays from, `delta < 0`,
   * `debtDelta = delta`. The app shows it as "pago de saldo pendiente".
   */
  "debt_repayment",
  /**
   * Schema 7: the extra cerezas of the card held when a purchase was registered (Plata ×1,10, Oro
   * ×1,25, Negra ×1,50 by default), on the ticket's cerezas, floor. Source: the purchase;
   * `labelArgs.tier` names the card. A reversal of the purchase takes it back with the ticket.
   */
  "tier_bonus",
] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export type Page<T> = { items: T[]; nextCursor: string | null };

/** `?limit=` (default 50, at most 200) and the opaque `?cursor=` from the previous page. */
export type PageQuery = { limit?: number; cursor?: string };

/* ------------------------------------------------------------------ */
/* Shared views                                                        */
/* ------------------------------------------------------------------ */

export type StoreView = {
  /** Slug, e.g. `calle-93`. The four demo stores keep the ids of `STORES` in `src/data/rules.ts`. */
  id: string;
  name: string;
  city: string;
  /** Purchases can be registered here during the pilot. */
  pilot: boolean;
};

export type PolicyView = {
  version: string;
  dataPolicyUrl: string;
  termsUrl: string;
  effectiveFrom: IsoDateTime;
};

export type ContactView = {
  id: Uuid;
  kind: ContactKind;
  /** `•••• 4321` or `s•••@gmail.com`. The full value never comes back. */
  masked: string;
  /** The contact received a code and typed it back. Since 29-Dec every contact that joins an account is verified; older emails may not be, and an unverified email does not open the door. */
  verified: boolean;
  createdAt: IsoDateTime;
};

export type ConsentState = {
  granted: boolean;
  /** When it last changed; null if never answered. */
  at: IsoDateTime | null;
  policyVersion: string | null;
};

/** The optional details (gender, birth year), as their owner sees them. Behind the flag `profile_details`. */
export type ProfileDetailsView = {
  gender: Gender | null;
  birthYear: number | null;
  /** Answered or dismissed once: the app stops asking. */
  askedAt: IsoDateTime | null;
  /** The `demographics` consent in force. */
  consent: ConsentState;
};

export type SetProfileDetailsRequest =
  | { action: "save"; gender?: Gender | null; birthYear?: number | null; consent: true }
  | { action: "decline" }
  | { action: "erase" };

export type MemberNudge = "add_contact" | "show_cedula_at_counter" | "taste_questions" | "profile_details";

/** The member as their own app sees them. */
export type MemberView = {
  id: Uuid;
  name: string;
  /** `•••• 4321`, or `••••` for an account without a cedula (21-Dec). The full number is not stored. */
  cedulaMasked: string;
  /** 21-Dec: the account has a cedula on file (the old door, or added later for the higher levels). */
  hasCedula: boolean;
  /** 21-Dec: the account has a password; without one it signs in with a code to its phone. */
  hasPassword: boolean;
  verificationLevel: VerificationLevel;
  cerezas: number;
  /** `earned` by stamps; `held` today (one step down after 90 days without a purchase). */
  level: { earned: Level; held: Level };
  stampCount: number;
  visits: number;
  lastPurchaseAt: IsoDateTime | null;
  homeStoreId: string | null;
  locale: Locale;
  createdAt: IsoDateTime;
  contacts: ContactView[];
  consents: Record<ConsentPurpose, ConsentState>;
  /** Verification level is enough and redemptions are not frozen. Says nothing about the balance. */
  canRedeem: boolean;
  redemptionsFrozenUntil: IsoDateTime | null;
  /** Id of the newest ledger row. The app polls `GET /me` and asks for `/me/home?since=` when it moves. */
  lastLedgerId: string | null;
  /**
   * The reward waiting at the counter, if any. Handing it over writes no ledger row, so the
   * polling app learns it from this going back to null (then it asks for `/me/home`).
   */
  activeRedemptionId: Uuid | null;
  /**
   * Schema 12: true while the member has not received the welcome experience (reward `welcome`,
   * 0 cerezas, once per member): it is held with `POST /me/redemptions { rewardId: "welcome" }` and
   * handed over at the counter like any other reward. A hold of it waiting keeps this true; a
   * delivered one makes it false (a void makes it true again). While false, `rewards` leaves the
   * welcome out. Always sent by a server on schema 12.
   */
  welcomeAvailable?: boolean;
  nudges: MemberNudge[];
  /**
   * Gender and birth year, if the member gave them, and the `demographics` consent. Always sent by
   * a server on schema 0002; optional only so an older answer still type-checks. `consents` above
   * never carries `demographics`: it lives here.
   */
  profileDetails?: ProfileDetailsView;
  /**
   * Cerezas the member owes: what a reversed purchase could not take back because they were
   * already spent. Every later credit pays it first (`debt_repayment` rows); while it is above
   * zero `cerezas` is zero. Always sent by a server on schema 3.
   */
  debt?: number;
  /**
   * Schema 7: the card the member holds (Café, Plata, Oro, Negra), what the window holds toward the
   * next one, the grace when below it, and the six months of the chart. Replaces `level` in every
   * screen; `level` stays for older apps. Always sent by a server on schema 7.
   */
  tier?: MemberTierView;
};

/* ---------- Tarjetas (schema 7) ---------- */

/** Visits (distinct business dates), spend (COP) and distinct stores in the window. */
export type TierActivityView = { visits: number; spendCop: Cop; stores: number };

/** What a card asks for, all three at once. */
export type TierThresholdView = { minVisits: number; minSpendCop: Cop; minStores: number };

/** One month of the «Tu tarjeta» chart (`YYYY-MM`, Bogotá). */
export type TierMonthView = { month: string; visits: number; spendCop: Cop };

export type MemberTierView = {
  current: Tier;
  /** When the member got this card (for Café: the account's creation, or schema 7). */
  since: IsoDateTime;
  /**
   * Set while the window holds less than the card asks: the card is kept until this business date
   * (inclusive); afterwards it goes down one step. «Tu tarjeta Oro se mantiene hasta el …».
   */
  graceUntil: IsoDate | null;
  /** The highest card the window qualifies for today. */
  qualified: Tier;
  /** ×1,10 is 1100. Applied to the cerezas of each ticket while this card is held. */
  multiplierPermille: number;
  window: { days: number; from: IsoDate; to: IsoDate };
  activity: TierActivityView;
  /** The card above and what it asks; null at Negra. */
  next: (TierThresholdView & { tier: Tier; multiplierPermille: number }) | null;
  /** What the current card asks (to keep it); zeros at Café. */
  keep: TierThresholdView;
  /** The last `TIER_SERIES_MONTHS` months, oldest first, the current one included. */
  series: TierMonthView[];
  graceDays: number;
};

/**
 * A benefit of a card as the member sees it. A `secret` perk of a card the member does not hold
 * yet (nor a higher one) comes `locked`, with `title` and `body` null: the server never sends them.
 */
export type TierPerkView = {
  icon: TierPerkIcon;
  title: string | null;
  body: string | null;
  secret: boolean;
  locked: boolean;
};

export type TierLevelView = TierThresholdView & {
  tier: Tier;
  multiplierPermille: number;
  perks: TierPerkView[];
};

/** `GET /me/tier`: the member's card and the whole table of cards, with what each gives. */
export type MeTierResponse = {
  tier: MemberTierView;
  levels: TierLevelView[];
  windowDays: number;
  graceDays: number;
  configVersion: number;
};

/** A perk as the panel edits it (secret ones whole). */
export type TierPerkInput = { icon: TierPerkIcon; title: string; body: string; secret: boolean };

export type TierLevelInput = TierThresholdView & { tier: Tier; multiplierPermille: number; perks: TierPerkInput[] };

/** `PUT /admin/tiers`: the whole set, saved as a new version (the old ones stay). */
export type SetTierConfigRequest = {
  windowDays: number;
  graceDays: number;
  /** One per card, in the order Café, Plata, Oro, Negra. */
  levels: TierLevelInput[];
  /** Why it changed (audited). Up to `TIER_NOTE_MAX`. */
  note: string;
  /** Still a proposal the owner reviews (the panel says so). Defaults to false. */
  proposal?: boolean;
};

export type TierConfigView = {
  version: number;
  windowDays: number;
  graceDays: number;
  levels: TierLevelInput[];
  note: string | null;
  proposal: boolean;
  createdAt: IsoDateTime;
  /** Null for the version the migration seeded. */
  createdBy: StaffRef | null;
};

export type TierConfigVersionRow = Pick<TierConfigView, "version" | "note" | "proposal" | "createdAt" | "createdBy">;

/** `GET /admin/tiers`. */
export type AdminTierConfigResponse = { config: TierConfigView; versions: TierConfigVersionRow[] };

/** A member of the panel's lists of cards. */
export type TierMemberRow = {
  id: Uuid;
  name: string;
  cedulaMasked: string;
  tier: Tier;
  activity: TierActivityView;
  /** «Cerca de subir»: the card in sight and the share of its conditions held (0 to 1). */
  target: Tier | null;
  closeness: number | null;
  /** «En riesgo de bajar»: the date the card is kept until. */
  graceUntil: IsoDate | null;
  isTest: boolean;
};

/** `GET /admin/tiers/overview`: the distribution (live, non-test members) and the two lists. */
export type AdminTierOverviewResponse = {
  asOf: IsoDate;
  configVersion: number;
  members: number;
  byTier: Record<Tier, number>;
  near: TierMemberRow[];
  atRisk: TierMemberRow[];
};

/** What the ledger row was about, for the app to write the line with `copy.ledger.*`. Never free text. */
export type LedgerLabelArgs = {
  rewardId?: RewardId;
  stampKey?: string;
  stampFamily?: StampFamily;
  amountCop?: Cop;
  /** For `reversal` rows: the kind being undone. */
  reverses?: LedgerKind;
  /** Schema 7, `tier_bonus` rows: the card whose multiplier paid it («Bono Plata +7»). */
  tier?: Tier;
};

export type LedgerEntryView = {
  /** Decimal string, increasing. */
  id: string;
  at: IsoDateTime;
  kind: LedgerKind;
  /** Signed cerezas. */
  delta: number;
  balanceAfter: number;
  storeId: string | null;
  purchaseId: Uuid | null;
  redemptionId: Uuid | null;
  labelArgs: LedgerLabelArgs;
  /**
   * Schema 3. The store's display name (`StoreView.name`, e.g. "Calle 93"), the one name every
   * screen uses; null when the row has no store. Always sent by a server on schema 3.
   */
  storeName?: string | null;
  /**
   * Schema 3. What the row did to the member's debt: positive on a `reversal` that came up short
   * (the shortfall), negative on a `debt_repayment`, zero otherwise. A `reversal` row can have
   * `delta` 0 and `debtDelta` > 0 when nothing was left to take back.
   */
  debtDelta?: number;
  /** Schema 3. The debt after this row. */
  debtAfter?: number;
};

export type StampView = {
  id: Uuid;
  family: StampFamily;
  /** `place:calle-93`, `welcome:1`, `profile:PAZ`… */
  key: string;
  storeId: string | null;
  at: IsoDateTime;
  /** The same first time earns again after this instant. */
  freshUntil: IsoDateTime;
  /**
   * When the stamp was taken back (its purchase was reversed); null while it counts. Home, the
   * counter and the admin profile only list live stamps, so there it is always null; the export
   * (`GET /me/export`) lists every stamp and this is how a revoked one is told apart.
   */
  revokedAt?: IsoDateTime | null;
};

export type RedemptionView = {
  id: Uuid;
  rewardId: RewardId;
  cost: number;
  status: RedemptionStatus;
  createdAt: IsoDateTime;
  /** The counter hands it over until then. Shown as a clock time, never as a countdown. */
  expiresAt: IsoDateTime;
  consumedAt: IsoDateTime | null;
  consumedStoreId: string | null;
  /** `member`: held in the app and handed over. `counter`: started at the till after reading the member's QR. */
  initiatedBy?: RedemptionOrigin;
  /** Set when a lead or an admin voided it: the cerezas went back. A voided redemption still counts toward the day's cap. */
  voidedAt?: IsoDateTime | null;
};

/** Who started a redemption. */
export type RedemptionOrigin = "member" | "counter";

export type RewardBlock =
  | "insufficient"
  | "verification_required"
  | "redemptions_frozen"
  | "hold_active"
  | "feature_off";

export type RewardView = {
  id: RewardId;
  cost: number;
  requiredLevel: VerificationLevel;
  available: boolean;
  blockedBy: RewardBlock | null;
};

/* ------------------------------------------------------------------ */
/* Public                                                              */
/* ------------------------------------------------------------------ */

/** `GET /api/health/live`. Touches nothing: the load balancer's liveness probe. */
export type HealthLiveResponse = { status: "ok" };

/** `GET /api/health/ready`. One database round trip. 503 `unavailable` when it fails. */
export type HealthReadyResponse = {
  status: "ok";
  database: "ok";
  /** Highest migration applied. */
  schemaVersion: number;
  apiVersion: number;
  /** The release the deploy script named (`RELEASE_ID`). Null when run by hand. */
  release: string | null;
};

/** `GET /api/where`. Same shape as `web/functions/api/where.ts`; on AWS there is no IP lookup, so the city is null. */
export type WhereResponse = {
  city: string | null;
  region: string | null;
  country: string | null;
  lat: number | null;
  lng: number | null;
  timezone: string | null;
  source: string;
};

/** `GET /api/v1/config`. Anyone. What the app needs before there is a session. */
export type ConfigResponse = {
  apiVersion: number;
  /** The app compares its build number with this and reloads itself when it is older. */
  minClientVersion: number;
  ruleVersion: number;
  flags: Flags;
  /** Mirror of `flags.maintenance`, for the full-screen notice. */
  maintenance: boolean;
  /** The policy a sign-up must accept. Null only before one is published. */
  policy: PolicyView | null;
  /** Active stores, in display order. */
  stores: StoreView[];
  signup: { open: boolean; inviteRequired: boolean };
  /** Schema 18: an order can be paid with a card from the phone (`payments` flag on AND a provider configured). */
  cardPayments: boolean;
  /** 29-Dec: how the door by phone works on this server (the countries it sends codes to, the human check). */
  otp: OtpConfig;
  serverTime: IsoDateTime;
};

/**
 * 29-Dec (Twilio Verify). The only door for a member is a code sent to their mobile:
 * `auth.codeRequest` sends it, `auth.codeLogin` checks it and either signs in (the number has an
 * account) or hands back a short-lived proof the sign-up must carry (`SignupRequest.phoneProof`).
 */
export type OtpConfig = {
  /** Where codes are sent (`OTP_ALLOWED_COUNTRIES`), in the order the selector shows them. Each with its dialling code. */
  countries: OtpCountry[];
  /**
   * 29-Dec (Santiago): true when a code can also go to an email (`LOGIN_CODE_EMAIL=on`, and the Verify
   * service has its email channel). The door then offers «con el correo» for an account whose email
   * was verified, and an email joins an account only with the code sent to it. An account is still
   * created with the mobile: an email nobody has answers `unknown_email`, never a sign-up.
   */
  emailDoor: boolean;
  /** The country the selector starts on. Always one of `countries`. */
  defaultCountry: string;
  /** Seconds before the same number may ask again (`OTP_RESEND_SECONDS`). */
  resendSeconds: number;
  /** Minutes a code and a phone proof live. */
  codeMinutes: number;
  /** Cloudflare Turnstile's site key when the human check is on, else null. The app then sends `turnstileToken` with every request for a code. */
  turnstileSiteKey: string | null;
  /** False while the server has no sender: the app says so instead of asking for a number. */
  available: boolean;
};

export type OtpCountry = {
  /** ISO 3166-1 alpha-2 (`CO`). */
  code: string;
  /** The dialling code without the plus (`57`). */
  dial: string;
};

/* ------------------------------------------------------------------ */
/* Auth (member)                                                       */
/* ------------------------------------------------------------------ */

/**
 * One value per purpose. `adult`, `data_treatment` and `terms` are the single required box,
 * so all three must be true; the optional ones are whatever the member ticked.
 * Each accepted purpose becomes its own row in `consents`.
 */
export type SignupConsents = Record<ConsentPurpose, boolean>;

export type SignupRequest = {
  /** First name and surname together, as typed («Laura Gómez»). */
  name: string;
  /**
   * The door of the account (21-Dec, Felipe; the only one since 29-Dec): the member's mobile in
   * E.164 (`+573001234567`), exactly as `LoginCodeResponse.phone` gave it back. No cedula and no
   * password: the cedula comes later, at the counter, for the higher levels. One live account per number.
   */
  phone: string;
  /**
   * 29-Dec: the proof that this phone just received a code: `LoginWithCodeResponse.phoneProof` of
   * the `new_phone` outcome. Ten minutes, one use, bound to the number. Without it, or with somebody
   * else's, `403 phone_proof_invalid`; the app sends the person back to ask for a code.
   */
  phoneProof: string;
  /** Required while the `invite_required` flag is on. Case-insensitive. */
  inviteCode?: string;
  /** `config.policy.version`, as shown to the member. */
  policyVersion: string;
  consents: SignupConsents;
  homeStoreId?: string;
  locale?: Locale;
};

export type MemberSessionResponse = { member: MemberView };

/**
 * `POST /auth/code` (29-Dec): a sign-in code to a mobile, whether or not it has an account yet.
 * The server reads the number with the country (`libphonenumber`), refuses a country the house
 * does not send to, counts the request against the number, the network and the house's daily cap,
 * and asks Twilio Verify to send the code. Nothing in the answer says whether the number has an account.
 */
export type LoginCodeRequest = {
  /** As typed, national or international (`300 123 4567`, `+57 300 1234567`). Exactly one of `phone` and `email`. */
  phone?: string;
  /** 29-Dec: the email of an account instead of the mobile, while `OtpConfig.emailDoor` is on. Stored and compared in lower case. */
  email?: string;
  /** ISO 3166-1 alpha-2 of the selector (`CO`). Used when the number has no `+`; defaults to `OtpConfig.defaultCountry`. */
  country?: string;
  /** The language of the app, so the text of the code is in it. */
  locale?: Locale;
  /** Cloudflare Turnstile's token, required while `OtpConfig.turnstileSiteKey` is set. */
  turnstileToken?: string;
};

export type LoginCodeResponse = {
  /** Which door the code went through. */
  kind: ContactKind;
  /** The number as the server keeps it (E.164), when `kind` is `phone`. The app sends this one back with the code and with the sign-up. */
  phone?: string;
  /** The email as the server keeps it (lower case), when `kind` is `email`. The app sends this one back with the code. */
  email?: string;
  /** `•••• 4567` or `s•••@gmail.com`. */
  sentTo: string;
  /** How the code travelled. `log`: the development sender, which only writes it to the server's log. */
  channel: LoginCodeChannel;
  expiresAt: IsoDateTime;
  /** Seconds before the same number may ask again. */
  resendAfter: number;
};

export type LoginCodeChannel = "sms" | "whatsapp" | "email" | "log";

/** `POST /auth/code/login`: the phone (as `LoginCodeResponse.phone`) or the email (as `LoginCodeResponse.email`), and the six digits it received. */
export type LoginWithCodeRequest = { phone?: string; email?: string; code: string; country?: string };

/**
 * The right code either opens the account behind the number (`signed_in`: the session cookie is
 * set and the number is marked verified) or, when no account has that number, hands back the
 * proof the sign-up needs (`new_phone`). A wrong code is `400 login_code_invalid`; an expired or
 * used one `410 login_code_expired`. Neither opens anything.
 */
export type LoginWithCodeResponse =
  | { outcome: "signed_in"; member: MemberView }
  | { outcome: "new_phone"; phone: string; phoneProof: string; expiresAt: IsoDateTime }
  /** 29-Dec: the right code to an email that no account has verified. Nothing opens; the app sends the person to the mobile. */
  | { outcome: "unknown_email"; email: string };

/** `POST /me/contacts/phone/code` (29-Dec): a code to a NEW mobile the signed-in member wants on their account. */
export type PhoneCodeRequest = { phone: string; country?: string; locale?: Locale };

/** `POST /me/contacts/email/code` (29-Dec): a code to the email the signed-in member wants on their account, to prove it is theirs. */
export type EmailCodeRequest = { email: string; locale?: Locale };

/* ------------------------------------------------------------------ */
/* Member                                                              */
/* ------------------------------------------------------------------ */

export type UpdateMeRequest = { name?: string; homeStoreId?: string | null; locale?: Locale };

export type SetConsentRequest = { granted: boolean };

/** `POST /me/reauth/code` (29-Dec): a code to the mobile already on file. The body names only the language. */
export type ReauthCodeRequest = { locale?: Locale };

/** `POST /me/reauth` (29-Dec): the six digits sent to the mobile on file. Right: the session is fresh again (`PHONE_CHANGE_FRESH_MINUTES`). */
export type ReauthRequest = { code: string };

/**
 * `POST /me/contacts`. A phone (29-Dec) is the door of the account, so it is stored only with the
 * code it just received (`me.phoneCodeRequest` first): the number arrives verified or not at all.
 * An email, since it can open the account too, the same way (`me.emailCodeRequest` first). Both
 * need a fresh session (`403 reauth_required`).
 */
export type AddContactRequest =
  | {
      kind: "email";
      /** Lower case, as `LoginCodeResponse.email` gave it back. */
      value: string;
      /** The six digits sent to that email. */
      code: string;
    }
  | {
      kind: "phone";
      /** E.164, as `LoginCodeResponse.phone` gave it back. */
      value: string;
      /** The six digits sent to that number. */
      code: string;
    };

export type AddContactResponse = { contact: ContactView; member: MemberView };

export type CounterTokenResponse = {
  /** `LBT1.` + base32. Drawn as a QR; valid for two minutes. */
  token: string;
  expiresAt: IsoDateTime;
  /** Ask for a new one after this many seconds while the sheet is open, and on `visibilitychange`. */
  refreshAfterSeconds: number;
};

export type HomeSection =
  | "card"
  | "courtesy"
  | "rewards"
  | "picks"
  | "roasts"
  | "wallet"
  | "logbook"
  | "events"
  | "ledger";

export type HomeGreeting = { key: string; vars: Record<string, string> };

/**
 * Why a pick is there, as a key the app words (`copy.taste.reasons`): never free text, never the
 * answer itself. Schema 5: what `rankTastePicks` (`src/data/taste.ts`) writes.
 */
export const TASTE_PICK_REASONS = [
  "espresso",
  "with_milk",
  "filter",
  "cold",
  "no_coffee",
  "sweet",
  "savoury",
  "light",
  "profile_paz",
  "profile_libre",
  "profile_rock",
  "profile_punk",
  "new",
  "morning",
  "midday",
  "afternoon",
  "home_pour_over",
  "home_french_press",
  "home_moka_espresso",
  "home_capsules",
] as const;
export type TastePickReason = (typeof TASTE_PICK_REASONS)[number];

/**
 * Who ranked a pick. `rules`: the explainable engine of `src/data/taste.ts` (schema 5). `ai`
 * (schema 6): a stored, validated list a server-side model (Claude) wrote for this member from
 * their own activity, used while fresh and while `ai_recommendations` is on; the server falls
 * back to `rules` whenever it has none.
 */
export type HomePickSource = "rules" | "ai";

/**
 * `reason` is a `TastePickReason` from a server on schema 5; an app words an unknown one as
 * «Para ti» (an AI pick's `reason` is `"ai"`). `source` is sent by a server on schema 5.
 * `note` (schema 6, AI picks only): the reason in Spanish, at most `AI_REASON_MAX_LENGTH`
 * characters, written by the model and validated by the server (no prices, no promises).
 */
export type HomePick = { itemId: string; reason: string; source?: HomePickSource; note?: string };

/** What happened since the ledger row the app last saw: the phone pours and celebrates from this. */
export type HomeNews = {
  /** Cerezas added by purchases and stamps since then (never negative). */
  earned: number;
  stamps: StampView[];
  /** Set when the earned level climbed. */
  levelUp: Level | null;
  /** Schema 7: a purchase in the window lifted the member's card (the highest card reached). */
  tierUp?: Tier | null;
  /** A cashier spent cerezas at the till since `since` (one item per redemption). */
  redeemedAtCounter?: RedemptionNews[];
  /** A redemption was voided since `since`: the cerezas came back. Made and voided inside the window: in neither list. */
  voided?: RedemptionNews[];
};

/** What the member's phone is told about a redemption it did not start, or one that was undone. */
export type RedemptionNews = {
  redemptionId: Uuid;
  rewardId: RewardId;
  cost: number;
  storeId: string | null;
  at: IsoDateTime;
};

/** `GET /me/home[?since=<ledgerId>]`. Everything Home draws, in one round trip. */
export type HomeDocument = {
  member: MemberView;
  /** Newest first, at most 50. Older rows come from `GET /me/ledger`. */
  ledger: LedgerEntryView[];
  ledgerCursor: string | null;
  /** Live stamps (not revoked), newest first. */
  stamps: StampView[];
  /** Schema 12: the welcome experience (`welcome`) is listed only while `member.welcomeAvailable` is true. */
  rewards: RewardView[];
  /** The reward waiting at the counter, if any. */
  activeRedemption: RedemptionView | null;
  /** Order of the sections of Home. Monday: the house default. */
  sections: HomeSection[];
  /**
   * Empty on Monday: the app falls back to its own house picks. Schema 5: up to eight, ranked by
   * the member's taste answers and the hour, when `personalised`.
   */
  picks: HomePick[];
  roasts: string[];
  greeting: HomeGreeting | null;
  /** The one in-app message to show now, already capped and prioritised. Null when `campaigns` is off. */
  campaign: CampaignCard | null;
  tasteAnswers: TasteAnswerView[];
  /** Only when `since` was sent and something happened after it. */
  news: HomeNews | null;
  /**
   * Schema 5: true when `taste_questions` is on, the member granted `personalisation` and has answers; `picks` are theirs.
   * Schema 6: also true when `ai_recommendations` is on, the member granted `personalisation` and a fresh AI profile ranked them (`source: "ai"`).
   */
  personalised: boolean;
  serverTime: IsoDateTime;
};

export type HomeQuery = { since?: string };

export type CreateRedemptionRequest = { rewardId: RewardId };

export type CreateRedemptionResponse = { redemption: RedemptionView; member: MemberView };

/** `GET /me/export`: everything the house holds about the member (Law 1581 access right). */
export type MemberExport = {
  exportedAt: IsoDateTime;
  member: MemberView;
  consents: ConsentRecord[];
  ledger: LedgerEntryView[];
  stamps: StampView[];
  purchases: MemberPurchaseView[];
  redemptions: RedemptionView[];
  tasteAnswers: TasteAnswerView[];
  events: StoredMemberEvent[];
  /** The optional details, when the server is on schema 0002. */
  profileDetails?: { gender: Gender | null; birthYear: number | null };
};

export type ConsentRecord = {
  id: string;
  /** Widened in 0002: the book also holds `demographics`. */
  purpose: AnyConsentPurpose;
  granted: boolean;
  policyVersion: string;
  source: ConsentSource;
  at: IsoDateTime;
  /** Schema 11: the version of the purpose's own text, when it has one (`biometrics`). */
  textVersion?: string | null;
};

/** A purchase as its owner sees it. */
export type MemberPurchaseView = {
  id: Uuid;
  storeId: string;
  businessDate: IsoDate;
  amountCop: Cop;
  cerezasEarned: number;
  stampsEarned: number;
  status: PurchaseStatus;
  createdAt: IsoDateTime;
};

/* ---------- taste answers ---------- */

/**
 * The questions of «Déjanos conocerte» and the answers each accepts (schema 5). The first seven
 * are the quiz, in the order it asks them (`TASTE_QUIZ`); the last three are the first design's
 * 20-second questions, still accepted from an older app and still read by the picks, no longer asked.
 * The answers serve one purpose: the picks of Home and the «Para ti» marks of the menu.
 */
export const TASTE_QUESTIONS = {
  /** How you take your coffee. Several. */
  drink: ["espresso", "with_milk", "filter", "cold", "no_coffee"],
  /** The milk. One. */
  milk: ["whole", "lactose_free", "oat", "almond", "none"],
  /** What goes with it. Several; `just_coffee` alone. */
  food: ["pastry", "cake", "eggs", "toast", "bowl", "just_coffee"],
  /** The coffee profile of the house's bags. One. */
  profile: ["paz", "libre", "rock", "punk", "surprise"],
  /** When you come. Several. */
  moment: ["morning", "midday", "afternoon"],
  /** How you brew at home. Several; `none` alone. */
  home_brew: ["pour_over", "french_press", "moka_espresso", "capsules", "none"],
  /** What of the house interests you. Several. */
  interests: ["tastings", "releases", "classes", "events"],
  coffee_style: ["black", "with_milk", "plant_milk"],
  flavour: ["classic", "fruity", "surprise"],
  pairing: ["sweet", "savoury", "just_coffee"],
} as const;

export type TasteQuestion = keyof typeof TASTE_QUESTIONS;
export type TasteAnswerValue<Q extends TasteQuestion = TasteQuestion> = (typeof TASTE_QUESTIONS)[Q][number];

/** The questions the quiz asks, in its order. */
export const TASTE_QUIZ = ["drink", "milk", "food", "profile", "moment", "home_brew", "interests"] as const satisfies readonly TasteQuestion[];

/**
 * Questions that take several answers: one entry per answer in `SetTasteAnswersRequest.answers`
 * (each answer at most once). Every other question takes one entry at most.
 */
export const TASTE_MULTI_CHOICE = ["drink", "food", "moment", "home_brew", "interests"] as const satisfies readonly TasteQuestion[];

/** Answers that exclude the rest of their question: "Solo café" and "No preparo en casa". */
export const TASTE_ALONE: { readonly [Q in TasteQuestion]?: readonly TasteAnswerValue<Q>[] } = {
  food: ["just_coffee"],
  home_brew: ["none"],
};

export function isMultiChoice(question: TasteQuestion): boolean {
  return (TASTE_MULTI_CHOICE as readonly string[]).includes(question);
}

/** One answer; a multi-choice question sends one of these per answer chosen. */
export type TasteAnswerInput = { [Q in TasteQuestion]: { question: Q; answer: TasteAnswerValue<Q> } }[TasteQuestion];

export type TasteAnswerView = TasteAnswerInput & { answeredAt: IsoDateTime };

export type SetTasteAnswersRequest = { answers: TasteAnswerInput[] };

export type TasteAnswersResponse = { answers: TasteAnswerView[] };

/* ---------- identity verification: document + liveness through a provider (schema 11) ---------- */

/**
 * Verification level 2: the member proves who they are with their document and a liveness check
 * («prueba de vida»), done on the provider's own page (hosted flow, works in a mobile browser).
 * Biometric data are «datos sensibles» (Ley 1581 de 2012): the member gives an explicit, optional,
 * separate consent before starting, and the provider keeps the images, never Libertario. Our server
 * keeps only the decision, the provider's session id, the dates, a reason code and whether the
 * document's number matches the member's cédula (compared as a keyed hash, never stored in clear).
 * Level 2 unlocks the prepaid balance, large rewards, high benefits and the Leal migration.
 */
export const IDENTITY_STATUSES = ["not_started", "pending", "approved", "declined", "resubmission", "expired", "error"] as const;
export type IdentityStatus = (typeof IDENTITY_STATUSES)[number];

/**
 * Why a check did not pass, as a key the app words: the document unreadable or not accepted, the
 * liveness failed, the face does not match the document, the document's number is not the cédula
 * of the account, the document is not valid at the Registraduría, or the provider failed.
 */
export const IDENTITY_REASONS = ["document_unreadable", "document_not_accepted", "liveness_failed", "face_mismatch", "cedula_mismatch", "registry_invalid", "provider_error"] as const;
export type IdentityReason = (typeof IDENTITY_REASONS)[number];

export type IdentitySessionView = {
  id: Uuid;
  status: IdentityStatus;
  createdAt: IsoDateTime;
  decidedAt: IsoDateTime | null;
  reason: IdentityReason | null;
};

export type IdentityView = {
  verificationLevel: VerificationLevel;
  /** The `identity_verification` flag is on AND the server has a provider configured. */
  enabled: boolean;
  /** `sandbox` in development, the provider's name in production, null when none is configured. */
  provider: string | null;
  /** The latest attempt, if any. */
  latest: IdentitySessionView | null;
  /** Attempts left today (a few per day: each one costs money at the provider). */
  attemptsLeftToday: number;
  /** The version of the biometric consent text the member must accept to start. */
  consentVersion: string;
};

export type IdentityResponse = { identity: IdentityView };

export type StartIdentityRequest = {
  /** The member ticked the separate, optional consent for biometric data (Ley 1581). Must be true. */
  acceptBiometrics: true;
  /** The consent text version they saw (`IdentityView.consentVersion`). */
  consentVersion: string;
};

export type StartIdentityResponse = { session: IdentitySessionView; next: { kind: "redirect"; url: string } | { kind: "none" } };

export type IdentitySessionResponse = { session: IdentitySessionView; verificationLevel: VerificationLevel };

/** Development only (`sandbox` provider): the member decides what the provider answers. */
export type IdentitySandboxRequest = { outcome: "approved" | "declined" | "resubmission"; reason?: IdentityReason };

export type IdentityWebhookResponse = { received: true };

/**
 * `POST /counter/members/identity-in-person` (lead or admin, at their store): the alternative without
 * biometrics (Decreto 1377 de 2013, art. 6: no activity is conditioned on giving sensitive data). The
 * lead holds the member's physical cédula, checks that it is an original and that its photo is the
 * person in front of them, and types its number; the server compares its keyed hash with the
 * account's and sets verification level 2. A wrong number is `422 cedula_mismatch` and changes nothing.
 */
export type IdentityInPersonRequest = {
  memberRef: string;
  /** Typed from the physical document in hand. Must match the account. */
  cedula: string;
  /** Both must be true, or `422 checks_incomplete`. */
  checks: { originalDocument: boolean; photoMatches: boolean };
};

/* ---------- the card in Apple Wallet and Google Wallet (schema 10) ---------- */

/**
 * The member's card as a pass (no NFC, no payments): name, card (Café, Plata, Oro, Negra), cerezas,
 * stamps and a QR. A pass cannot rotate every two minutes like the app's counter QR (`LBT1.`), so
 * it carries the card code: static, signed, with a version the server can bump to revoke it. At the
 * counter the card code only IDENTIFIES the member and lets a purchase EARN; a redemption still needs
 * the app's rotating QR (or the cédula seen), so a screenshot of a pass can never spend anything.
 *
 * The card code: `BRJ1.<serial>.<version>.<mac>`, upper-case base32 and digits (QR alphanumeric
 * mode). `serial` is the card's own random id (16 characters, also the Apple serial number and the
 * Google object id): no cédula, no member id. `version` starts at 1; the server bumps it to revoke
 * a leaked code (a counter password reset does it too) and the pass is updated by push. `mac` is a
 * truncated HMAC-SHA256 of the rest under a server key. The counter is the only reader.
 */
export const CARD_CODE_PREFIX = "BRJ1.";

export type PassPlatform = "apple" | "google";

export type PassesView = {
  /** The server holds the Apple pass certificates (Pass Type ID, signing key, WWDR). */
  apple: { available: boolean };
  /** The server holds the Google Wallet issuer id and service account. */
  google: { available: boolean };
};

export type PassesResponse = { passes: PassesView };

/** `https://pay.google.com/gp/v/save/<signed JWT>`: opening it offers «Guardar en Google Wallet». */
export type GoogleSaveResponse = { url: string };

/** Apple's pass web service (`webServiceURL`), as Apple Wallet calls it; header `Authorization: ApplePass <token>`. */
export type ApplePassRegistrationRequest = { pushToken: string };
export type ApplePassSerialsResponse = { serialNumbers: string[]; lastUpdated: string };
export type ApplePassLogRequest = { logs: string[] };
export type ApplePassDeviceParams = { deviceId: string; passTypeId: string; serial: string };

/* ---------- push notifications to the native app (schema 15) ---------- */

export const PUSH_PLATFORMS = ["ios", "android"] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

/**
 * An Expo push token as the native shell gets it: `ExponentPushToken[…]` (or `ExpoPushToken[…]`),
 * at most `PUSH_TOKEN_MAX_LENGTH` characters. The server refuses anything else (`400 validation_failed`,
 * `fields.token: "invalid"`).
 */
export const PUSH_TOKEN_PATTERN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]+\]$/;
export const PUSH_TOKEN_MAX_LENGTH = 200;

/**
 * `PUT /me/push-devices`. Idempotent by token: registering the same token again refreshes it (and
 * brings it back if it was revoked). A token another member held moves to the caller. The device is
 * tied to the session that registered it: signing out of that session revokes it.
 */
export type RegisterPushDeviceRequest = {
  token: string;
  platform: PushPlatform;
  /** The native app's version, e.g. `1.2.0` or `1.2.0+42`. Letters, digits and `.+-_`, at most 40. */
  appVersion?: string;
};
export type RegisterPushDeviceResponse = { registered: true };

/** `POST /me/push-devices/unregister`. Revokes the token only if it is the caller's; `false` otherwise. */
export type UnregisterPushDeviceRequest = { token: string };
export type UnregisterPushDeviceResponse = { unregistered: boolean };

/**
 * What a push carries besides its title and body: where the app goes when it is tapped. Never a
 * cédula, a name, a note or a comment.
 */
export type PushData = { path: string };

/* ---------- the wallet: the prepaid balance in pesos and its top-ups ---------- */

/**
 * Schema 9. The member's balance in pesos (never cerezas), loaded from the phone through a payment
 * provider (PSE or a card on the provider's own page) and later spent at the counter. The provider
 * is behind one interface on the server (`api/src/payments`); until a real one is configured the
 * server runs none, or the `sandbox` one in development. The balance only moves through an
 * append-only book (`wallet_ledger`); a top-up credits it once, when the provider says APPROVED.
 */
export const TOPUP_METHODS = ["pse", "card"] as const;
export type TopupMethod = (typeof TOPUP_METHODS)[number];

/**
 * `created`: saved, not yet sent to the provider · `pending`: at the provider or the bank (PSE can
 * take minutes) · `approved`: paid, the balance has it · `declined`: refused by the bank or the
 * card · `expired`: abandoned, nothing paid · `error`: the provider failed; nothing paid.
 */
export const TOPUP_STATUSES = ["created", "pending", "approved", "declined", "expired", "error"] as const;
export type TopupStatus = (typeof TOPUP_STATUSES)[number];

export const PSE_PERSON_TYPES = ["natural", "juridica"] as const;
export type PsePersonType = (typeof PSE_PERSON_TYPES)[number];

/** Cédula de ciudadanía, de extranjería, NIT, pasaporte, tarjeta de identidad. */
export const PAYER_DOCUMENT_TYPES = ["CC", "CE", "NIT", "PP", "TI"] as const;
export type PayerDocumentType = (typeof PAYER_DOCUMENT_TYPES)[number];

/** Amounts in COP. The server enforces them; the app shows the presets as chips. */
export const WALLET_LIMITS = {
  /** The providers charge a fixed fee per transaction (Wompi: COP 700 + 2,65 %): small top-ups would mostly pay fees. */
  minTopupCop: 20_000,
  maxTopupCop: 500_000,
  /** All approved and pending top-ups of one Bogotá day. */
  maxDailyCop: 1_000_000,
  /** The most a balance may hold. */
  maxBalanceCop: 2_000_000,
  presetsCop: [20_000, 50_000, 100_000, 200_000],
} as const;

export type WalletMovementKind = "topup" | "spend" | "refund" | "adjustment";

export type WalletMovementView = {
  id: string;
  kind: WalletMovementKind;
  /** Signed pesos. */
  deltaCop: number;
  balanceAfterCop: number;
  at: IsoDateTime;
  storeId: string | null;
  /** The top-up's short reference (`R-8F2K9Q`), when it came from one. */
  reference: string | null;
};

export type TopupView = {
  id: Uuid;
  /** Short, shown to the member and to support: `R-8F2K9Q`. */
  reference: string;
  amountCop: number;
  method: TopupMethod;
  status: TopupStatus;
  createdAt: IsoDateTime;
  /** When it became approved, declined, expired or error. */
  settledAt: IsoDateTime | null;
  /** PSE: the bank's name as the provider lists it. */
  bankName: string | null;
};

export type WalletView = {
  balanceCop: number;
  /** The `payments` flag is on AND the server has a provider configured. */
  topupsEnabled: boolean;
  /** `sandbox` in development, the provider's name in production, null when none is configured. */
  provider: string | null;
  methods: TopupMethod[];
  limits: typeof WALLET_LIMITS;
  /** What is left of today's `maxDailyCop`. */
  remainingTodayCop: number;
  /** A top-up still `created` or `pending`, if any: the app shows it and polls it. */
  pendingTopup: TopupView | null;
  /** Newest first, at most 20. */
  movements: WalletMovementView[];
};

export type WalletResponse = { wallet: WalletView };

export type PseBankView = { code: string; name: string };

export type PseBanksResponse = { banks: PseBankView[] };

export type PsePayerInput = {
  bankCode: string;
  personType: PsePersonType;
  documentType: PayerDocumentType;
  /** Digits (letters for a passport), 5 to 15. Sent to the provider, never stored in clear. */
  documentNumber: string;
  /** Where the bank sends its receipt. Sent to the provider, never stored. */
  email: string;
};

/** `card` needs nothing more: the card is typed on the provider's own page, never in the app. */
export type CreateTopupRequest = {
  amountCop: number;
  method: TopupMethod;
  /** Required with `method: "pse"`. */
  pse?: PsePayerInput;
};

/** Where the app goes next: the provider's page (PSE bank, card checkout), or nowhere. */
export type TopupNext = { kind: "redirect"; url: string } | { kind: "none" };

export type CreateTopupResponse = { topup: TopupView; next: TopupNext };

/** The top-up as it stands; `pending` asks the provider again (at most every few seconds). */
export type TopupResponse = { topup: TopupView; balanceCop: number };

/** Development only (`sandbox` provider): the member decides what the bank answers. */
export type SandboxDecisionRequest = { outcome: "approved" | "declined" };

/** The provider's notice was read: always 200 once its signature checks, so it stops retrying. */
export type PaymentWebhookResponse = { received: true };

/* ---------- «¿Lo de siempre?» ---------- */

/**
 * One item of the member's usuals: how many units they ordered from the app (cancelled orders
 * left out) and how often they looked at it, tapped it or added it to an order. Ranked by the
 * server, orders weighing most; ids exactly as the app sent them (an item of the menu, maybe with
 * its size).
 */
export type UsualItemView = {
  itemId: string;
  /** Units ordered from the app, the last 365 days. */
  ordered: number;
  /** Views, taps on a pick and adds to an order, the last 90 days (stored only with `personalisation`). */
  looked: number;
  lastOrderedAt: IsoDateTime | null;
};

/** At most `USUALS_MAX`, best first; empty when there is nothing yet. */
export type UsualsResponse = { items: UsualItemView[] };

export const USUALS_MAX = 12;

/* ---------- events ---------- */

export const MEMBER_EVENT_TYPES = [
  "app_open",
  "screen_view",
  "section_open",
  "item_view",
  "search",
  "pick_tap",
  "add_to_order",
  "reward_view",
  "counter_open",
] as const;
export type MemberEventType = (typeof MEMBER_EVENT_TYPES)[number];

export const CAMPAIGN_EVENT_TYPES = ["campaign_shown", "campaign_tapped", "campaign_dismissed"] as const;
export type CampaignEventType = (typeof CAMPAIGN_EVENT_TYPES)[number];

/** A usage event. Stored only for members who granted `personalisation`; dropped silently otherwise. */
export type MemberEventInput = {
  /** UUID made on the phone; a repeated id is ignored. */
  id: Uuid;
  type: MemberEventType;
  /** When it happened on the phone. The server clamps it to the last 24 hours. */
  at: IsoDateTime;
  /** Route or sheet, e.g. `/home`. */
  surface?: string;
  itemId?: string;
  section?: string;
  storeId?: string;
  /** Small flat extras. No personal data, no free text typed by the member. */
  props?: Record<string, string | number | boolean>;
};

/** Seen, tapped or dismissed an in-app message. Always stored: the impression cap needs it. */
export type CampaignEventInput = {
  id: Uuid;
  type: CampaignEventType;
  at: IsoDateTime;
  campaignId: Uuid;
};

export type ClientEvent = MemberEventInput | CampaignEventInput;

/** At most 50 per request. */
export type EventsRequest = { events: ClientEvent[] };

export type EventsResponse = { accepted: number };

export type StoredMemberEvent = {
  id: Uuid;
  type: MemberEventType;
  at: IsoDateTime;
  surface: string | null;
  itemId: string | null;
  section: string | null;
  storeId: string | null;
};

/* ------------------------------------------------------------------ */
/* Campaigns (in-app messages, v1)                                     */
/* ------------------------------------------------------------------ */

/** `home_card` takes the courtesy slot of Home; `sheet` opens once on arrival. */
export const CAMPAIGN_SURFACES = ["home_card", "sheet"] as const;
export type CampaignSurface = (typeof CAMPAIGN_SURFACES)[number];

export const CAMPAIGN_STATUSES = ["draft", "active", "paused", "ended"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export type CampaignContent = {
  kicker?: string;
  title: string;
  body: string;
  ctaLabel?: string;
};

/** Every condition present must hold. An empty audience is every member. */
export type CampaignAudience = {
  /** Before schema 7. Still honoured when stored: Rumbo = Café, Travesía = Plata, Origen = Oro and Negra (`LEVEL_TIERS`). */
  levels?: Level[];
  /** Schema 7: members holding one of these cards. With `levels` too, both must hold. */
  tiers?: Tier[];
  /** Members whose home store is one of these. */
  storeIds?: string[];
  minVerificationLevel?: VerificationLevel;
  /** Joined in the last N days. */
  joinedWithinDays?: number;
};

export type CampaignInput = {
  /** Internal name, never shown to members. */
  name: string;
  surface: CampaignSurface;
  /** Spanish is mandatory; English falls back to Spanish. */
  content: { es: CampaignContent; en?: CampaignContent };
  /** An in-app route the button opens (`/menu`). Never an outside link. */
  ctaRoute?: string | null;
  /** A photo of the existing library, by key. */
  imageKey?: string | null;
  audience: CampaignAudience;
  startsAt?: IsoDateTime | null;
  endsAt?: IsoDateTime | null;
  /** How many times one member can see it (1 to 20). */
  maxImpressionsPerMember: number;
  /** Higher wins when two campaigns fit. */
  priority?: number;
  /** The control group never sees campaigns unless this is false. */
  excludesControl?: boolean;
};

export type CampaignStats = {
  /** Distinct members who saw it. */
  membersShown: number;
  shown: number;
  tapped: number;
  dismissed: number;
};

export type CampaignView = Required<CampaignInput> & {
  id: Uuid;
  status: CampaignStatus;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  createdBy: StaffRef | null;
  stats: CampaignStats;
};

/** The message as the member's app draws it, already in their language. */
export type CampaignCard = {
  id: Uuid;
  surface: CampaignSurface;
  content: CampaignContent;
  ctaRoute: string | null;
  imageKey: string | null;
};

export type CampaignResponse = { campaign: CampaignView };

export type SetCampaignStatusRequest = { status: Exclude<CampaignStatus, "draft"> };

/* ------------------------------------------------------------------ */
/* Staff session                                                       */
/* ------------------------------------------------------------------ */

export type StaffRef = { id: Uuid; name: string };

export type StaffView = {
  id: Uuid;
  username: string;
  name: string;
  role: StaffRole;
  /** The store this session works at. Null until one is chosen. */
  storeId: string | null;
  /** The stores this person may choose. An admin gets every active store. */
  stores: StoreView[];
  /** True right after a setup code or a bootstrap: only the password change is allowed. */
  mustChangePassword: boolean;
};

export type StaffSessionResponse = { staff: StaffView };

export type StaffLoginRequest = {
  username: string;
  password: string;
  /** Optional: chosen automatically when the person has exactly one store. */
  storeId?: string;
};

/**
 * `POST /staff/auth/password`, two shapes:
 * - signed in: change the password (other sessions are closed);
 * - not signed in: first password, with the one-time setup code an admin handed over. Signs in.
 */
export type StaffPasswordRequest =
  | { currentPassword: string; newPassword: string }
  | { username: string; setupCode: string; newPassword: string };

export type SetStaffStoreRequest = { storeId: string };

/* ------------------------------------------------------------------ */
/* Counter (/barra)                                                    */
/* ------------------------------------------------------------------ */

/** The member as the counter sees them: enough to greet and to act, nothing to copy down. */
export type CounterMemberView = {
  firstName: string;
  lastInitial: string;
  cedulaLast4: string;
  status: MemberStatus;
  level: Level;
  cerezas: number;
  verificationLevel: VerificationLevel;
  /** No purchase yet. */
  isNew: boolean;
  /** No live place stamp for this store: this purchase leaves one. */
  firstTimeAtStore: boolean;
  /** Purchases registered for this member today, against the daily limit of 3. */
  purchasesToday: number;
  canRedeem: boolean;
  redemptionsFrozenUntil: IsoDateTime | null;
  /** The reward the member is holding, to hand over with `POST /counter/redemptions/consume`. */
  activeRedemption: RedemptionView | null;
  /**
   * The rewards, each with why it cannot be taken now (if so). Sent by a server on schema 0002.
   * Schema 12: the welcome experience (`welcome`, 0 cerezas) is listed only while
   * `welcomeAvailable` is true.
   */
  rewards?: RewardView[];
  /** Schema 12: the member has not received the welcome experience yet (see `MemberView.welcomeAvailable`). */
  welcomeAvailable?: boolean;
  /** Delivered redemptions today, voided ones included, against `MEMBER_DAILY_REDEMPTIONS`. */
  redeemedToday?: number;
  /** Schema 3. Cerezas the member owes (see `MemberView.debt`); the next purchase pays it first. */
  debt?: number;
  /** Schema 7. The card the member holds: what the barra shows instead of the old level. */
  tier?: Tier;
};

/**
 * `identify` (default): who is this. `redeem`: the cashier is about to hand over a reward; only this mints a presenceRef.
 * The audit line `counter.member_resolved` spells `details.purpose` with these same words.
 */
export type ResolvePurpose = "identify" | "redeem";

/** How the code reached the page. Declared by the page: a signal for the reports, not a control. */
export type ScanInput = "camera" | "keyboard";

/**
 * Either the scanned QR or the cedula typed by the cashier.
 * `expect`: the candidateRef of a search hit, or the memberRef of a member already on screen. The
 * QR must belong to that member, else `422 presence_mismatch`. A typed cedula never mints a presence.
 *
 * Schema 10: `token` may also be the QR of the Wallet card (`CARD_CODE_PREFIX`, `BRJ1.`). It
 * identifies the member like the app's QR (`identifiedBy: "qr"`) so a purchase can earn, and nothing
 * more: with `purpose: "redeem"` it is `403 card_code_not_for_redeem`, never a presenceRef. A card
 * code that was revoked (its version bumped) or altered is `400 token_invalid`; while the
 * `wallet_passes` flag is off it is `403 feature_off`.
 */
export type ResolveMemberRequest =
  | { token: string; purpose?: ResolvePurpose; expect?: string; input?: ScanInput }
  | { cedula: string };

export type ResolveMemberResponse = {
  /**
   * Signed and opaque: this member, this staff member, this store, how they were identified,
   * valid for ten minutes. Every counter action on the member sends it back. There is no member id.
   */
  memberRef: string;
  expiresAt: IsoDateTime;
  identifiedBy: IdentifiedBy;
  member: CounterMemberView;
  /** Only for `purpose: "redeem"`: signed, opaque, this cashier and store, three minutes. Pays for one reward. */
  presenceRef?: string;
  presenceExpiresAt?: IsoDateTime;
};

/** Name (two words) or the exact email. Typing finds; only the QR spends. */
export type CounterSearchRequest = { email: string } | { name: string };

export type CounterSearchHit = {
  /** Signed, opaque, 5 minutes, this cashier and store. Accepted only as `expect` of a QR resolve. */
  candidateRef: string;
  firstName: string;
  lastInitial: string;
  cedulaLast4: string;
};

export type CounterSearchResponse = {
  /** At most 5. Empty for "nobody" and for "too many". */
  items: CounterSearchHit[];
  /** More than 5 matched: nothing is listed and no count is given. */
  tooMany: boolean;
};

export type CounterRedeemRequest = { presenceRef: string; rewardId: RewardId };

export type CounterRedeemResponse = {
  redemption: RedemptionView;
  member: CounterMemberView;
  /** The caller may void it now (a lead or admin, not on their own hand-over). */
  voidable: boolean;
  voidableUntil: IsoDateTime | null;
  /** Schema 3: why `voidable` is false (null when it is true). Always sent by a server on schema 3. */
  voidBlockedReason?: VoidBlockedReason | null;
};

/**
 * Why the caller may not void a delivered redemption at the counter (schema 3), most lasting first:
 *   `already_voided`    it was voided
 *   `role`              the caller is a cashier: a lead or the admin voids
 *   `window_closed`     not the business day of the hand-over, or another store: the admin, from the panel
 *   `own_handover`      the caller handed it over: another lead or the admin voids it
 *   `own_account`       the account with the caller's own cedula
 *   `lead_daily_limit`  the lead used their `LEAD_VOIDS_PER_DAY` today: the admin can still void it
 */
export type VoidBlockedReason = "already_voided" | "role" | "window_closed" | "own_handover" | "own_account" | "lead_daily_limit";

export const REDEMPTION_VOID_REASONS = ["wrong_reward", "wrong_member", "not_delivered", "other"] as const;
export type RedemptionVoidReason = (typeof REDEMPTION_VOID_REASONS)[number];

export type VoidRedemptionRequest = {
  reason: RedemptionVoidReason;
  /** Mandatory with `other`. */
  note?: string;
};

export type CounterVoidResponse = { redemption: RedemptionView; member: CounterMemberView };

/** A redemption delivered at this store today, as the counter's "Hoy" lists it. */
export type CounterRedemptionEntry = {
  id: Uuid;
  rewardId: RewardId;
  cost: number;
  at: IsoDateTime;
  initiatedBy: RedemptionOrigin;
  staff: StaffRef;
  memberFirstName: string;
  memberLastInitial: string;
  memberCedulaLast4: string;
  voidedAt: IsoDateTime | null;
  /** The caller may void it now. */
  voidable: boolean;
  voidableUntil: IsoDateTime | null;
  /** Schema 3: why `voidable` is false (null when it is true). Always sent by a server on schema 3. */
  voidBlockedReason?: VoidBlockedReason | null;
};

export type IdSeenRequest = {
  memberRef: string;
  /** Typed from the physical document in hand. Must match the account. */
  cedula: string;
};

export type CounterMemberResponse = { member: CounterMemberView };

export type RegisterPurchaseRequest = {
  memberRef: string;
  /**
   * The WHOLE Odoo order reference, as typed or scanned: `[Orden] NNNNN-NNN-NNNN`, segments of up
   * to 5, 3 and 4 digits separated by hyphens or spaces. The server keeps it zero padded to 5-3-4
   * (`Orden 367-33-118` → `003670330118`, schema 3) and answers `422 receipt_format_invalid` to
   * anything else (`parseReceiptRef` / `normaliseReceiptRef` in `src/data/rules.ts`), and to a
   * reference whose digits are the member's cedula (`fields.receiptRef: "cedula"`).
   * If the counter page lets the cashier type only the last digits, the page joins them to the
   * shift's prefix itself and sends the whole reference: a partial one is never stored.
   */
  receiptRef: string;
  /** Printed total, tax included, tip excluded. COP 1.000 to 300.000. */
  amountCop: Cop;
  /**
   * Part of the total that is whole-bean bags. Not offered at the counter on Monday: while the
   * flag `grain_at_counter` is off, anything but 0 is `422 grain_exceeds_total`
   * (`fields.grainAmountCop: "unavailable"`).
   */
  grainAmountCop?: Cop;
};

export type EarnedBreakdown = {
  /** One cereza per COP 1.000 of the ticket. */
  base: number;
  grainBonus: number;
  prepaidBonus: number;
  /** 20 per new stamp. */
  stampBonus: number;
  total: number;
  /** Schema 3: of `total`, the cerezas that went to pay the member's debt instead of the balance. */
  debtPaid?: number;
  /** Schema 7: the card's bonus on the ticket (`tier_bonus` row), included in `total`. */
  tierBonus?: number;
};

export type PurchaseReversalView = {
  at: IsoDateTime;
  by: StaffRef;
  reason: ReversalReason;
  note: string | null;
  cerezasReversed: number;
  /**
   * Cerezas already spent that could not be taken back. Since schema 3 they become the member's
   * debt (paid by later credits) and the receipt never earns again. Only a lead or the admin can
   * reverse into a shortfall: a cashier gets `403 forbidden` with `details.reason: "reversal_shortfall"`.
   */
  shortfall: number;
};

/** A purchase as the staff sees it. */
export type PurchaseView = {
  id: Uuid;
  storeId: string;
  businessDate: IsoDate;
  receiptRef: string;
  amountCop: Cop;
  grainAmountCop: Cop;
  /** From the ticket (base + grain + prepaid). */
  cerezasEarned: number;
  stampBonus: number;
  stampsEarned: number;
  status: PurchaseStatus;
  identifiedBy: IdentifiedBy;
  createdAt: IsoDateTime;
  staff: StaffRef;
  memberFirstName: string;
  memberLastInitial: string;
  memberCedulaLast4: string;
  /** The caller may reverse it now. */
  reversible: boolean;
  /**
   * When the caller's time to reverse it runs out: fifteen minutes for the cashier who entered
   * it, the end of the business day for a lead. Null when they may not reverse it, and also for
   * an admin, who has no limit (`reversible` tells the two apart).
   */
  reversibleUntil: IsoDateTime | null;
  reversal: PurchaseReversalView | null;
};

export type RegisterPurchaseResponse = {
  purchase: PurchaseView;
  earned: EarnedBreakdown;
  stamps: StampView[];
  level: { before: Level; after: Level };
  member: CounterMemberView;
  /** Schema 7: the card before and after this purchase (the bonus is paid at `before`). */
  tier?: { before: Tier; after: Tier };
};

export type ReversePurchaseRequest = {
  reason: ReversalReason;
  /** Mandatory when the reason is `other`. */
  note?: string;
};

export type PurchaseResponse = { purchase: PurchaseView };

export type ConsumeRedemptionRequest = { memberRef: string; redemptionId: Uuid };

export type ConsumeRedemptionResponse = { redemption: RedemptionView; member: CounterMemberView };

/** `mine` (default): what this staff member registered. `store`: the whole store (lead and admin). */
export type CounterTodayQuery = { scope?: "mine" | "store" };

export type CounterTodayResponse = {
  storeId: string;
  businessDate: IsoDate;
  entries: PurchaseView[];
  /** Redemptions delivered today (this cashier's, or the store's with `scope=store`). Sent by a server on schema 0002. */
  redemptions?: CounterRedemptionEntry[];
  totals: {
    purchases: number;
    reversed: number;
    amountCop: Cop;
    cerezas: number;
    byQr: number;
    byCedula: number;
    /** Delivered and not voided. */
    redemptions?: number;
    cerezasRedeemed?: number;
  };
};

/* ------------------------------------------------------------------ */
/* Admin                                                               */
/* ------------------------------------------------------------------ */

/** By name (three characters or more) or by the exact cedula. Never both, never a partial number. */
export type AdminMemberSearchRequest = { name: string } | { cedula: string };

export type AdminMemberRow = {
  id: Uuid;
  name: string;
  cedulaMasked: string;
  status: MemberStatus;
  verificationLevel: VerificationLevel;
  level: Level;
  cerezas: number;
  visits: number;
  homeStoreId: string | null;
  lastPurchaseAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  isTest: boolean;
  controlGroup: boolean;
  /** Schema 3: cerezas the member owes (see `MemberView.debt`). Always sent by a server on schema 3. */
  debt?: number;
  /** Schema 7: the card the member holds. */
  tier?: Tier;
};

export type AdminMemberSearchResponse = { items: AdminMemberRow[] };

export type AdminLedgerEntryView = LedgerEntryView & {
  /** Who wrote the row, when it was a person. */
  actor: StaffRef | null;
  /** The reason typed for an adjustment. */
  note: string | null;
};

export type AdminMemberProfile = {
  member: AdminMemberRow & {
    contacts: ContactView[];
    idSeenAt: IsoDateTime | null;
    idSeenBy: StaffRef | null;
    redemptionsFrozenUntil: IsoDateTime | null;
    activeSessions: number;
  };
  /** Newest first, at most 200. */
  ledger: AdminLedgerEntryView[];
  stamps: StampView[];
  /** The whole history, newest first. */
  consents: ConsentRecord[];
  purchases: PurchaseView[];
  redemptions: RedemptionView[];
  /** Schema 6: the member's AI profile, when one is stored (only with `personalisation`). */
  aiProfile?: AdminAiProfileView | null;
};

export type AdjustCerezasRequest = {
  /** Signed, never zero. A negative adjustment cannot take the balance below zero. */
  delta: number;
  /** Mandatory, five characters or more. Stored on the ledger row and in the audit log. */
  reason: string;
};

export type AdjustCerezasResponse = { entry: AdminLedgerEntryView; member: AdminMemberRow };

/**
 * `suspended` closes the member's sessions and can be undone with `active`.
 * `deleted` is final: it erases the name and the contacts, closes every session and frees the
 * cedula for a new sign-up. It is how a deletion request is honoured and how an account that
 * somebody opened with another person's cedula is given back (the owner then signs up afresh).
 * The books keep their rows, by member id only.
 */
export type SetMemberStatusRequest = { status: "active" | "suspended" | "deleted"; reason: string };

/** Marks a test account (left out of every summary) or puts the member in the control group (no campaigns). */
export type UpdateMemberFlagsRequest = { isTest?: boolean; controlGroup?: boolean };

export type AdminMemberResponse = { member: AdminMemberRow };

export type AdminPurchasesQuery = PageQuery & {
  storeId?: string;
  /** Business dates, inclusive. */
  from?: IsoDate;
  to?: IsoDate;
  status?: PurchaseStatus;
  staffId?: Uuid;
  memberId?: Uuid;
  identifiedBy?: IdentifiedBy;
};

export type AdminRedemptionRow = RedemptionView & {
  memberId: Uuid;
  memberName: string;
  consumedBy: StaffRef | null;
  /** Menu price (tax included) and cost of what was handed over, copied when the cerezas left the balance. */
  valueCop?: Cop | null;
  costCop?: Cop | null;
  voidedBy?: StaffRef | null;
  voidReason?: RedemptionVoidReason | null;
  /** How the member's code reached the till, for a redemption started there. */
  presenceInput?: ScanInput | null;
};

export type AdminRedemptionsQuery = PageQuery & {
  status?: RedemptionStatus;
  storeId?: string;
  from?: IsoDate;
  to?: IsoDate;
  memberId?: Uuid;
  /** True: only voided ones. False: only the ones that stand. */
  voided?: boolean;
  initiatedBy?: RedemptionOrigin;
};

export type AdminStaffRow = {
  id: Uuid;
  username: string;
  name: string;
  role: StaffRole;
  storeIds: string[];
  active: boolean;
  mustChangePassword: boolean;
  /** Has a password or a live setup code. */
  hasPassword: boolean;
  lastLoginAt: IsoDateTime | null;
  createdAt: IsoDateTime;
  /** Their own cedula is on file, so the own-account blocks can work. */
  hasCedula?: boolean;
};

export type CreateStaffRequest = {
  /** 3 to 32 of `a-z 0-9 . _ -`, lower case. */
  username: string;
  name: string;
  role: EnforcedStaffRole;
  /** Where they work. Empty for an admin. */
  storeIds: string[];
  /**
   * Their own cedula, so they cannot credit themselves. Stored as a keyed hash only. Required for
   * a cashier or a store lead since schema 3 (`400 validation_failed { cedula: "required" }`).
   */
  cedula?: string;
};

export type StaffSetupCodeResponse = {
  staff: AdminStaffRow;
  /** Shown once. The person sets their password with it at `/barra`. */
  setupCode: string;
  setupCodeExpiresAt: IsoDateTime;
};

export type UpdateStaffRequest = {
  name?: string;
  role?: EnforcedStaffRole;
  storeIds?: string[];
  /** False closes every session of that person. */
  active?: boolean;
  /**
   * Schema 3: an active cashier or lead must keep one (`400 validation_failed { cedula: "required" }`
   * for an edit that would leave them without); nobody clears or changes their own once it is on
   * file (`403 forbidden`, `details.reason: "own_cedula"`).
   */
  cedula?: string | null;
};

export type AdminStaffResponse = { staff: AdminStaffRow };

export type InviteCodeView = {
  id: Uuid;
  code: string;
  label: string;
  maxUses: number;
  uses: number;
  expiresAt: IsoDateTime | null;
  active: boolean;
  storeId: string | null;
  createdAt: IsoDateTime;
};

export type CreateInviteCodeRequest = {
  /** Upper case letters, digits and dashes, 4 to 32. Generated when omitted. */
  code?: string;
  label: string;
  maxUses: number;
  expiresAt?: IsoDateTime | null;
  /** The store this cohort belongs to; becomes the member's home store. */
  storeId?: string | null;
};

export type UpdateInviteCodeRequest = {
  label?: string;
  maxUses?: number;
  expiresAt?: IsoDateTime | null;
  active?: boolean;
};

export type InviteCodeResponse = { inviteCode: InviteCodeView };

export type FlagRow = {
  key: FlagKey;
  enabled: boolean;
  updatedAt: IsoDateTime;
  updatedBy: StaffRef | null;
};

export type SetFlagRequest = { enabled: boolean };

export type FlagResponse = { flag: FlagRow };

export type AdminStoreRow = StoreView & {
  active: boolean;
  /** Lower comes first in every list. The four houses use 10, 20, 30, 40. */
  sortOrder: number;
  timezone: string;
  odooPosConfigId: number | null;
  createdAt: IsoDateTime;
};

export type CreateStoreRequest = {
  /** Slug: lower case letters, digits and dashes. */
  id: string;
  name: string;
  city: string;
  pilot?: boolean;
  /** Defaults to after the last store. */
  sortOrder?: number;
  timezone?: string;
  odooPosConfigId?: number | null;
};

export type UpdateStoreRequest = {
  name?: string;
  city?: string;
  pilot?: boolean;
  active?: boolean;
  sortOrder?: number;
  odooPosConfigId?: number | null;
};

export type AdminStoreResponse = { store: AdminStoreRow };

export type PublishPolicyRequest = {
  version: string;
  dataPolicyUrl: string;
  termsUrl: string;
  /** Defaults to now. */
  effectiveFrom?: IsoDateTime;
};

export type PolicyResponse = { policy: PolicyView };

export const AUDIT_ACTIONS = [
  "member.signup",
  /** Schema 3: a sign-up refused because the cedula already has an account. No cedula in the row. */
  "member.signup_refused",
  "member.login",
  "member.login_failed",
  /** 21-Dec: a sign-in code was issued for the member's phone (never the number, never the code). */
  "member.login_code_sent",
  /** 29-Dec: a phone proved it receives the house's codes (a sign-in, a sign-up, a change of number). Never the number. */
  "member.phone_verified",
  "member.email_verified",
  "member.logout",
  "member.password_changed",
  /** Until 29-Dec: the counter's reset codes. History only; nothing writes these any more. */
  "member.password_reset_issued",
  "member.password_reset_consumed",
  /** 29-Dec: a code to the mobile on file re-confirmed a session (`POST /me/reauth`). Never the number. */
  "member.reauthenticated",
  "member.sessions_revoked",
  "member.id_seen",
  "member.profile_updated",
  "member.taste_answers_set",
  "member.contact_added",
  "member.contact_removed",
  "member.consent_changed",
  "member.exported",
  "member.adjusted",
  "member.status_changed",
  "member.flags_changed",
  "member.deleted",
  "counter.member_resolved",
  "purchase.registered",
  "purchase.reversed",
  "redemption.held",
  "redemption.released",
  "redemption.expired",
  "redemption.consumed",
  "staff.login",
  "staff.login_failed",
  "staff.logout",
  "staff.password_changed",
  "staff.store_selected",
  "staff.created",
  "staff.updated",
  "staff.setup_code_issued",
  "staff.bootstrapped",
  "invite_code.created",
  "invite_code.updated",
  "flag.updated",
  "store.created",
  "store.updated",
  "policy.published",
  "campaign.created",
  "campaign.updated",
  "campaign.status_changed",
  "admin.member_searched",
  "admin.member_viewed",
  "admin.purchases_listed",
  "admin.redemptions_listed",
  "admin.audit_viewed",
  "admin.summary_viewed",
  "counter.member_searched",
  "redemption.counter_redeemed",
  "redemption.voided",
  "admin.operations_viewed",
  "admin.members_listed",
  "admin.members_exported",
  "reward.value_set",
  /* schema 4: orders from the menu and the comandas board */
  "order.created",
  "order.accepted",
  "order.delivered",
  "order.returned",
  "order.cancelled",
  "order.expired",
  "order.printed",
  "store.printer_set",
  /* schema 6: feedback and the AI layer */
  "feedback.alert_attended",
  "admin.insights_viewed",
  "ai.profile_refreshed",
  /* schema 7: the cards */
  "tier.config_changed",
  "admin.tiers_viewed",
  /* schema 9: the wallet */
  "wallet.topup_created",
  "wallet.topup_settled",
  /* schema 10: the card in Apple Wallet and Google Wallet */
  "member.wallet_pass_issued",
  /* schema 11: identity verification */
  "identity.session_started",
  "identity.session_settled",
  /** Verification level 2 reached: `details.method` is `provider` or `in_person`. */
  "member.identity_verified",
  /* schema 17: bookings and product ratings */
  "member.booking_created",
  "member.booking_cancelled",
  /** `details.itemId`, `details.rating`; never the comment. */
  "member.product_rated",
  /* schema 18: an order paid from the phone */
  "orders.payment_created",
  "orders.payment_settled",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditActorType = "member" | "staff" | "system";

export type AuditRow = {
  id: string;
  at: IsoDateTime;
  actorType: AuditActorType;
  actorId: Uuid | null;
  /** Staff name, when the actor is staff. Members are shown by id only. */
  actorName: string | null;
  actorRole: StaffRole | null;
  action: AuditAction;
  targetType: string | null;
  targetId: string | null;
  storeId: string | null;
  requestId: string | null;
  /** References and counts, never personal values. */
  details: Record<string, unknown>;
};

export type AdminAuditQuery = PageQuery & {
  actorId?: Uuid;
  action?: AuditAction;
  targetType?: string;
  targetId?: string;
  storeId?: string;
  from?: IsoDateTime;
  to?: IsoDateTime;
};

export type AdminSummaryQuery = {
  /** Business dates, inclusive. Default: the last 7 days. */
  from?: IsoDate;
  to?: IsoDate;
  storeId?: string;
};

export type SummaryTotals = {
  signups: number;
  /** Posted purchases: each one is a ticket whose customer the house now knows. */
  identifiedPurchases: number;
  purchaseAmountCop: Cop;
  cerezasIssued: number;
  cerezasRedeemed: number;
  redemptions: number;
  reversals: number;
};

export type AdminSummaryResponse = {
  from: IsoDate;
  to: IsoDate;
  storeId: string | null;
  /** Test accounts are left out everywhere. */
  totals: SummaryTotals & {
    /** As of now, not of the range. */
    members: number;
    membersCedulaSeen: number;
    cerezasOutstanding: number;
  };
  byDay: (SummaryTotals & { date: IsoDate })[];
  byStore: (SummaryTotals & { storeId: string; byQr: number; byCedula: number })[];
  /** One cashier crediting the same member again and again: the list to look at each morning. */
  repeatPairs: { staff: StaffRef; memberId: Uuid; memberFirstName: string; purchases: number; amountCop: Cop }[];
};

/* ---------- admin analytics (the dashboard) ---------- */

/** Business dates, inclusive. Default: the last 30 days ending today; at most 366 days; `to` in the future is today. */
export type AnalyticsRangeQuery = { from?: IsoDate; to?: IsoDate; storeId?: string };
/** As of `to` (default today). */
export type AnalyticsAsOfQuery = { to?: IsoDate; storeId?: string };

export type InsufficientReason = "small_base" | "short_history" | "no_data" | "programme_wide_only";

/** The numerator always counts a subset of the denominator. */
export type Ratio = {
  numerator: number;
  denominator: number;
  /** 0..1. Null while `sufficient` is false. */
  value: number | null;
  sufficient: boolean;
  reason: InsufficientReason | null;
};

export type AnalyticsScope = {
  from: IsoDate;
  to: IsoDate;
  storeId: string | null;
  programStart: IsoDate | null;
  daysSinceStart: number;
  generatedAt: IsoDateTime;
  /** Server time spent computing this answer. The panel shows a notice above 1.000. */
  tookMs: number;
};

export type FidelityStat = {
  ratio: Ratio;
  /** First visit days counted: `[entryFrom, entryTo]`, and how many days each member had to come back. */
  entryFrom: IsoDate;
  entryTo: IsoDate;
  returnDays: number;
  /** All time, a count and not a rate: members with 2 or more visit days, of those with 1 or more. */
  returnedEver: { numerator: number; denominator: number };
};

export type PointsExposure = {
  cerezasOutstanding: number;
  /** The reward that gives the most pesos per cereza, and that rate. */
  referenceRewardId: RewardId | null;
  menuCopPerCereza: number | null;
  costCopPerCereza: number | null;
  maxAtMenuCop: Cop | null;
  maxAtCostCop: Cop | null;
  /** From delivered redemptions; null under 30 of them. */
  observedMenuCopPerCereza: number | null;
  /** Some reward is still valued at the seed nobody confirmed. */
  provisional: boolean;
};

/** ADDITIVE fields only: the sum over days, and over stores plus the no-store rows, equals the total. */
export type OverviewTotals = {
  signups: number;
  purchases: number;
  purchaseAmountCop: Cop;
  cerezasIssued: number;
  cerezasRedeemed: number;
  redemptions: number;
  redemptionValueCop: Cop;
  redemptionCostCop: Cop | null;
  reversals: number;
  voids: number;
};

export const LOCKED_METRICS = ["sales_share", "enrolment_rate", "member_vs_guest_ticket"] as const;
export type LockedMetric = (typeof LOCKED_METRICS)[number];

export type AdminOverviewResponse = {
  scope: AnalyticsScope;
  now: { members: number; membersCedulaSeen: number; exposure: PointsExposure };
  totals: OverviewTotals;
  /** Distinct members with a purchase in the range. NOT additive. */
  purchasingMembers: number;
  /** The same number of days just before `from`. Null when it starts before the programme did. */
  previous: (OverviewTotals & { from: IsoDate; to: IsoDate; purchasingMembers: number }) | null;
  fidelity: FidelityStat;
  active30: Ratio;
  active90: Ratio;
  ticket: { averageCop: Cop | null; medianCop: Cop | null; purchases: number };
  /** Every day of the range, zeros included. */
  byDay: (OverviewTotals & { date: IsoDate })[];
  byStore: (OverviewTotals & {
    storeId: string;
    byQr: number;
    byCedula: number;
    /** NOT additive. */
    purchasingMembers: number;
    /** Members whose first visit day was at this store. */
    fidelity: Ratio;
    /** Members whose home store is this one. */
    active30: Ratio;
  })[];
  topUps: { status: "under_construction" };
  locked: LockedMetric[];
};

export type RecencyBand = "active" | "at_risk" | "dormant" | "lost" | "never";

export type DurationStat = { medianDays: number | null; reached: number; notYet: number; sufficient: boolean };

export type CohortRow = {
  /** `YYYY-MM`, month of the first visit day. */
  cohort: string;
  size: number;
  sufficient: boolean;
  /** Members back in month +1, +2…; null = month not finished or cohort too small. */
  retained: (number | null)[];
};

export type AdminLoyaltyResponse = {
  scope: AnalyticsScope;
  fidelity: FidelityStat;
  /** Only Sundays whose whole entry window lies after programme start. Often empty in the first months. */
  fidelityByWeek: { asOf: IsoDate; ratio: Ratio }[];
  active30: Ratio;
  active90: Ratio;
  recency: Record<RecencyBand, number>;
  frequency: { purchasesPerMember: number | null; medianPurchases: number | null; purchasingMembers: number };
  firstPurchase: DurationStat;
  secondVisit: DurationStat;
  firstRedemption: DurationStat;
  cohorts: CohortRow[];
  byStore: { storeId: string; fidelity: Ratio; active30: Ratio; active90: Ratio }[];
};

export type IssuedKind = "welcome" | "purchase" | "stamp_bonus" | "adjustment" | "reversal" | "other";

export type RewardStat = {
  rewardId: RewardId;
  points: number;
  menuPriceCop: Cop | null;
  costCop: Cop | null;
  provisional: boolean;
  redemptions: number;
  cerezas: number;
  valueCop: Cop;
  costTotalCop: Cop | null;
  atCounter: number;
  inApp: number;
  voided: number;
  expiredOrReleased: number;
};

export type AdminPointsResponse = {
  scope: AnalyticsScope;
  issued: number;
  issuedByKind: Record<IssuedKind, number>;
  redeemed: number;
  /** Cumulative from programme start, whole programme. */
  redemptionRate: Ratio;
  /** To `to`, whole programme: purchasers who also redeemed, of purchasers. */
  redeemerRate: Ratio;
  /** Cerezas inside rewards waiting at a counter right now. */
  heldNow: number;
  exposure: PointsExposure;
  byReward: RewardStat[];
  byDay: { date: IsoDate; issued: number; redeemed: number }[];
  /** Cut at the reward prices: who can already redeem what. `to` null = and above. */
  balanceBands: { from: number; to: number | null; members: number; cerezas: number }[];
  /** All time, non-test. `balanced` false is a bug to look at today. */
  reconciliation: {
    ledgerNet: number;
    balances: number;
    balancesLive: number;
    balancesDeleted: number;
    balanced: boolean;
    /** Schema 3: the debt column of the ledger against the members' debt. */
    debt?: { ledgerNet: number; outstanding: number; balanced: boolean };
  };
  /** Schema 3. Debt outstanding now (members of the store filter's home store when one is chosen). */
  outstandingDebt?: OutstandingDebt;
};

export const AGE_BANDS_FINE = ["18-24", "25-34", "35-44", "45-54", "55-64", "65+"] as const;
export const AGE_BANDS_WIDE = ["18-34", "35-54", "55+"] as const;
export type AgeBand = (typeof AGE_BANDS_FINE)[number] | (typeof AGE_BANDS_WIDE)[number];

export type DemographicCell<K extends string> = { key: K; count: number };

export type DemographicBreakdown<K extends string> = {
  /** Live non-test members of the whole programme. */
  of: number;
  /** Members inside the answer cells that may be shown. Never includes a folded group. */
  respondents: number;
  /** False: a main group has 1 to 4 people, so `cells` is empty. */
  sufficient: boolean;
  /** True from 30 respondents: the screen may print percentages. */
  percentages: boolean;
  /** A group of 1 to 4 people was folded into `none`: its bar is labelled "Sin dato o grupos de menos de 5". */
  folded: boolean;
  /** When shown, the cells add up to `of`. A count is 0 or at least 5, never 1 to 4. */
  cells: DemographicCell<K>[];
};

export type AdminCompositionResponse = {
  scope: AnalyticsScope;
  members: number;
  byLevel: Record<Level, number>;
  /** Schema 7: the cards held now (same members as `byLevel`). */
  byTier?: Record<Tier, number>;
  byVerification: { level: VerificationLevel; members: number }[];
  byHomeStore: { storeId: string | null; members: number }[];
  byStatus: { active: number; suspended: number };
  funnel: { registered: number; purchased: number; repeated: number };
  redeemedAmongPurchased: { numerator: number; denominator: number };
  /** Follows `storeId` (home store). */
  coverage: { phone: number; email: number; personalisation: number; marketingAny: number };
  /** Whole programme, whatever `storeId` says. Coverage of gender and birth year is `respondents` here. */
  demographics: {
    enabled: boolean;
    /** When "non_binary" and "other" are merged, only "other" is sent. */
    gender: DemographicBreakdown<Gender | "none">;
    age: DemographicBreakdown<AgeBand | "none"> & { granularity: "fine" | "wide" };
  };
  /** Schema 5: the answers of «Déjanos conocerte», added up. Whole programme, now. Never per person. */
  tastes?: TasteAggregate;
};

/**
 * One option of one question, added up. `count` is null when 1 to 4 members chose it: that group
 * is never shown, the screen says «menos de 5». `share` is of the question's respondents (a
 * multi-choice question's shares add up to more than 1); null with `count`.
 */
export type TasteCell = { answer: string; count: number | null; share: number | null };

export type TasteQuestionAggregate = {
  question: TasteQuestion;
  multi: boolean;
  /**
   * Members who answered the question. For a one-answer question it is the sum of the cells shown
   * (a hidden group is in no number), and `folded` says that some were left out.
   */
  respondents: number;
  folded: boolean;
  cells: TasteCell[];
};

export type TasteAggregate = {
  /** Whether `taste_questions` is on. Answers given before it was switched off are still counted. */
  enabled: boolean;
  /** Live members with at least one answer. */
  members: number;
  /** False while fewer than 5 members answered: then `questions` is empty. */
  sufficient: boolean;
  /** The quiz's questions, in its order; a question fewer than 5 answered is left out. */
  questions: TasteQuestionAggregate[];
};

export type StaffOpsFlag =
  | "repeat_member"
  | "single_cashier_member"
  | "many_voids"
  | "searches_without_follow_up"
  | "keyboard_redemptions"
  | "no_cedula_on_file";

export type StaffOpsRow = {
  staff: StaffRef;
  role: StaffRole;
  hasCedula: boolean;
  purchases: number;
  amountCop: Cop;
  byQr: number;
  byCedula: number;
  reversals: number;
  redemptionsDelivered: number;
  redemptionsAtCounter: number;
  redemptionsByKeyboard: number;
  voids: number;
  typedSearches: number;
  searchesWithoutFollowUp: number;
  idSeen: number;
  flags: StaffOpsFlag[];
};

export type AdminOperationsResponse = {
  scope: AnalyticsScope;
  byStaff: StaffOpsRow[];
  repeatPairs: AdminSummaryResponse["repeatPairs"];
  /** One cashier registered 80% or more of a member's purchases (5 or more), beside that cashier's redemptions for them. */
  concentration: {
    staff: StaffRef;
    memberId: Uuid;
    memberFirstName: string;
    purchasesByStaff: number;
    purchasesTotal: number;
    redemptionsByStaff: number;
  }[];
  adjustments: { count: number; netCerezas: number };
  /** Schema 3. Debt outstanding now, whole programme, non-test members. Always sent by a server on schema 3. */
  outstandingDebt?: OutstandingDebt;
};

/** Cerezas members owe because reversals came up short, and how many members owe them. */
export type OutstandingDebt = { members: number; cerezas: number };

/* ---------- admin: the whole member list ---------- */

export const MEMBER_LIST_SORTS = [
  "created_desc",
  "created_asc",
  "name_asc",
  "cerezas_desc",
  "last_purchase_desc",
  "purchases_desc",
  "amount_desc",
  "redeemed_desc",
] as const;
export type MemberListSort = (typeof MEMBER_LIST_SORTS)[number];

export type MemberListFilters = {
  /** Words of the name, accent-insensitive, any order. Two characters or more. */
  q?: string;
  /** The whole cedula, exact. Excludes `q` and `email`. */
  cedula?: string;
  /** The whole address, exact. Excludes `q` and `cedula`. */
  email?: string;
  homeStoreId?: string;
  verificationLevels?: VerificationLevel[];
  statuses?: ("active" | "suspended")[];
  activity?: RecencyBand[];
  joinedFrom?: IsoDate;
  joinedTo?: IsoDate;
  hasContact?: boolean;
  hasRedeemed?: boolean;
  minCerezas?: number;
  /** Default false. */
  includeTest?: boolean;
};

export type AdminMemberListRequest = { filters?: MemberListFilters; sort?: MemberListSort; limit?: number; cursor?: string };

/** `visits` of `AdminMemberRow` is left out: it is a purchase count and would sit beside `purchases` and `visitDays`. */
export type AdminMemberListRow = Omit<AdminMemberRow, "visits"> & {
  purchases: number;
  purchaseAmountCop: Cop;
  visitDays: number;
  cerezasEarned: number;
  cerezasRedeemed: number;
  redemptions: number;
  redeemedValueCop: Cop;
  /** Reserved for the prepaid balance. Null until it exists: the column reads "En construcción". */
  topUpsCop: Cop | null;
  hasPhone: boolean;
  hasEmail: boolean;
  activity: RecencyBand;
};

export type AdminMemberListResponse = Page<AdminMemberListRow> & {
  /** On the first page only. */
  total: number | null;
  tookMs: number;
};

export type AdminMemberExportRequest = { filters?: MemberListFilters; sort?: MemberListSort; reason: string };

export type AdminMemberExportResponse = {
  filename: string;
  /** UTF-8 with BOM, `;` separated, CRLF. Built by the server. */
  csv: string;
  rows: number;
  /** More than 5.000 matched: only the first 5.000 are in the file. */
  truncated: boolean;
};

/* ---------- admin: what a reward is worth ---------- */

export type RewardValueRow = {
  rewardId: RewardId;
  points: number;
  menuPriceCop: Cop;
  costCop: Cop | null;
  /** True while the value is the seed nobody confirmed. */
  provisional: boolean;
  updatedAt: IsoDateTime;
  updatedBy: StaffRef | null;
};

export type SetRewardValueRequest = { menuPriceCop: Cop; costCop: Cop | null; reason: string };

/* ------------------------------------------------------------------ */
/* Orders from the menu and the comandas board (schema 4)              */
/* ------------------------------------------------------------------ */

/**
 * A signed-in member sends an order from the menu in the app (flag `table_order`); the bar of that
 * store sees it on `/comandas`, prints its ticket on the shop's Epson and hands it over. Payment is
 * at the till as always and an order never moves cerezas: the cashier registers the purchase at
 * `/barra` once it is paid. Names and prices travel as the menu showed them; they are information.
 */

/**
 * `pickup`: the member is in the store, called by name at the counter. `table`: taken to the table.
 * `togo` (schema 13, «Pide y recoge»): a member's benefit, sent from wherever they are to the store
 * they choose, in to-go cups, ready at `pickupAt`; they collect it at the counter by name and code.
 */
export const ORDER_MODES = ["pickup", "table", "togo"] as const;
export type OrderMode = (typeof ORDER_MODES)[number];

/**
 * `received` until the bar hands it over (`delivered`) or calls it off (`cancelled`). A delivered
 * order can go back to `received`. Schema 21 (29-Dec): while `received`, `acceptedAt` says whether
 * the bar has started it («En preparación»); before that the member may still call it off.
 */
export const ORDER_STATUSES = ["received", "delivered", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * The bar's reasons, and two the bar never sends (schema 21): `member`, the member called it off
 * before the bar accepted it (`POST /me/orders/:id/cancel`); `expired`, an order left open from an
 * earlier business day, closed by the server the next time anyone looked at it.
 */
export const ORDER_CANCEL_REASONS = ["member_left", "unavailable", "duplicate", "mistake", "other", "member", "expired"] as const;
export type OrderCancelReason = (typeof ORDER_CANCEL_REASONS)[number];
/** What the bar may choose on its cancel sheet. */
export const ORDER_STAFF_CANCEL_REASONS = ["member_left", "unavailable", "duplicate", "mistake", "other"] as const satisfies readonly OrderCancelReason[];

/** One line as the phone sends it. Limits in `src/data/rules.ts` (`ORDER_*`). */
export type OrderLineInput = {
  /** The menu item id (`co-latte-12-oz`). */
  itemId: string;
  /** The product as the menu shows it, without the size ("Latte"). */
  name: string;
  /** The size or blend as the menu shows it ("12 oz", "Single origin"), if the product has several. */
  size?: string | null;
  quantity: number;
  /** Menu price of one unit, informative: the till charges what Odoo says. */
  unitPriceCop: Cop;
  /** A short note ("sin azúcar"). */
  note?: string | null;
};

/** `POST /me/orders`. `Idempotency-Key`: the same key gives back the same order. */
export type CreateOrderRequest = {
  /** A store active in the pilot (`StoreView.pilot`), else `403 store_not_pilot`. */
  storeId: string;
  mode: OrderMode;
  /** Required with `mode: "table"` (1 to `ORDER_MAX_TABLE`), absent or null otherwise. */
  table?: number | null;
  /**
   * Schema 13: required with `mode: "togo"`, one of `ORDER_PICKUP_MINUTES` (minutes from now when
   * the member will be at the counter); absent or null otherwise. The server sets `pickupAt` from
   * its own clock. Refusals (`400 validation_failed`): `fields.pickupInMinutes` is `required` (togo
   * without it), `invalid` (not one of the offered times) or `not_allowed` (sent with table or pickup).
   */
  pickupInMinutes?: number | null;
  /**
   * Schema 18: how the member means to pay. `till` (the default): at the counter, as always.
   * `card`: from the phone, on the provider's page (`POST /me/orders/:id/pay` right after); until
   * the provider approves, the order is at the bar with `paymentStatus: "pending"`, and if it is
   * declined it can still be paid at the till.
   */
  payment?: OrderPayment;
  lines: OrderLineInput[];
};

/* ---------- order payment from the phone (schema 18) ---------- */

/** `till`: paid at the counter. `card`: a card on the provider's page (`payments` flag and a provider). */
export const ORDER_PAYMENTS = ["till", "card"] as const;
export type OrderPayment = (typeof ORDER_PAYMENTS)[number];
/**
 * `none`: paid at the till (`payment: "till"`). `pending`: the provider has not decided. `paid`: the
 * provider approved; the bar hands it over without charging. `failed`: declined, expired or error;
 * the till charges as always, or the member tries the card again.
 */
export type OrderPaymentStatus = "none" | "pending" | "paid" | "failed";

/** Where the member goes next after `POST /me/orders/:id/pay`: the provider's page, or nowhere (it could not start). */
export type OrderPayNext = { kind: "redirect"; url: string } | { kind: "none" };
/** `POST /me/orders/:id/pay`. A pending payment answers with its own redirect again. */
export type PayOrderResponse = { order: MemberOrderView; next: OrderPayNext };
/** `POST /me/orders/:id/pay/sandbox` (development only): what «the bank» answers. */
export type OrderPaymentSandboxRequest = { outcome: "approved" | "declined" };

export type OrderLineView = {
  itemId: string;
  name: string;
  size: string | null;
  quantity: number;
  unitPriceCop: Cop;
  note: string | null;
};

/** An order as its member sees it. */
export type MemberOrderView = {
  id: Uuid;
  /** «A-27»: unique per store per business day; the bar calls it out. */
  code: string;
  storeId: string;
  /** `StoreView.name`. */
  storeName: string;
  businessDate: IsoDate;
  mode: OrderMode;
  table: number | null;
  /** Schema 13: when a `togo` order should be ready at the counter; null for the other modes. */
  pickupAt: IsoDateTime | null;
  status: OrderStatus;
  /** Schema 21: when the bar pressed «Empezar»; null until then (and for an order delivered without it). */
  acceptedAt: IsoDateTime | null;
  lines: OrderLineView[];
  /** At menu price, informative. */
  totalCop: Cop;
  /** Schema 18: how it is paid, and where the card payment stands. */
  payment: OrderPayment;
  paymentStatus: OrderPaymentStatus;
  createdAt: IsoDateTime;
  deliveredAt: IsoDateTime | null;
  cancelledAt: IsoDateTime | null;
  /** Schema 21: why it was called off (`member`: by the member; `expired`: left over from another day); null otherwise. */
  cancelReason: OrderCancelReason | null;
};

export type OrderResponse = { order: MemberOrderView };

/** `GET /me/orders`: the member's open orders and those closed in the last hours, newest first. */
export type MemberOrdersResponse = { items: MemberOrderView[]; serverTime: IsoDateTime };

/** An order as the bar sees it. The member is a first name; nothing else about them. */
export type BoardOrderView = Omit<MemberOrderView, "storeName"> & {
  memberFirstName: string;
  /** When a ticket first came out of a printer; null while it has not. */
  printedAt: IsoDateTime | null;
  /** Tickets printed, reprints included. */
  printCount: number;
  updatedAt: IsoDateTime;
};

/** `today`: every open order and what closed this business day. `week`: what closed in the last seven. */
export type OrdersBoardQuery = { range?: "today" | "week" };

/** The Epson of a store's bar, kept on the server so every device of the store finds it. */
export type StorePrinterView = {
  /** `192.168.1.50` or a name on the shop's network, optional `:port`. Null: not set. */
  ip: string | null;
  paper: PrinterPaper;
  updatedAt: IsoDateTime | null;
  updatedBy: StaffRef | null;
};

export const PRINTER_PAPERS = ["58", "80"] as const;
export type PrinterPaper = (typeof PRINTER_PAPERS)[number];

export type OrdersBoardResponse = {
  storeId: string;
  businessDate: IsoDate;
  serverTime: IsoDateTime;
  items: BoardOrderView[];
  printer: StorePrinterView;
};

export type BoardOrderResponse = { order: BoardOrderView };

/** `POST /orders/:id/cancel`. `note` is required with `other`. The bar's reasons only. */
export type CancelOrderRequest = { reason: (typeof ORDER_STAFF_CANCEL_REASONS)[number]; note?: string };

/**
 * `POST /orders/:id/print`:
 * - `auto`: this device wants to print a new ticket by itself. Only the first device to ask gets
 *   `claimed: true`; the others do not print it again.
 * - `manual`: somebody pressed print or reprint. Always `claimed: true`, counted.
 * - `failed`: the printer did not take the ticket this device claimed: it is unclaimed, so it can be tried again.
 */
export type PrintOrderRequest = { kind: "auto" | "manual" | "failed" };

export type PrintOrderResponse = { claimed: boolean; order: BoardOrderView };

/** `PUT /orders/printer`: a lead or the admin, for the store the session works at. `ip: null` clears it. */
export type SetStorePrinterRequest = { ip: string | null; paper: PrinterPaper };

export type StorePrinterResponse = { printer: StorePrinterView };


/* ------------------------------------------------------------------ */
/* «¿Cómo estuvo?» and the AI layer (schema 6)                          */
/* ------------------------------------------------------------------ */

/**
 * After a delivered order or a registered purchase the app may offer «¿Cómo estuvo?»: 1 to 5
 * stars and an optional comment (`FEEDBACK_COMMENT_MAX_LENGTH`). The team reads it; a server-side
 * model (Claude) helps sort it when `ai_sentiment` is on, after the comment is scrubbed of
 * personal data. Feedback rows are append-only. Limits in `src/data/rules.ts` (`FEEDBACK_*`).
 */
export const FEEDBACK_SUBJECTS = ["order", "purchase"] as const;
export type FeedbackSubject = (typeof FEEDBACK_SUBJECTS)[number];

/** What the app may ask about now: the newest delivered order or registered purchase not yet rated or skipped, within the window. */
export type FeedbackDue = {
  subject: FeedbackSubject;
  subjectId: Uuid;
  storeId: string;
  /** `StoreView.name`. */
  storeName: string;
  /** When it was delivered or registered. */
  at: IsoDateTime;
};

/** `GET /me/feedback/due`. */
export type FeedbackDueResponse = { due: FeedbackDue | null };

/**
 * `POST /me/feedback`. `rating: null` is «Ahora no»: the visit is not asked about again.
 * `comment` only with a rating. One answer per order or purchase (`409 conflict` after).
 */
export type CreateFeedbackRequest = {
  subject: FeedbackSubject;
  subjectId: Uuid;
  rating: number | null;
  comment?: string | null;
};

export type FeedbackView = {
  id: Uuid;
  subject: FeedbackSubject;
  subjectId: Uuid;
  storeId: string;
  rating: number | null;
  createdAt: IsoDateTime;
};

export type FeedbackResponse = { feedback: FeedbackView };

/* ---------- «Califica nuestros productos» (schema 17) ---------- */

/**
 * `POST /me/product-ratings`: one to five stars for a product of the menu (`itemId` as the menu
 * registers it, `ORDER_ITEM_ID_PATTERN`), with an optional comment (`FEEDBACK_COMMENT_MAX_LENGTH`).
 * Append-only: rating again adds a row and the newest one counts. At most
 * `PRODUCT_RATING_MAX_PER_DAY` a day (`429 rate_limited`). Never raises an alert and never goes to the model.
 */
export type RateProductRequest = { itemId: string; rating: number; comment?: string | null };

export type ProductRatingView = {
  id: Uuid;
  itemId: string;
  rating: number;
  comment: string | null;
  createdAt: IsoDateTime;
};

export type ProductRatingResponse = { rating: ProductRatingView };
/** `GET /me/product-ratings`: the member's newest rating of each product, newest first. */
export type MyProductRatingsResponse = { items: ProductRatingView[] };

/* ---------- «Reservas» (schema 17): a table held from the app ---------- */

/** What can be booked. Coworking and the meeting room are on their way: the app says so. */
export const BOOKING_KINDS = ["table"] as const;
export type BookingKind = (typeof BOOKING_KINDS)[number];
/** `booked` until the member cancels it or `holdUntil` passes (then it is simply over). */
export type BookingStatus = "booked" | "cancelled";

/**
 * `POST /me/bookings`: a table at a house, now, for `people` (1 to `BOOKING_MAX_PEOPLE`). The house
 * holds it for `BOOKING_HOLD_MINUTES`. At most `BOOKING_MAX_OPEN_PER_MEMBER` open booking
 * (`409 conflict`, `details.booking: "already_open"`). An unknown or inactive store is
 * `400 validation_failed { storeId: "unknown" }`.
 */
export type CreateBookingRequest = { storeId: string; kind: BookingKind; people: number };

export type BookingView = {
  id: Uuid;
  storeId: string;
  /** `StoreView.name`. */
  storeName: string;
  kind: BookingKind;
  people: number;
  status: BookingStatus;
  createdAt: IsoDateTime;
  /** The table waits until then. */
  holdUntil: IsoDateTime;
  cancelledAt: IsoDateTime | null;
};

export type BookingResponse = { booking: BookingView };
/** `GET /me/bookings`: the open booking and those of the last hours, newest first. */
export type MemberBookingsResponse = { items: BookingView[]; serverTime: IsoDateTime };
/** `GET /bookings/board`: the store's bookings of the business day, newest first; the member is a first name. */
export type BoardBookingView = Omit<BookingView, "storeName"> & { memberFirstName: string };
export type BookingsBoardResponse = { items: BoardBookingView[]; serverTime: IsoDateTime };

export type FeedbackSentiment = "positive" | "neutral" | "negative";
export type FeedbackUrgency = "none" | "follow_up" | "repair";
/** Why an alert was raised: a 1–2 star rating (by rule), or the analysis said negative or repair. */
export type FeedbackAlertReason = "low_rating" | "negative" | "repair";

/** One alert, as the store's leads and the admin see it. */
export type FeedbackAlertView = {
  id: Uuid;
  feedbackId: Uuid;
  memberId: Uuid;
  /** First name only. */
  memberFirstName: string;
  storeId: string;
  subject: FeedbackSubject;
  rating: number | null;
  /** As the member wrote it: the team reads it. Null when they left none. */
  comment: string | null;
  reason: FeedbackAlertReason;
  /** The analysis, when there is one (null while pending, or when nothing was sent to the model). */
  sentiment: FeedbackSentiment | null;
  urgency: FeedbackUrgency | null;
  topics: FeedbackTopic[];
  /** A short Spanish summary by the model, at most `AI_FEEDBACK_SUMMARY_MAX_LENGTH`. */
  summary: string | null;
  createdAt: IsoDateTime;
  attendedAt: IsoDateTime | null;
  attendedBy: StaffRef | null;
};

export type FeedbackAlertsQuery = { status?: "open" | "all" };

export type FeedbackAlertsResponse = { items: FeedbackAlertView[]; open: number };

export type FeedbackAlertResponse = { alert: FeedbackAlertView };

/** An item of the menu counted in Insights. `count` and `members` are null when fewer than 5 members are behind it. */
export type InsightItemRow = { itemId: string; name: string | null; count: number | null; members: number | null };

export type InsightSentimentBucket = {
  /** Monday of the week (`YYYY-MM-DD`, Bogotá). */
  week: IsoDate;
  ratings: number;
  /** Null when fewer than 5 ratings in the week. */
  average: number | null;
  positive: number | null;
  neutral: number | null;
  negative: number | null;
};

export type InsightStoreSentiment = {
  storeId: string;
  ratings: number;
  average: number | null;
  positive: number | null;
  neutral: number | null;
  negative: number | null;
};

export type AiUsageSummary = {
  /** Calendar month in Bogotá, `YYYY-MM`. */
  month: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Estimated from the token counts and the published prices. */
  costUsd: number;
  budgetUsd: number;
  /** The budget is spent: every AI path falls back to the rules until the month turns. */
  stopped: boolean;
  byPurpose: { purpose: "sentiment" | "profile" | "profile_batch"; calls: number; costUsd: number }[];
};

/** `GET /admin/insights`. Aggregates only, never a person; a group under 5 members is hidden. */
export type AdminInsightsResponse = {
  scope: AnalyticsScope;
  topOrdered: InsightItemRow[];
  topViewed: InsightItemRow[];
  /** By the first result's item id of each search: the typed text is never stored. */
  topSearched: InsightItemRow[];
  searches: { total: number; withoutResults: number };
  ratings: { total: number; average: number | null; withComment: number };
  sentimentByWeek: InsightSentimentBucket[];
  sentimentByStore: InsightStoreSentiment[];
  /** Topics of analysed comments, most frequent first; `count` null under 5. */
  topics: { topic: FeedbackTopic; count: number | null }[];
  alerts: { open: number; total: number };
  ai: {
    keyConfigured: boolean;
    recommendations: boolean;
    sentiment: boolean;
    /** Members with a stored AI profile, and how many of those are fresh. */
    profiles: number;
    freshProfiles: number;
    usage: AiUsageSummary;
  };
};

/** An AI profile as the admin sees it on a member's page. */
export type AdminAiProfileView = {
  picks: { itemId: string; name: string | null; note: string }[];
  summary: string;
  segments: AiSegment[];
  model: string;
  via: "direct" | "batch";
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  generatedAt: IsoDateTime;
  fresh: boolean;
};

export type AiRefreshOutcome = "refreshed" | "no_consent" | "flag_off" | "budget_spent" | "no_key" | "no_signals" | "failed";

/** `POST /admin/members/:id/ai-profile`: one member, now, for testing. */
export type AdminAiRefreshResponse = { outcome: AiRefreshOutcome; profile: AdminAiProfileView | null };

/* ------------------------------------------------------------------ */
/* Route registry                                                      */
/* ------------------------------------------------------------------ */

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** `core` is the foundation's own (`/config`); the others each belong to one track (`feedback` and `insights`: schema 6). */
export const API_MODULES = ["core", "auth", "me", "counter", "staff", "admin", "campaigns", "events", "orders", "feedback", "insights", "tiers", "wallet", "passes", "identity", "push", "bookings"] as const;
export type ApiModule = (typeof API_MODULES)[number];

export type RouteAccess = "public" | "member" | "staff";

export type RouteDef = {
  method: HttpMethod;
  /** Under `API_PREFIX`, with `:name` parameters. */
  path: string;
  /** The folder under `api/src/modules` that owns the handler. */
  module: ApiModule;
  /** `public`: no session. `member`: member cookie. `staff`: staff cookie and one of `roles`. */
  access: RouteAccess;
  roles?: readonly StaffRole[];
  /** Staff route that acts at a store: the session must have chosen one the person works at. */
  store?: true;
  /** Success status. */
  status: 200 | 201 | 202 | 204;
  /** Needs an `Idempotency-Key` header. */
  idempotent?: true;
  /** Answers `403 feature_off` while this flag is off. */
  flag?: FlagKey;
  /** Still answers while the `maintenance` flag is on, although it changes state. */
  duringMaintenance?: true;
  /** A staff member who must still set their password may call it. */
  beforePasswordChange?: true;
};

const COUNTER: readonly StaffRole[] = ["cashier", "store_lead", "admin"];
const LEADS: readonly StaffRole[] = ["store_lead", "admin"];
const ADMIN: readonly StaffRole[] = ["admin"];
const ANY_STAFF: readonly StaffRole[] = STAFF_ROLES;

/**
 * Every route under `/api/v1`. The key is the route id used by `Endpoints` and by the handlers.
 * Who may call it is stated here once and enforced by the API from this table.
 */
export const ROUTES = {
  /* ---------- public ---------- */
  /** Anyone. Flags, stores, the current policy and the versions the app checks itself against. */
  "config.get": { method: "GET", path: "/config", module: "core", access: "public", status: 200 },

  /* ---------- auth (member) ---------- */
  /** Anyone holding a phone proof (`auth.codeLogin`, `new_phone`) and, while required, an invite code. Creates the account, the consent rows, the welcome and the session. */
  "auth.signup": {
    method: "POST",
    path: "/auth/signup",
    module: "auth",
    access: "public",
    status: 201,
    flag: "signup_open",
  },
  /** Anyone. Sends a sign-in code to a mobile (Twilio Verify); the same answer whether or not the number has an account. `503 login_code_unavailable` without a sender. */
  "auth.codeRequest": {
    method: "POST",
    path: "/auth/code",
    module: "auth",
    access: "public",
    status: 200,
    duringMaintenance: true,
  },
  /** Anyone holding a code sent to their phone. Signs in on this phone, or hands back the proof a sign-up needs. */
  "auth.codeLogin": {
    method: "POST",
    path: "/auth/code/login",
    module: "auth",
    access: "public",
    status: 200,
    duringMaintenance: true,
  },
  /** Anyone; closes the member session if there is one. Always 204. */
  "auth.logout": {
    method: "POST",
    path: "/auth/logout",
    module: "auth",
    access: "public",
    status: 204,
    duringMaintenance: true,
  },

  /* ---------- member ---------- */
  /** The signed-in member. Cheap: polled while the counter sheet is open. */
  "me.get": { method: "GET", path: "/me", module: "me", access: "member", status: 200 },
  /** The signed-in member: name, home store, language. */
  "me.update": { method: "PATCH", path: "/me", module: "me", access: "member", status: 200 },
  /** The signed-in member. Grants or withdraws one optional purpose; appends a consent row. */
  "me.setConsent": { method: "PUT", path: "/me/consents/:purpose", module: "me", access: "member", status: 200 },
  /** The signed-in member. Sends a code to the mobile already on file (29-Dec), to re-confirm the session before changing it. Same limits as `auth.codeRequest`. */
  "me.reauthCodeRequest": { method: "POST", path: "/me/reauth/code", module: "me", access: "member", status: 200 },
  /** The signed-in member types that code: the session counts as fresh for `PHONE_CHANGE_FRESH_MINUTES`. */
  "me.reauth": { method: "POST", path: "/me/reauth", module: "me", access: "member", status: 204 },
  /** The signed-in member. Sends a code to a new mobile for their account (29-Dec). Same limits as `auth.codeRequest`, no human check: the session is one. Needs a fresh session (`403 reauth_required`). */
  "me.phoneCodeRequest": { method: "POST", path: "/me/contacts/phone/code", module: "me", access: "member", status: 200 },
  /** The signed-in member. Sends a code to an email they want on their account (29-Dec). Same limits; needs the email door and a fresh session. */
  "me.emailCodeRequest": { method: "POST", path: "/me/contacts/email/code", module: "me", access: "member", status: 200 },
  /** The signed-in member. Stores a phone or an email, each with the code it just received (verified). */
  "me.addContact": { method: "POST", path: "/me/contacts", module: "me", access: "member", status: 201 },
  /** The signed-in member, their own contact only. */
  "me.removeContact": { method: "DELETE", path: "/me/contacts/:id", module: "me", access: "member", status: 204 },
  /** The signed-in member. A fresh signed QR for the counter, valid two minutes. */
  "me.counterToken": { method: "GET", path: "/me/counter-token", module: "me", access: "member", status: 200 },
  /** The signed-in member. Everything Home draws. */
  "me.home": { method: "GET", path: "/me/home", module: "me", access: "member", status: 200 },
  /** The signed-in member. Older ledger rows, paged. */
  "me.ledger": { method: "GET", path: "/me/ledger", module: "me", access: "member", status: 200 },
  /**
   * The signed-in member at the level the reward asks for (`requiredLevelForReward`: 0 for the
   * welcome, 1 up to 300 cerezas, 2 above). Holds the cerezas for a reward for ten minutes.
   * Schema 12: `welcome` a second time is `409 reward_already_claimed`.
   */
  "me.createRedemption": {
    method: "POST",
    path: "/me/redemptions",
    module: "me",
    access: "member",
    status: 201,
    idempotent: true,
    flag: "redeem",
  },
  /** The signed-in member, their own held redemption only. Gives the cerezas back. */
  "me.cancelRedemption": {
    method: "DELETE",
    path: "/me/redemptions/:id",
    module: "me",
    access: "member",
    status: 200,
  },
  /**
   * The signed-in member who granted `personalisation`. Replaces their taste answers. Schema 5: a
   * multi-choice question (`TASTE_MULTI_CHOICE`) sends one entry per answer; `[]` erases them all.
   */
  "me.setTasteAnswers": {
    method: "PUT",
    path: "/me/taste-answers",
    module: "me",
    access: "member",
    status: 200,
    flag: "taste_questions",
  },
  /** The signed-in member. Everything the house holds about them, as JSON. */
  "me.export": { method: "GET", path: "/me/export", module: "me", access: "member", status: 200 },
  /** The signed-in member. «¿Lo de siempre?»: what they order most from the app and what they look at most. */
  "me.usuals": { method: "GET", path: "/me/usuals", module: "me", access: "member", status: 200 },

  /* ---------- wallet (schema 9) ---------- */
  /** The signed-in member. The balance in pesos, the limits, a top-up still pending, the last movements. */
  "wallet.get": { method: "GET", path: "/me/wallet", module: "wallet", access: "member", status: 200, flag: "wallet" },
  /** The signed-in member. The banks PSE offers today, from the provider (cached a few minutes). */
  "wallet.pseBanks": { method: "GET", path: "/me/wallet/pse-banks", module: "wallet", access: "member", status: 200, flag: "payments" },
  /** The signed-in member. Starts a top-up at the provider; the same key again returns the first one. */
  "wallet.createTopup": { method: "POST", path: "/me/wallet/topups", module: "wallet", access: "member", status: 201, idempotent: true, flag: "payments" },
  /** The signed-in member, their own top-up only. Asks the provider again while it is pending. */
  "wallet.topup": { method: "GET", path: "/me/wallet/topups/:id", module: "wallet", access: "member", status: 200, flag: "wallet" },
  /** The signed-in member, their own top-up, only while the server runs the `sandbox` provider (else 404). */
  "wallet.sandboxDecide": { method: "POST", path: "/me/wallet/topups/:id/sandbox", module: "wallet", access: "member", status: 200, flag: "payments" },
  /** The payment provider. Its signature is checked against the raw body; a bad one is 401 and changes nothing. */
  "wallet.webhook": { method: "POST", path: "/payments/webhook/:provider", module: "wallet", access: "public", status: 200, duringMaintenance: true },

  /* ---------- identity verification (schema 11) ---------- */
  /** The signed-in member. Their verification level, the latest attempt and whether they can start one. */
  "identity.get": { method: "GET", path: "/me/identity", module: "identity", access: "member", status: 200, flag: "identity_verification" },
  /**
   * The signed-in member, with the biometric consent (`acceptBiometrics: true` and the current
   * `consentVersion`, else `422 consent_required`). Starts a session at the provider; the same key
   * again returns the first. One open session at a time: while one is pending or asked to repeat a
   * step, any key returns THAT session and its redirect (no new attempt, no new consent row).
   * `409 identity_already_verified` at level 2; `429 identity_attempts_exhausted` after
   * `IDENTITY_ATTEMPTS_PER_DAY` attempts in the Bogotá day (`retryAfter` until midnight).
   */
  "identity.start": { method: "POST", path: "/me/identity/sessions", module: "identity", access: "member", status: 201, idempotent: true, flag: "identity_verification" },
  /** The signed-in member, their own session only. Asks the provider again while it is pending. */
  "identity.session": { method: "GET", path: "/me/identity/sessions/:id", module: "identity", access: "member", status: 200, flag: "identity_verification" },
  /** The signed-in member, their own session, only while the server runs the `sandbox` provider (else 404). */
  "identity.sandboxDecide": { method: "POST", path: "/me/identity/sessions/:id/sandbox", module: "identity", access: "member", status: 200, flag: "identity_verification" },
  /** The identity provider. Its signature is checked against the raw body; a bad one is 401 and changes nothing. */
  "identity.webhook": { method: "POST", path: "/identity/webhook/:provider", module: "identity", access: "public", status: 200, duringMaintenance: true },

  /* ---------- the card in Apple Wallet and Google Wallet (schema 10) ---------- */
  /** The signed-in member. Which wallets the server can issue a pass for. */
  "passes.get": { method: "GET", path: "/me/passes", module: "passes", access: "member", status: 200, flag: "wallet_passes" },
  /** The signed-in member. Their card as a signed `.pkpass` (`application/vnd.apple.pkpass`), not JSON. */
  "passes.apple": { method: "GET", path: "/me/passes/apple", module: "passes", access: "member", status: 200, flag: "wallet_passes" },
  /** The signed-in member. The «Save to Google Wallet» link for their card. */
  "passes.google": { method: "GET", path: "/me/passes/google", module: "passes", access: "member", status: 200, flag: "wallet_passes" },
  /** Apple Wallet on a device (`ApplePass` token of the pass). Registers the device for update pushes. */
  "passes.appleRegister": { method: "POST", path: "/passes/apple/v1/devices/:deviceId/registrations/:passTypeId/:serial", module: "passes", access: "public", status: 201, duringMaintenance: true },
  /** Apple Wallet on a device (`ApplePass` token). The pass was removed from that device. */
  "passes.appleUnregister": { method: "DELETE", path: "/passes/apple/v1/devices/:deviceId/registrations/:passTypeId/:serial", module: "passes", access: "public", status: 200, duringMaintenance: true },
  /** Apple Wallet on a device. The serials of that device's passes changed since `passesUpdatedSince` (204 when none). */
  "passes.appleSerials": { method: "GET", path: "/passes/apple/v1/devices/:deviceId/registrations/:passTypeId", module: "passes", access: "public", status: 200 },
  /** Apple Wallet (`ApplePass` token). The pass as it stands now, as a `.pkpass`. */
  "passes.appleLatest": { method: "GET", path: "/passes/apple/v1/passes/:passTypeId/:serial", module: "passes", access: "public", status: 200 },
  /** Apple Wallet. Log lines from the device (kept short, never with member data). */
  "passes.appleLog": { method: "POST", path: "/passes/apple/v1/log", module: "passes", access: "public", status: 200, duringMaintenance: true },
  /**
   * Google Wallet, fetching a card's picture. The card's band with that many seals (a PNG, cached
   * for a year): `version` is the bands' hash, `name` is `<tier>-<seals>.png`. Nothing in it is a
   * member's; an unknown version or name is 404.
   */
  "passes.hero": { method: "GET", path: "/passes/hero/:version/:name", module: "passes", access: "public", status: 200, duringMaintenance: true },
  /**
   * The signed-in member. Saves, declines or erases the optional gender and birth year. No route
   * flag, so erasing always works; saving needs `profile_details` (checked in the handler).
   */
  "me.setProfileDetails": { method: "PUT", path: "/me/profile-details", module: "me", access: "member", status: 200 },
  /** The signed-in member. A batch of usage and campaign events; never fails the app. */
  "events.ingest": { method: "POST", path: "/me/events", module: "events", access: "member", status: 202 },

  /* ---------- push notifications to the native app (schema 15) ---------- */
  /** The signed-in member. Registers (or refreshes) the phone's Expo push token under this session. */
  "push.register": { method: "PUT", path: "/me/push-devices", module: "push", access: "member", status: 200, flag: "push_notifications" },
  /** The signed-in member. Revokes one of their own tokens (another member's is left alone: `unregistered: false`). */
  "push.unregister": { method: "POST", path: "/me/push-devices/unregister", module: "push", access: "member", status: 200, flag: "push_notifications" },

  /* ---------- staff session ---------- */
  /** Anyone. Username and password of a staff account. */
  "staff.login": {
    method: "POST",
    path: "/staff/auth/login",
    module: "staff",
    access: "public",
    status: 200,
    duringMaintenance: true,
  },
  /** Anyone; closes the staff session if there is one. Always 204. */
  "staff.logout": {
    method: "POST",
    path: "/staff/auth/logout",
    module: "staff",
    access: "public",
    status: 204,
    duringMaintenance: true,
  },
  /** A signed-in staff member (change), or anyone holding a setup code (first password). */
  "staff.password": {
    method: "POST",
    path: "/staff/auth/password",
    module: "staff",
    access: "public",
    status: 200,
    duringMaintenance: true,
  },
  /** Any signed-in staff member. */
  "staff.me": {
    method: "GET",
    path: "/staff/me",
    module: "staff",
    access: "staff",
    roles: ANY_STAFF,
    status: 200,
    beforePasswordChange: true,
  },
  /** Any signed-in staff member: choose the store this session works at, among their own. */
  "staff.setStore": {
    method: "PUT",
    path: "/staff/me/store",
    module: "staff",
    access: "staff",
    roles: ANY_STAFF,
    status: 200,
    duringMaintenance: true,
  },

  /* ---------- counter ---------- */
  /** Cashier, lead or admin, at their store. Finds the member by QR or typed cedula. Audited. */
  "counter.resolve": {
    method: "POST",
    path: "/counter/members/resolve",
    module: "counter",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 200,
  },
  /** Lead or admin only, at their store. Marks "cédula vista": verification level 1. */
  "counter.idSeen": {
    method: "POST",
    path: "/counter/members/id-seen",
    module: "counter",
    access: "staff",
    roles: LEADS,
    store: true,
    status: 200,
  },
  /**
   * Lead or admin only, at their store (schema 11). Identity verified in person with the physical
   * cédula: verification level 2, without biometrics. Same flag as the provider's path.
   */
  "counter.identityInPerson": {
    method: "POST",
    path: "/counter/members/identity-in-person",
    module: "counter",
    access: "staff",
    roles: LEADS,
    store: true,
    status: 200,
    flag: "identity_verification",
  },
  /** Cashier, lead or admin, at their store. Registers a receipt; the server computes cerezas and the stamp. */
  "counter.registerPurchase": {
    method: "POST",
    path: "/counter/purchases",
    module: "counter",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 201,
    idempotent: true,
    flag: "earn_counter",
  },
  /** Cashier (own entry, 15 minutes), lead (own store, same business day) or admin. A reason is mandatory. */
  "counter.reversePurchase": {
    method: "POST",
    path: "/counter/purchases/:id/reverse",
    module: "counter",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 200,
  },
  /** Cashier, lead or admin, at their store. Hands over the reward the member is holding. */
  "counter.consumeRedemption": {
    method: "POST",
    path: "/counter/redemptions/consume",
    module: "counter",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 200,
    flag: "redeem",
  },
  "counter.today": {
    method: "GET",
    path: "/counter/today",
    module: "counter",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 200,
  },
  /** Cashier, lead or admin, at their store. Name (two words) or exact email; at most five rows. Audited; no per-person cap. */
  "counter.search": {
    method: "POST",
    path: "/counter/members/search",
    module: "counter",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 200,
    flag: "counter_search",
  },
  /** Cashier, lead or admin, at their store. Starts and delivers a redemption with the presenceRef of a QR read for it. */
  "counter.redeem": {
    method: "POST",
    path: "/counter/redemptions",
    module: "counter",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 201,
    idempotent: true,
    flag: "counter_redeem",
  },
  /** Lead or admin, at their store, the same business day, not on their own hand-over. A reason is mandatory. */
  "counter.voidRedemption": {
    method: "POST",
    path: "/counter/redemptions/:id/void",
    module: "counter",
    access: "staff",
    roles: LEADS,
    store: true,
    status: 200,
  },

  /*
   * ---------- admin (all: admin only) ----------
   * Audited: every call that changes something, and every read that shows members or their
   * movements (search, profile, purchases, redemptions, audit, summary). The reference lists
   * (staff, invite codes, flags, stores, policies) are not: they show no member.
   */
  /** Admin. Search by name or exact cedula; the cedula travels in the body, never in the URL. */
  "admin.searchMembers": {
    method: "POST",
    path: "/admin/members/search",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. One member: movements, stamps, consents, purchases, redemptions. */
  "admin.getMember": {
    method: "GET",
    path: "/admin/members/:id",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. Manual cerezas adjustment with a mandatory reason. */
  "admin.adjustMember": {
    method: "POST",
    path: "/admin/members/:id/adjustments",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 201,
    idempotent: true,
  },
  /** Admin. Suspend, restore or delete a member, with a reason; suspending and deleting close their sessions. */
  "admin.setMemberStatus": {
    method: "POST",
    path: "/admin/members/:id/status",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. Marks a test account or the control group. */
  "admin.updateMember": {
    method: "PATCH",
    path: "/admin/members/:id",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. Purchases with filters. */
  "admin.listPurchases": {
    method: "GET",
    path: "/admin/purchases",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. Reverse any purchase at any time, with a reason. */
  "admin.reversePurchase": {
    method: "POST",
    path: "/admin/purchases/:id/reverse",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. Redemptions with filters. */
  "admin.listRedemptions": {
    method: "GET",
    path: "/admin/redemptions",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. */
  "admin.listStaff": { method: "GET", path: "/admin/staff", module: "admin", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. Creates a cashier, lead or admin and returns a one-time setup code (never a password). */
  "admin.createStaff": {
    method: "POST",
    path: "/admin/staff",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 201,
  },
  /** Admin. Role, stores, active. */
  "admin.updateStaff": {
    method: "PATCH",
    path: "/admin/staff/:id",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. New one-time setup code for a person who lost their password; closes their sessions. */
  "admin.issueStaffSetupCode": {
    method: "POST",
    path: "/admin/staff/:id/setup-code",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 201,
  },
  /** Admin. */
  "admin.listInviteCodes": {
    method: "GET",
    path: "/admin/invite-codes",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. */
  "admin.createInviteCode": {
    method: "POST",
    path: "/admin/invite-codes",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 201,
  },
  /** Admin. */
  "admin.updateInviteCode": {
    method: "PATCH",
    path: "/admin/invite-codes/:id",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. */
  "admin.listFlags": { method: "GET", path: "/admin/flags", module: "admin", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. Switches a feature, or maintenance, on or off. Works during maintenance. */
  "admin.setFlag": {
    method: "PUT",
    path: "/admin/flags/:key",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
    duringMaintenance: true,
  },
  /** Admin. Every store, active or not. */
  "admin.listStores": {
    method: "GET",
    path: "/admin/stores",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. */
  "admin.createStore": {
    method: "POST",
    path: "/admin/stores",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 201,
  },
  /** Admin. */
  "admin.updateStore": {
    method: "PATCH",
    path: "/admin/stores/:id",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. Every policy version. */
  "admin.listPolicies": {
    method: "GET",
    path: "/admin/policies",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. Publishes a new policy version; versions are never edited. */
  "admin.publishPolicy": {
    method: "POST",
    path: "/admin/policies",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 201,
  },
  /** Admin. Who did what. */
  "admin.listAudit": { method: "GET", path: "/admin/audit", module: "admin", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. Sign-ups, identified purchases, cerezas and redemptions, by day and by store. */
  "admin.summary": {
    method: "GET",
    path: "/admin/summary",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. The dashboard's first screen: totals, fidelity, active rates, by day and by store. Names nobody. */
  "admin.overview": { method: "GET", path: "/admin/analytics/overview", module: "admin", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. Fidelity, recency, frequency, durations, cohorts. Names nobody. */
  "admin.loyalty": { method: "GET", path: "/admin/analytics/loyalty", module: "admin", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. Cerezas issued and redeemed, rewards, balance bands, exposure, reconciliation. Names nobody. */
  "admin.points": { method: "GET", path: "/admin/analytics/points", module: "admin", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. Levels, verification, home stores, funnel, coverage and the suppressed demographics. Names nobody. */
  "admin.composition": { method: "GET", path: "/admin/analytics/members", module: "admin", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. Per staff member, with the flags to look at. Names people: audited. */
  "admin.operations": { method: "GET", path: "/admin/analytics/operations", module: "admin", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. The whole member list with filters and sorts. POST: a name, a cedula or an email never travels in a URL. Audited. */
  "admin.listMembers": { method: "POST", path: "/admin/members/list", module: "admin", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. The same list as CSV inside JSON, at most 5.000 rows, with a reason. Audited. */
  "admin.exportMembers": { method: "POST", path: "/admin/members/export", module: "admin", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. Voids any delivered redemption, any store, any time, with a reason. */
  "admin.voidRedemption": {
    method: "POST",
    path: "/admin/redemptions/:id/void",
    module: "admin",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. What each reward is worth in pesos (menu price and cost). */
  "admin.listRewardValues": { method: "GET", path: "/admin/rewards", module: "admin", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. A new value for one reward (a new row, never an update), with a reason. */
  "admin.setRewardValue": { method: "PUT", path: "/admin/rewards/:id", module: "admin", access: "staff", roles: ADMIN, status: 200 },

  /* ---------- campaigns (admin side; the member side rides on /me/home and /me/events) ---------- */
  /** Admin. Every campaign with its numbers. */
  "campaigns.list": {
    method: "GET",
    path: "/admin/campaigns",
    module: "campaigns",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. Creates a draft. */
  "campaigns.create": {
    method: "POST",
    path: "/admin/campaigns",
    module: "campaigns",
    access: "staff",
    roles: ADMIN,
    status: 201,
  },
  /** Admin. */
  "campaigns.get": {
    method: "GET",
    path: "/admin/campaigns/:id",
    module: "campaigns",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. Edits content, audience, dates or cap. */
  "campaigns.update": {
    method: "PATCH",
    path: "/admin/campaigns/:id",
    module: "campaigns",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },
  /** Admin. Activate, pause or end. */
  "campaigns.setStatus": {
    method: "POST",
    path: "/admin/campaigns/:id/status",
    module: "campaigns",
    access: "staff",
    roles: ADMIN,
    status: 200,
  },

  /* ---------- orders from the menu, and the comandas board (schema 4) ---------- */
  /** The signed-in member. Sends an order to a pilot store; never moves cerezas. At most `ORDER_MAX_OPEN_PER_MEMBER` open. */
  "orders.create": {
    method: "POST",
    path: "/me/orders",
    module: "orders",
    access: "member",
    status: 201,
    idempotent: true,
    flag: "table_order",
  },
  /** The signed-in member. Their open orders and those closed in the last hours, to follow their status. No flag: an open order stays visible. */
  "orders.mine": { method: "GET", path: "/me/orders", module: "orders", access: "member", status: 200 },
  /** Schema 21: the member calls off their own order while the bar has not accepted it. Accepted: `409 conflict` with `details.orderAccepted`. No flag: an open order can always be called off. */
  "orders.cancelMine": { method: "POST", path: "/me/orders/:id/cancel", module: "orders", access: "member", status: 200 },
  /** Schema 18. The signed-in member, their own order sent with `payment: "card"`: starts the card payment on the provider's page. */
  "orders.pay": { method: "POST", path: "/me/orders/:id/pay", module: "orders", access: "member", status: 200, flag: "payments" },
  /** Schema 18. The signed-in member, their own order. Asks the provider again while the payment is pending, then answers the order. */
  "orders.payment": { method: "GET", path: "/me/orders/:id/payment", module: "orders", access: "member", status: 200, flag: "payments" },
  /** Development only, with the sandbox provider: the member decides what «the bank» answers. */
  "orders.paySandbox": { method: "POST", path: "/me/orders/:id/pay/sandbox", module: "orders", access: "member", status: 200, flag: "payments" },
  /** Cashier, lead or admin, at their store. The board: open orders and what closed today (or this week), and the store's printer. */
  "orders.board": {
    method: "GET",
    path: "/orders/board",
    module: "orders",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 200,
  },
  /** Cashier, lead or admin, at their store. Hands the order over. Delivering twice is harmless. */
  /** Schema 21: cashier, lead or admin at their store press «Empezar»: the member reads «En preparación». */
  "orders.accept": {
    method: "POST",
    path: "/orders/:id/accept",
    module: "orders",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 200,
  },
  "orders.deliver": {
    method: "POST",
    path: "/orders/:id/deliver",
    module: "orders",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 200,
  },
  /** Cashier, lead or admin, at their store. A delivered order goes back to the new ones («Devolver»). */
  "orders.giveBack": {
    method: "POST",
    path: "/orders/:id/return",
    module: "orders",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 200,
  },
  /** Cashier, lead or admin, at their store. Calls an open order off, with a reason. Cancelling twice is harmless. */
  "orders.cancel": {
    method: "POST",
    path: "/orders/:id/cancel",
    module: "orders",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 200,
  },
  /** Cashier, lead or admin, at their store. Claims or records a printed ticket, so two devices do not print it twice. */
  "orders.print": {
    method: "POST",
    path: "/orders/:id/print",
    module: "orders",
    access: "staff",
    roles: COUNTER,
    store: true,
    status: 200,
  },
  /** Lead or admin, at their store. The address and the paper of the bar's Epson. */
  "orders.setPrinter": {
    method: "PUT",
    path: "/orders/printer",
    module: "orders",
    access: "staff",
    roles: LEADS,
    store: true,
    status: 200,
  },

  /* ---------- «¿Cómo estuvo?» (schema 6) ---------- */
  /** The signed-in member. The newest delivered order or registered purchase they may still rate, or null. */
  "feedback.due": { method: "GET", path: "/me/feedback/due", module: "feedback", access: "member", status: 200, flag: "feedback" },
  /** The signed-in member. Rates a visit (1–5, optional comment) or skips it (`rating: null`). Append-only, once per visit. */
  "feedback.create": { method: "POST", path: "/me/feedback", module: "feedback", access: "member", status: 201, flag: "feedback" },
  /** Schema 17. The signed-in member: stars (and a word) for a product of the menu. */
  "feedback.rateProduct": { method: "POST", path: "/me/product-ratings", module: "feedback", access: "member", status: 201, flag: "feedback" },
  /** Schema 17. The signed-in member: their newest rating of each product. */
  "feedback.myProductRatings": { method: "GET", path: "/me/product-ratings", module: "feedback", access: "member", status: 200, flag: "feedback" },

  /* ---------- «Reservas» (schema 17) ---------- */
  /** The signed-in member. Holds a table at a house, now, for a few people. */
  "bookings.create": { method: "POST", path: "/me/bookings", module: "bookings", access: "member", status: 201, flag: "bookings" },
  /** The signed-in member. Their open booking and those of the last hours. */
  "bookings.mine": { method: "GET", path: "/me/bookings", module: "bookings", access: "member", status: 200, flag: "bookings" },
  /** The signed-in member. Gives the table back. Cancelling twice is harmless. */
  "bookings.cancel": { method: "DELETE", path: "/me/bookings/:id", module: "bookings", access: "member", status: 200, flag: "bookings" },
  /** Cashier, lead or admin, at their store. The bookings of the business day. */
  "bookings.board": { method: "GET", path: "/bookings/board", module: "bookings", access: "staff", roles: COUNTER, store: true, status: 200 },
  /** Lead or admin, at their store. The store's feedback alerts (open first). */
  "feedback.storeAlerts": {
    method: "GET",
    path: "/feedback/alerts",
    module: "feedback",
    access: "staff",
    roles: LEADS,
    store: true,
    status: 200,
  },
  /** Lead or admin, at their store. «Marcar atendido». Doing it twice answers the alert as it is. */
  "feedback.attendStoreAlert": {
    method: "POST",
    path: "/feedback/alerts/:id/attend",
    module: "feedback",
    access: "staff",
    roles: LEADS,
    store: true,
    status: 200,
  },

  /* ---------- Insights and the AI layer (schema 6, admin only) ---------- */
  /** Admin. Most ordered, viewed and searched lines, sentiment over time and by store, topics, alerts, AI usage. Names nobody. */
  "insights.get": { method: "GET", path: "/admin/insights", module: "insights", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. Every store's feedback alerts. */
  "insights.alerts": { method: "GET", path: "/admin/feedback/alerts", module: "insights", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. «Marcar atendido», any store. */
  "insights.attendAlert": { method: "POST", path: "/admin/feedback/alerts/:id/attend", module: "insights", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. «Recalcular ahora»: refreshes one member's AI profile with one direct call, for testing. */
  "insights.refreshMember": { method: "POST", path: "/admin/members/:id/ai-profile", module: "insights", access: "staff", roles: ADMIN, status: 200 },

  /* ---------- Tarjetas: Café, Plata, Oro, Negra (schema 7) ---------- */
  /** The signed-in member. Their card, the table of cards and what each gives (secret perks of cards not reached come locked). */
  "tiers.mine": { method: "GET", path: "/me/tier", module: "tiers", access: "member", status: 200 },
  /** Admin. The rules in force (thresholds, multipliers, perks) and the versions before. */
  "tiers.config": { method: "GET", path: "/admin/tiers", module: "tiers", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. A new version of the rules (never an update), audited. Thresholds strictly increasing. */
  "tiers.setConfig": { method: "PUT", path: "/admin/tiers", module: "tiers", access: "staff", roles: ADMIN, status: 200 },
  /** Admin. Members by card, «Cerca de subir» and «En riesgo de bajar». Names members: audited. */
  "tiers.overview": { method: "GET", path: "/admin/tiers/overview", module: "tiers", access: "staff", roles: ADMIN, status: 200 },
} as const satisfies Record<string, RouteDef>;

export type RouteId = keyof typeof ROUTES;

type IdParam = { id: Uuid };
type None = undefined;

/** Params, query, body and success body of every route in `ROUTES`. `undefined` means none. */
export interface Endpoints {
  "config.get": { params: None; query: None; body: None; response: ConfigResponse };

  "auth.signup": { params: None; query: None; body: SignupRequest; response: MemberSessionResponse };
  "auth.codeRequest": { params: None; query: None; body: LoginCodeRequest; response: LoginCodeResponse };
  "auth.codeLogin": { params: None; query: None; body: LoginWithCodeRequest; response: LoginWithCodeResponse };
  "auth.logout": { params: None; query: None; body: None; response: None };

  "me.get": { params: None; query: None; body: None; response: MemberSessionResponse };
  "me.update": { params: None; query: None; body: UpdateMeRequest; response: MemberSessionResponse };
  "me.setConsent": {
    /** Schema 11: also `biometrics`, to withdraw it (it is granted only by `identity.start`). */
    params: { purpose: OptionalConsentPurpose | IdentityConsentPurpose };
    query: None;
    body: SetConsentRequest;
    response: MemberSessionResponse;
  };
  "me.reauthCodeRequest": { params: None; query: None; body: ReauthCodeRequest; response: LoginCodeResponse };
  "me.reauth": { params: None; query: None; body: ReauthRequest; response: None };
  "me.phoneCodeRequest": { params: None; query: None; body: PhoneCodeRequest; response: LoginCodeResponse };
  "me.emailCodeRequest": { params: None; query: None; body: EmailCodeRequest; response: LoginCodeResponse };
  "me.addContact": { params: None; query: None; body: AddContactRequest; response: AddContactResponse };
  "me.removeContact": { params: IdParam; query: None; body: None; response: None };
  "me.counterToken": { params: None; query: None; body: None; response: CounterTokenResponse };
  "me.home": { params: None; query: HomeQuery; body: None; response: HomeDocument };
  "me.ledger": { params: None; query: PageQuery; body: None; response: Page<LedgerEntryView> };
  "me.createRedemption": {
    params: None;
    query: None;
    body: CreateRedemptionRequest;
    response: CreateRedemptionResponse;
  };
  "me.cancelRedemption": { params: IdParam; query: None; body: None; response: CreateRedemptionResponse };
  "me.setTasteAnswers": { params: None; query: None; body: SetTasteAnswersRequest; response: TasteAnswersResponse };
  "me.export": { params: None; query: None; body: None; response: MemberExport };
  "me.usuals": { params: None; query: None; body: None; response: UsualsResponse };
  "wallet.get": { params: None; query: None; body: None; response: WalletResponse };
  "wallet.pseBanks": { params: None; query: None; body: None; response: PseBanksResponse };
  "wallet.createTopup": { params: None; query: None; body: CreateTopupRequest; response: CreateTopupResponse };
  "wallet.topup": { params: IdParam; query: None; body: None; response: TopupResponse };
  "wallet.sandboxDecide": { params: IdParam; query: None; body: SandboxDecisionRequest; response: TopupResponse };
  "wallet.webhook": { params: { provider: string }; query: None; body: unknown; response: PaymentWebhookResponse };
  "identity.get": { params: None; query: None; body: None; response: IdentityResponse };
  "identity.start": { params: None; query: None; body: StartIdentityRequest; response: StartIdentityResponse };
  "identity.session": { params: IdParam; query: None; body: None; response: IdentitySessionResponse };
  "identity.sandboxDecide": { params: IdParam; query: None; body: IdentitySandboxRequest; response: IdentitySessionResponse };
  "identity.webhook": { params: { provider: string }; query: None; body: unknown; response: IdentityWebhookResponse };
  "passes.get": { params: None; query: None; body: None; response: PassesResponse };
  "passes.apple": { params: None; query: None; body: None; response: unknown };
  "passes.google": { params: None; query: None; body: None; response: GoogleSaveResponse };
  "passes.appleRegister": { params: ApplePassDeviceParams; query: None; body: ApplePassRegistrationRequest; response: None };
  "passes.appleUnregister": { params: ApplePassDeviceParams; query: None; body: None; response: None };
  "passes.appleSerials": { params: { deviceId: string; passTypeId: string }; query: { passesUpdatedSince?: string }; body: None; response: ApplePassSerialsResponse };
  "passes.appleLatest": { params: { passTypeId: string; serial: string }; query: None; body: None; response: unknown };
  "passes.appleLog": { params: None; query: None; body: ApplePassLogRequest; response: None };
  "passes.hero": { params: { version: string; name: string }; query: None; body: None; response: unknown };
  "push.register": { params: None; query: None; body: RegisterPushDeviceRequest; response: RegisterPushDeviceResponse };
  "push.unregister": { params: None; query: None; body: UnregisterPushDeviceRequest; response: UnregisterPushDeviceResponse };
  "me.setProfileDetails": { params: None; query: None; body: SetProfileDetailsRequest; response: MemberSessionResponse };
  "events.ingest": { params: None; query: None; body: EventsRequest; response: EventsResponse };

  "staff.login": { params: None; query: None; body: StaffLoginRequest; response: StaffSessionResponse };
  "staff.logout": { params: None; query: None; body: None; response: None };
  "staff.password": { params: None; query: None; body: StaffPasswordRequest; response: StaffSessionResponse };
  "staff.me": { params: None; query: None; body: None; response: StaffSessionResponse };
  "staff.setStore": { params: None; query: None; body: SetStaffStoreRequest; response: StaffSessionResponse };

  "counter.resolve": { params: None; query: None; body: ResolveMemberRequest; response: ResolveMemberResponse };
  "counter.idSeen": { params: None; query: None; body: IdSeenRequest; response: CounterMemberResponse };
  "counter.identityInPerson": { params: None; query: None; body: IdentityInPersonRequest; response: CounterMemberResponse };
  "counter.registerPurchase": {
    params: None;
    query: None;
    body: RegisterPurchaseRequest;
    response: RegisterPurchaseResponse;
  };
  "counter.reversePurchase": { params: IdParam; query: None; body: ReversePurchaseRequest; response: PurchaseResponse };
  "counter.consumeRedemption": {
    params: None;
    query: None;
    body: ConsumeRedemptionRequest;
    response: ConsumeRedemptionResponse;
  };
  "counter.today": { params: None; query: CounterTodayQuery; body: None; response: CounterTodayResponse };
  "counter.search": { params: None; query: None; body: CounterSearchRequest; response: CounterSearchResponse };
  "counter.redeem": { params: None; query: None; body: CounterRedeemRequest; response: CounterRedeemResponse };
  "counter.voidRedemption": { params: IdParam; query: None; body: VoidRedemptionRequest; response: CounterVoidResponse };

  "admin.searchMembers": {
    params: None;
    query: None;
    body: AdminMemberSearchRequest;
    response: AdminMemberSearchResponse;
  };
  "admin.getMember": { params: IdParam; query: None; body: None; response: AdminMemberProfile };
  "admin.adjustMember": { params: IdParam; query: None; body: AdjustCerezasRequest; response: AdjustCerezasResponse };
  "admin.setMemberStatus": { params: IdParam; query: None; body: SetMemberStatusRequest; response: AdminMemberResponse };
  "admin.updateMember": { params: IdParam; query: None; body: UpdateMemberFlagsRequest; response: AdminMemberResponse };
  "admin.listPurchases": { params: None; query: AdminPurchasesQuery; body: None; response: Page<PurchaseView> };
  "admin.reversePurchase": { params: IdParam; query: None; body: ReversePurchaseRequest; response: PurchaseResponse };
  "admin.listRedemptions": {
    params: None;
    query: AdminRedemptionsQuery;
    body: None;
    response: Page<AdminRedemptionRow>;
  };
  "admin.listStaff": { params: None; query: None; body: None; response: { items: AdminStaffRow[] } };
  "admin.createStaff": { params: None; query: None; body: CreateStaffRequest; response: StaffSetupCodeResponse };
  "admin.updateStaff": { params: IdParam; query: None; body: UpdateStaffRequest; response: AdminStaffResponse };
  "admin.issueStaffSetupCode": { params: IdParam; query: None; body: None; response: StaffSetupCodeResponse };
  "admin.listInviteCodes": { params: None; query: None; body: None; response: { items: InviteCodeView[] } };
  "admin.createInviteCode": { params: None; query: None; body: CreateInviteCodeRequest; response: InviteCodeResponse };
  "admin.updateInviteCode": {
    params: IdParam;
    query: None;
    body: UpdateInviteCodeRequest;
    response: InviteCodeResponse;
  };
  "admin.listFlags": { params: None; query: None; body: None; response: { items: FlagRow[] } };
  "admin.setFlag": { params: { key: FlagKey }; query: None; body: SetFlagRequest; response: FlagResponse };
  "admin.listStores": { params: None; query: None; body: None; response: { items: AdminStoreRow[] } };
  "admin.createStore": { params: None; query: None; body: CreateStoreRequest; response: AdminStoreResponse };
  "admin.updateStore": { params: { id: string }; query: None; body: UpdateStoreRequest; response: AdminStoreResponse };
  "admin.listPolicies": { params: None; query: None; body: None; response: { items: PolicyView[] } };
  "admin.publishPolicy": { params: None; query: None; body: PublishPolicyRequest; response: PolicyResponse };
  "admin.listAudit": { params: None; query: AdminAuditQuery; body: None; response: Page<AuditRow> };
  "admin.summary": { params: None; query: AdminSummaryQuery; body: None; response: AdminSummaryResponse };
  "admin.overview": { params: None; query: AnalyticsRangeQuery; body: None; response: AdminOverviewResponse };
  "admin.loyalty": { params: None; query: AnalyticsAsOfQuery; body: None; response: AdminLoyaltyResponse };
  "admin.points": { params: None; query: AnalyticsRangeQuery; body: None; response: AdminPointsResponse };
  "admin.composition": { params: None; query: AnalyticsAsOfQuery; body: None; response: AdminCompositionResponse };
  "admin.operations": { params: None; query: AnalyticsRangeQuery; body: None; response: AdminOperationsResponse };
  "admin.listMembers": { params: None; query: None; body: AdminMemberListRequest; response: AdminMemberListResponse };
  "admin.exportMembers": { params: None; query: None; body: AdminMemberExportRequest; response: AdminMemberExportResponse };
  "admin.voidRedemption": { params: IdParam; query: None; body: VoidRedemptionRequest; response: { redemption: AdminRedemptionRow } };
  "admin.listRewardValues": { params: None; query: None; body: None; response: { items: RewardValueRow[] } };
  "admin.setRewardValue": { params: { id: RewardId }; query: None; body: SetRewardValueRequest; response: { reward: RewardValueRow } };

  "campaigns.list": { params: None; query: None; body: None; response: { items: CampaignView[] } };
  "campaigns.create": { params: None; query: None; body: CampaignInput; response: CampaignResponse };
  "campaigns.get": { params: IdParam; query: None; body: None; response: CampaignResponse };
  "campaigns.update": { params: IdParam; query: None; body: Partial<CampaignInput>; response: CampaignResponse };
  "campaigns.setStatus": { params: IdParam; query: None; body: SetCampaignStatusRequest; response: CampaignResponse };

  "orders.create": { params: None; query: None; body: CreateOrderRequest; response: OrderResponse };
  "orders.mine": { params: None; query: None; body: None; response: MemberOrdersResponse };
  "orders.cancelMine": { params: IdParam; query: None; body: None; response: OrderResponse };
  "orders.accept": { params: IdParam; query: None; body: None; response: BoardOrderResponse };
  "orders.board": { params: None; query: OrdersBoardQuery; body: None; response: OrdersBoardResponse };
  "orders.deliver": { params: IdParam; query: None; body: None; response: BoardOrderResponse };
  "orders.giveBack": { params: IdParam; query: None; body: None; response: BoardOrderResponse };
  "orders.cancel": { params: IdParam; query: None; body: CancelOrderRequest; response: BoardOrderResponse };
  "orders.print": { params: IdParam; query: None; body: PrintOrderRequest; response: PrintOrderResponse };
  "orders.setPrinter": { params: None; query: None; body: SetStorePrinterRequest; response: StorePrinterResponse };
  "orders.pay": { params: IdParam; query: None; body: None; response: PayOrderResponse };
  "orders.payment": { params: IdParam; query: None; body: None; response: OrderResponse };
  "orders.paySandbox": { params: IdParam; query: None; body: OrderPaymentSandboxRequest; response: OrderResponse };

  "feedback.due": { params: None; query: None; body: None; response: FeedbackDueResponse };
  "feedback.create": { params: None; query: None; body: CreateFeedbackRequest; response: FeedbackResponse };
  "feedback.storeAlerts": { params: None; query: FeedbackAlertsQuery; body: None; response: FeedbackAlertsResponse };
  "feedback.attendStoreAlert": { params: IdParam; query: None; body: None; response: FeedbackAlertResponse };
  "feedback.rateProduct": { params: None; query: None; body: RateProductRequest; response: ProductRatingResponse };
  "feedback.myProductRatings": { params: None; query: None; body: None; response: MyProductRatingsResponse };
  "bookings.create": { params: None; query: None; body: CreateBookingRequest; response: BookingResponse };
  "bookings.mine": { params: None; query: None; body: None; response: MemberBookingsResponse };
  "bookings.cancel": { params: IdParam; query: None; body: None; response: BookingResponse };
  "bookings.board": { params: None; query: None; body: None; response: BookingsBoardResponse };

  "insights.get": { params: None; query: AnalyticsRangeQuery; body: None; response: AdminInsightsResponse };
  "insights.alerts": { params: None; query: FeedbackAlertsQuery; body: None; response: FeedbackAlertsResponse };
  "insights.attendAlert": { params: IdParam; query: None; body: None; response: FeedbackAlertResponse };
  "insights.refreshMember": { params: IdParam; query: None; body: None; response: AdminAiRefreshResponse };

  "tiers.mine": { params: None; query: None; body: None; response: MeTierResponse };
  "tiers.config": { params: None; query: None; body: None; response: AdminTierConfigResponse };
  "tiers.setConfig": { params: None; query: None; body: SetTierConfigRequest; response: AdminTierConfigResponse };
  "tiers.overview": { params: None; query: None; body: None; response: AdminTierOverviewResponse };
}

/** Compile-time proof that `Endpoints` and `ROUTES` name exactly the same routes. */
type SameKeys<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : never) : never;
export type RoutesAndEndpointsMatch = SameKeys<Endpoints, typeof ROUTES>;
export const ROUTES_AND_ENDPOINTS_MATCH: RoutesAndEndpointsMatch = true;

export type ParamsOf<K extends RouteId> = Endpoints[K]["params"];
export type QueryOf<K extends RouteId> = Endpoints[K]["query"];
export type BodyOf<K extends RouteId> = Endpoints[K]["body"];
export type ResponseOf<K extends RouteId> = Endpoints[K]["response"];
