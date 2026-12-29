import type { ColumnType, Generated, Insertable, Selectable, Updateable } from "kysely";

import type {
  AnyConsentPurpose,
  AuditActorType,
  CampaignAudience,
  CampaignContent,
  CampaignStatus,
  CampaignSurface,
  ConsentSource,
  ContactKind,
  FeedbackAlertReason,
  FeedbackSentiment,
  BookingKind,
  BookingStatus,
  FeedbackSubject,
  FeedbackUrgency,
  Gender,
  IdentifiedBy,
  IdentityReason,
  LedgerKind,
  LedgerLabelArgs,
  Locale,
  MemberEventType,
  MemberStatus,
  OrderCancelReason,
  OrderMode,
  OrderPayment,
  OrderPaymentStatus,
  OrderStatus,
  PrinterPaper,
  PurchaseStatus,
  RedemptionOrigin,
  RedemptionStatus,
  RedemptionVoidReason,
  ReversalReason,
  ScanInput,
  StaffRole,
  TasteQuestion,
  VerificationLevel,
  LoginCodeChannel,
} from "@/src/contract/api";
import type { RewardId, StampFamily, Tier, TierPerk } from "@/src/data/rules";

/**
 * The database as Kysely sees it: one interface per table and view of migrations 0001 to 0015.
 * Hand-written on purpose (one migration, no generator in the build). When a migration
 * adds or changes a column, this file changes in the same commit.
 *
 * How PostgreSQL types arrive (see `client.ts` for the two parsers that are overridden):
 *   timestamptz -> Date        date -> "YYYY-MM-DD" string       bytea -> Buffer
 *   integer -> number          bigint -> string (ids of the books; cast counts with ::int)
 *   jsonb -> parsed value
 */

type Timestamp = ColumnType<Date, Date | string, Date | string>;
type CreatedAt = ColumnType<Date, Date | string | undefined, never>;
type UpdatedAt = ColumnType<Date, Date | string | undefined, Date | string>;
/** bigint identity: read as a decimal string, never written. */
type BigIntId = ColumnType<string, never, never>;
type Json<T> = ColumnType<T, T | string, T | string>;
/** jsonb and timestamptz columns that have a default: optional on insert. */
type JsonDefault<T> = ColumnType<T, T | string | undefined, T | string>;
type TimestampDefault = ColumnType<Date, Date | string | undefined, Date | string>;

export interface StoresTable {
  id: string;
  name: string;
  city: Generated<string>;
  market: Generated<string>;
  timezone: Generated<string>;
  pilot: Generated<boolean>;
  active: Generated<boolean>;
  sort_order: Generated<number>;
  odoo_pos_config_id: number | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
  /** 0004. The bar's Epson on the shop network, and its paper; set from the comandas board. */
  printer_ip: ColumnType<string | null, string | null | undefined, string | null>;
  printer_paper: Generated<PrinterPaper>;
  printer_updated_at: ColumnType<Date | null, Date | string | null | undefined, Date | string | null>;
  printer_updated_by: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface PoliciesTable {
  version: string;
  data_policy_url: string;
  terms_url: string;
  effective_from: Timestamp;
  created_at: CreatedAt;
}

export interface StaffUsersTable {
  id: Generated<string>;
  username: string;
  name: string;
  role: StaffRole;
  password_hash: string | null;
  must_change_password: Generated<boolean>;
  setup_code_hash: Buffer | null;
  setup_code_expires_at: Timestamp | null;
  setup_code_attempts: Generated<number>;
  cedula_hmac: Buffer | null;
  active: Generated<boolean>;
  created_by: string | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
  password_changed_at: Timestamp | null;
  last_login_at: Timestamp | null;
  deactivated_at: Timestamp | null;
}

export interface StaffStoresTable {
  staff_id: string;
  store_id: string;
}

export interface FeatureFlagsTable {
  key: string;
  enabled: boolean;
  updated_by: string | null;
  updated_at: UpdatedAt;
}

export interface InviteCodesTable {
  id: Generated<string>;
  code: string;
  label: string;
  max_uses: number;
  uses: Generated<number>;
  expires_at: Timestamp | null;
  active: Generated<boolean>;
  store_id: string | null;
  created_by: string | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface MembersTable {
  id: Generated<string>;
  market: Generated<string>;
  status: Generated<MemberStatus>;
  name: string | null;
  /** Null since 0016: an account whose door is its phone, until the cedula is added for the higher levels. */
  cedula_hmac: Buffer | null;
  cedula_last4: string | null;
  /** Null since 0016: the member signs in with a code to their phone (`login_codes`). */
  password_hash: string | null;
  password_changed_at: TimestampDefault;
  /** Read-only for the API: only a `cereza_ledger` row moves it (see `domain/ledger.ts`). */
  cerezas: ColumnType<number, never, never>;
  verification_level: Generated<VerificationLevel>;
  id_seen_at: Timestamp | null;
  id_seen_by: string | null;
  id_seen_store_id: string | null;
  control_group: Generated<boolean>;
  is_test: Generated<boolean>;
  visits: Generated<number>;
  last_purchase_at: Timestamp | null;
  home_store_id: string | null;
  locale: Generated<Locale>;
  invite_code_id: string | null;
  redemptions_frozen_until: Timestamp | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
  deleted_at: Timestamp | null;
  /** 0002. Generated by the database: `' ' || lbt_fold(name)`. Read it, never write it. */
  name_folded: ColumnType<string | null, never, never>;
  /** 0002. Optional details, behind the flag `profile_details` and the `demographics` consent. Null on a deleted account. */
  gender: Gender | null;
  birth_year: number | null;
  /** 0002. Answered or dismissed once: the app stops asking. */
  demographics_asked_at: Timestamp | null;
  /** 0003. Cerezas owed after a reversal came up short. Read-only like `cerezas`: only a ledger row moves it. */
  debt: ColumnType<number, never, never>;
  /** 0009. The wallet in pesos; only a `wallet_ledger` row moves it. */
  wallet_balance_cop: ColumnType<number, never, never>;
  /** 0011. When verification level 2 was reached, and how. Both null below level 2 (or for a level 2 older than 0011). */
  identity_verified_at: Timestamp | null;
  identity_verified_via: IdentityVerifiedVia | null;
}

export interface MemberContactsTable {
  id: Generated<string>;
  member_id: string;
  kind: ContactKind;
  value: string;
  verified_at: Timestamp | null;
  created_at: CreatedAt;
  removed_at: Timestamp | null;
}

export interface SessionsTable {
  id: Generated<string>;
  token_hash: Buffer;
  subject_type: "member" | "staff";
  member_id: string | null;
  staff_id: string | null;
  store_id: string | null;
  created_at: CreatedAt;
  last_seen_at: TimestampDefault;
  idle_expires_at: Timestamp;
  absolute_expires_at: Timestamp;
  revoked_at: Timestamp | null;
  revoked_reason: string | null;
  ip_prefix: string | null;
  user_agent: string | null;
  /** 0020: when a code to the mobile on file re-confirmed this session (`POST /me/reauth`). */
  reauthenticated_at: Timestamp | null;
}

export interface PasswordResetsTable {
  id: Generated<string>;
  member_id: string;
  code_hash: Buffer;
  issued_by: string;
  store_id: string | null;
  /** Until 29-Dec: the three ticks of the lead who issued the code. History only. */
  checks: Json<{ originalDocument: boolean; photoMatches: boolean; nameMatches: boolean }>;
  attempts: Generated<number>;
  created_at: CreatedAt;
  expires_at: Timestamp;
  used_at: Timestamp | null;
  cancelled_at: Timestamp | null;
}

/** 0016: a sign-in code sent to a member's phone. One open per member; updated in place. */
export interface LoginCodesTable {
  id: Generated<string>;
  member_id: string;
  contact_id: string;
  code_hash: Buffer;
  channel: LoginCodeChannel;
  attempts: Generated<number>;
  created_at: CreatedAt;
  expires_at: Timestamp;
  used_at: Timestamp | null;
  cancelled_at: Timestamp | null;
  ip_prefix: string | null;
}

/**
 * 0019: a request for a sign-in code (Twilio Verify); 0022: to a mobile or to an email. The address
 * as a keyed hash (`contactHmac`), the mobile's last four digits and country (null for an email);
 * counted, never deleted.
 */
export interface OtpRequestsTable {
  id: Generated<string>;
  kind: Generated<ContactKind>;
  contact_hmac: Buffer;
  contact_last4: string | null;
  country: string | null;
  purpose: OtpPurpose;
  channel: LoginCodeChannel;
  member_id: string | null;
  ip_prefix: string | null;
  created_at: CreatedAt;
  status: Generated<OtpRequestStatus>;
  verification_sid: string | null;
  sender_error_code: number | null;
}

export type OtpPurpose = "login" | "contact" | "reauth";
export type OtpRequestStatus = "pending" | "sent" | "failed";

/** 0019: the proof a sign-up carries that its phone just received a code. Hashed token, ten minutes, one use. */
export interface PhoneProofsTable {
  id: Generated<string>;
  phone_hmac: Buffer;
  token_hash: Buffer;
  created_at: CreatedAt;
  expires_at: Timestamp;
  used_at: Timestamp | null;
  member_id: string | null;
  ip_prefix: string | null;
}

export interface AuthThrottleTable {
  subject_hash: Buffer;
  kind: string;
  failures: Generated<number>;
  first_failure_at: TimestampDefault;
  last_failure_at: TimestampDefault;
  next_allowed_at: TimestampDefault;
}

export interface ConsentsTable {
  id: BigIntId;
  member_id: string;
  /** 0002 widened the check: `demographics` too. */
  purpose: AnyConsentPurpose;
  granted: boolean;
  policy_version: string;
  source: ConsentSource;
  session_id: string | null;
  ip_prefix: string | null;
  user_agent: string | null;
  created_at: CreatedAt;
  /** 0011. The version of the purpose's own text (`biometrics`: `IDENTITY_CONSENT_VERSION`); null for the rest. */
  text_version: ColumnType<string | null, string | null | undefined, never>;
}

/** View: the answer in force for each purpose. */
export interface MemberConsentsCurrentView {
  member_id: ColumnType<string, never, never>;
  purpose: ColumnType<AnyConsentPurpose, never, never>;
  granted: ColumnType<boolean, never, never>;
  policy_version: ColumnType<string, never, never>;
  source: ColumnType<ConsentSource, never, never>;
  created_at: ColumnType<Date, never, never>;
}

export interface PurchasesTable {
  id: Generated<string>;
  member_id: string;
  store_id: string;
  market: Generated<string>;
  /** `YYYY-MM-DD`, the store's local date. */
  business_date: string;
  receipt_raw: string;
  receipt_ref: string;
  amount_cop: number;
  grain_amount_cop: Generated<number>;
  paid_with: Generated<"register" | "balance">;
  source: Generated<"counter" | "odoo_pos" | "app_order">;
  identified_by: IdentifiedBy;
  status: Generated<PurchaseStatus>;
  cerezas_earned: Generated<number>;
  stamp_bonus: Generated<number>;
  stamps_earned: Generated<number>;
  staff_id: string;
  idempotency_key: string;
  rule_version: number;
  created_at: CreatedAt;
  reversed_at: Timestamp | null;
  reversed_by: string | null;
  reversal_reason: ReversalReason | null;
  reversal_note: string | null;
  cerezas_reversed: number | null;
  reversal_shortfall: number | null;
  odoo_order_ref: string | null;
  reconciled_at: Timestamp | null;
  /** 0003. Reversed with a shortfall: the receipt never earns again (unique index `purchases_receipt_uq`). */
  receipt_burnt: Generated<boolean>;
  /** 0007. The card held when it was registered (null before schema 7), and the bonus it paid. */
  tier: Tier | null;
  tier_bonus: Generated<number>;
}

export interface StampsTable {
  id: Generated<string>;
  member_id: string;
  family: StampFamily;
  stamp_key: string;
  label_args: JsonDefault<Record<string, string>>;
  store_id: string | null;
  purchase_id: string | null;
  earned_at: TimestampDefault;
  fresh_until: Timestamp;
  revoked_at: Timestamp | null;
  revoked_reason: string | null;
  rule_version: number;
}

export interface RedemptionsTable {
  id: Generated<string>;
  member_id: string;
  reward_id: RewardId;
  cost: number;
  status: Generated<RedemptionStatus>;
  idempotency_key: string;
  created_at: CreatedAt;
  expires_at: Timestamp;
  consumed_at: Timestamp | null;
  consumed_by: string | null;
  consumed_store_id: string | null;
  closed_at: Timestamp | null;
  rule_version: number;
  /** 0002. `counter`: started at the till with a presenceRef; born `consumed`. */
  initiated_by: Generated<RedemptionOrigin>;
  /** 0002. First 16 bytes of SHA-256 of the QR read at the till. Unique: one code, one reward. */
  presence_proof: Buffer | null;
  presence_input: ScanInput | null;
  /** 0002. Menu price and cost of the reward, copied when the cerezas left the balance. */
  value_cop: number | null;
  cost_cop: number | null;
  /** 0002. Set together, only on a consumed redemption. */
  voided_at: Timestamp | null;
  voided_by: string | null;
  void_reason: RedemptionVoidReason | null;
  void_note: string | null;
}

/** 0002. Append-only: what a reward is worth in pesos. The newest row per reward is in force. */
export interface RewardValuesTable {
  id: BigIntId;
  reward_id: ColumnType<RewardId, RewardId, never>;
  menu_price_cop: ColumnType<number, number, never>;
  cost_cop: ColumnType<number | null, number | null | undefined, never>;
  note: ColumnType<string | null, string | null | undefined, never>;
  /** Null: the seed of 0002, which nobody confirmed ("provisional"). */
  set_by: ColumnType<string | null, string | null | undefined, never>;
  created_at: CreatedAt;
}

/** 0002. View: the value in force for each reward. */
export interface RewardValuesCurrentView {
  reward_id: ColumnType<RewardId, never, never>;
  menu_price_cop: ColumnType<number, never, never>;
  cost_cop: ColumnType<number | null, never, never>;
  set_by: ColumnType<string | null, never, never>;
  created_at: ColumnType<Date, never, never>;
}

/**
 * 0002. View: one row per member and business date with at least one posted purchase, test
 * accounts left out. `amount_cop` is a bigint sum, so it arrives as a decimal string.
 */
export interface AnalyticsVisitDaysView {
  member_id: ColumnType<string, never, never>;
  business_date: ColumnType<string, never, never>;
  purchases: ColumnType<number, never, never>;
  amount_cop: ColumnType<string, never, never>;
  /** The store of the day's first purchase. */
  first_store_id: ColumnType<string, never, never>;
}

/** 0002. View: the same per store. */
export interface AnalyticsStoreVisitDaysView {
  member_id: ColumnType<string, never, never>;
  store_id: ColumnType<string, never, never>;
  business_date: ColumnType<string, never, never>;
  purchases: ColumnType<number, never, never>;
  amount_cop: ColumnType<string, never, never>;
}

export type LedgerSourceType =
  | "signup"
  | "purchase"
  | "stamp"
  | "redemption"
  | "adjustment"
  | "migration"
  | "expiry"
  /** 0003: a `debt_repayment`, whose source is the credit row (its id) it pays from. */
  | "ledger";

/** Append-only: insert through `postLedger` in `domain/ledger.ts`, never update or delete. */
export interface CerezaLedgerTable {
  id: BigIntId;
  member_id: ColumnType<string, string, never>;
  delta: ColumnType<number, number, never>;
  balance_after: ColumnType<number, number, never>;
  kind: ColumnType<LedgerKind, LedgerKind, never>;
  source_type: ColumnType<LedgerSourceType, LedgerSourceType, never>;
  source_id: ColumnType<string, string, never>;
  seq: ColumnType<number, number | undefined, never>;
  purchase_id: ColumnType<string | null, string | null | undefined, never>;
  redemption_id: ColumnType<string | null, string | null | undefined, never>;
  stamp_id: ColumnType<string | null, string | null | undefined, never>;
  store_id: ColumnType<string | null, string | null | undefined, never>;
  actor_type: ColumnType<AuditActorType, AuditActorType, never>;
  actor_id: ColumnType<string | null, string | null | undefined, never>;
  label_args: ColumnType<LedgerLabelArgs, LedgerLabelArgs | string | undefined, never>;
  note: ColumnType<string | null, string | null | undefined, never>;
  rule_version: ColumnType<number, number, never>;
  created_at: CreatedAt;
  /** 0003. What the row did to the member's debt, and the debt after it. */
  debt_delta: ColumnType<number, number | undefined, never>;
  debt_after: ColumnType<number, number | undefined, never>;
}

export interface CampaignsTable {
  id: Generated<string>;
  name: string;
  surface: CampaignSurface;
  status: Generated<CampaignStatus>;
  content: Json<{ es: CampaignContent; en?: CampaignContent }>;
  cta_route: string | null;
  image_key: string | null;
  audience: JsonDefault<CampaignAudience>;
  starts_at: Timestamp | null;
  ends_at: Timestamp | null;
  max_impressions_per_member: Generated<number>;
  priority: Generated<number>;
  excludes_control: Generated<boolean>;
  created_by: string | null;
  updated_by: string | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface CampaignEventsTable {
  id: BigIntId;
  event_id: string;
  campaign_id: string;
  member_id: string;
  type: "shown" | "tapped" | "dismissed";
  occurred_at: Timestamp;
  created_at: CreatedAt;
}

export interface MemberEventsTable {
  id: BigIntId;
  event_id: string;
  member_id: string;
  type: MemberEventType;
  surface: string | null;
  item_id: string | null;
  section: string | null;
  store_id: string | null;
  props: JsonDefault<Record<string, string | number | boolean>>;
  occurred_at: Timestamp;
  created_at: CreatedAt;
}

export interface TasteAnswersTable {
  member_id: string;
  question: TasteQuestion;
  answer: string;
  answered_at: TimestampDefault;
}

/** Append-only: insert through `audit` in `lib/audit.ts`. */
export interface AuditLogTable {
  id: BigIntId;
  at: ColumnType<Date, Date | undefined, never>;
  actor_type: ColumnType<AuditActorType, AuditActorType, never>;
  actor_id: ColumnType<string | null, string | null | undefined, never>;
  actor_role: ColumnType<string | null, string | null | undefined, never>;
  action: ColumnType<string, string, never>;
  target_type: ColumnType<string | null, string | null | undefined, never>;
  target_id: ColumnType<string | null, string | null | undefined, never>;
  store_id: ColumnType<string | null, string | null | undefined, never>;
  request_id: ColumnType<string | null, string | null | undefined, never>;
  ip_prefix: ColumnType<string | null, string | null | undefined, never>;
  details: ColumnType<Record<string, unknown>, Record<string, unknown> | string | undefined, never>;
}

/** 0004. The code of the day: one counter per store per business date, bumped with an upsert. */
export interface OrderCountersTable {
  store_id: string;
  business_date: string;
  last_seq: number;
}

/** 0004. An order from the menu. Mutable state (status, printing); never deleted. */
export interface OrdersTable {
  id: Generated<string>;
  member_id: string;
  store_id: string;
  business_date: string;
  seq: number;
  code: string;
  mode: OrderMode;
  table_number: number | null;
  /** 0013. When a `togo` order is collected; null for the other modes. Set once, by the server. */
  pickup_at: ColumnType<Date | null, Date | null | undefined, never>;
  total_cop: number;
  status: Generated<OrderStatus>;
  idempotency_key: string;
  request_hash: Buffer;
  created_at: ColumnType<Date, Date | string | undefined, never>;
  updated_at: UpdatedAt;
  delivered_at: Timestamp | null;
  delivered_by: string | null;
  cancelled_at: Timestamp | null;
  cancelled_by: string | null;
  cancel_reason: OrderCancelReason | null;
  cancel_note: string | null;
  printed_at: Timestamp | null;
  printed_by: string | null;
  print_count: Generated<number>;
  /** 0021. When the bar pressed «Empezar», and who; both null until then. */
  accepted_at: Timestamp | null;
  accepted_by: string | null;
  /** 0018. How the member chose to pay: at the till (default) or with a card from the phone. Set once. */
  payment: ColumnType<OrderPayment, OrderPayment | undefined, never>;
  /** 0018. `none` for a till order; `pending` → `paid` | `failed` for a card order. */
  payment_status: Generated<OrderPaymentStatus>;
}

/** 0004. Written once with its order. */
export interface OrderLinesTable {
  order_id: ColumnType<string, string, never>;
  position: ColumnType<number, number, never>;
  item_id: ColumnType<string, string, never>;
  name: ColumnType<string, string, never>;
  size: ColumnType<string | null, string | null | undefined, never>;
  quantity: ColumnType<number, number, never>;
  unit_price_cop: ColumnType<number, number, never>;
  note: ColumnType<string | null, string | null | undefined, never>;
}

export type OrderEventKind = "created" | "accepted" | "delivered" | "returned" | "cancelled" | "expired" | "printed" | "reprinted" | "print_failed";

/** 0004. Append-only: every change of an order. */
export interface OrderEventsTable {
  id: BigIntId;
  order_id: ColumnType<string, string, never>;
  at: ColumnType<Date, Date | string | undefined, never>;
  kind: ColumnType<OrderEventKind, OrderEventKind, never>;
  /** 0021: `system` (the sweep of stale orders) has no id. */
  actor_type: ColumnType<"member" | "staff" | "system", "member" | "staff" | "system", never>;
  actor_id: ColumnType<string | null, string | null, never>;
  details: ColumnType<Record<string, unknown>, Record<string, unknown> | string | undefined, never>;
}

/** 0006. «¿Cómo estuvo?»: append-only, once per order or purchase. `rating` null is a skip. */
export interface FeedbackTable {
  id: Generated<string>;
  member_id: ColumnType<string, string, never>;
  subject: ColumnType<FeedbackSubject, FeedbackSubject, never>;
  order_id: ColumnType<string | null, string | null | undefined, never>;
  purchase_id: ColumnType<string | null, string | null | undefined, never>;
  store_id: ColumnType<string, string, never>;
  rating: ColumnType<number | null, number | null | undefined, never>;
  comment: ColumnType<string | null, string | null | undefined, never>;
  created_at: ColumnType<Date, Date | string | undefined, never>;
}

export type FeedbackAnalysisStatus = "done" | "failed" | "refused" | "invalid" | "skipped";

/** 0006. Append-only; the newest row of a feedback is its analysis. */
export interface FeedbackAnalysesTable {
  id: BigIntId;
  feedback_id: ColumnType<string, string, never>;
  status: ColumnType<FeedbackAnalysisStatus, FeedbackAnalysisStatus, never>;
  sentiment: ColumnType<FeedbackSentiment | null, FeedbackSentiment | null | undefined, never>;
  score: ColumnType<number | null, number | null | undefined, never>;
  topics: ColumnType<string[], string[] | undefined, never>;
  urgency: ColumnType<FeedbackUrgency | null, FeedbackUrgency | null | undefined, never>;
  summary: ColumnType<string | null, string | null | undefined, never>;
  note: ColumnType<string | null, string | null | undefined, never>;
  model: ColumnType<string | null, string | null | undefined, never>;
  created_at: ColumnType<Date, Date | string | undefined, never>;
}

/** 0006. One per feedback; «Marcar atendido» sets the two `attended_*` once. */
export interface FeedbackAlertsTable {
  id: Generated<string>;
  feedback_id: ColumnType<string, string, never>;
  member_id: ColumnType<string, string, never>;
  store_id: ColumnType<string, string, never>;
  reason: FeedbackAlertReason;
  created_at: ColumnType<Date, Date | string | undefined, never>;
  attended_at: Timestamp | null;
  attended_by: string | null;
}

export type StoredAiPick = { itemId: string; note: string };

/** 0006. One per member; replaced on refresh, erased with `personalisation`. */
export interface MemberAiProfilesTable {
  member_id: string;
  picks: Json<StoredAiPick[]>;
  summary: string;
  segments: string[];
  signals_hash: string;
  model: string;
  via: "direct" | "batch";
  input_tokens: number;
  output_tokens: number;
  /** numeric: read as a decimal string */
  cost_usd: ColumnType<string, number | string, number | string>;
  generated_at: Timestamp;
  updated_at: UpdatedAt;
}

export type AiUsagePurpose = "sentiment" | "profile" | "profile_batch";
export type AiUsageOutcome = "ok" | "refused" | "max_tokens" | "invalid" | "error";

/** 0006. Append-only: every model call, tokens and estimated cost, never content. */
export interface AiUsageTable {
  id: BigIntId;
  at: ColumnType<Date, Date | string | undefined, never>;
  purpose: ColumnType<AiUsagePurpose, AiUsagePurpose, never>;
  model: ColumnType<string, string, never>;
  outcome: ColumnType<AiUsageOutcome, AiUsageOutcome, never>;
  input_tokens: ColumnType<number, number | undefined, never>;
  output_tokens: ColumnType<number, number | undefined, never>;
  cache_write_tokens: ColumnType<number, number | undefined, never>;
  cache_read_tokens: ColumnType<number, number | undefined, never>;
  cost_usd: ColumnType<string, number | string | undefined, never>;
  request_ref: ColumnType<string | null, string | null | undefined, never>;
}

/** 0006. The Message Batches API runs of the profile refresh. */
export interface AiBatchesTable {
  id: string;
  kind: "nightly" | "manual";
  business_date: string;
  status: Generated<"submitted" | "collected" | "failed">;
  members: string[];
  submitted_at: TimestampDefault;
  collected_at: Timestamp | null;
  succeeded: number | null;
  errored: number | null;
}

export interface SchemaMigrationsTable {
  version: number;
  name: string;
  checksum: string;
  applied_at: CreatedAt;
}

/** 0007. A version of the rules of the cards; append-only. */
export interface TierConfigsTable {
  version: number;
  window_days: number;
  grace_days: number;
  proposal: Generated<boolean>;
  note: string | null;
  created_by: string | null;
  created_at: CreatedAt;
}

export interface TierConfigLevelsTable {
  version: number;
  tier: Tier;
  min_visits: number;
  min_spend_cop: number;
  min_stores: number;
  multiplier_permille: number;
  perks: JsonDefault<TierPerk[]>;
}

/** 0007. The card a member holds; one row per member (a trigger makes it with the member). */
export interface MemberTiersTable {
  member_id: string;
  tier: Generated<Tier>;
  since: Timestamp;
  grace_until: string | null;
  evaluated_on: string | null;
  config_version: number | null;
  evaluated_at: Timestamp | null;
}

export type TierHistoryKind = "initial" | "up" | "down" | "grace_started" | "grace_cleared";
export type TierHistoryReason = "signup" | "migration" | "purchase" | "reversal" | "daily";

/** 0007. Every change of card or grace; append-only. */
export interface TierHistoryTable {
  id: BigIntId;
  member_id: string;
  kind: TierHistoryKind;
  from_tier: Tier | null;
  to_tier: Tier;
  grace_until: string | null;
  reason: TierHistoryReason;
  purchase_id: string | null;
  visits: Generated<number>;
  spend_cop: Generated<number>;
  stores: Generated<number>;
  config_version: number | null;
  at: TimestampDefault;
}

/* ---------- 0009: the wallet ---------- */

export type TopupStatusValue = "created" | "pending" | "approved" | "declined" | "expired" | "error";
export type WalletKind = "topup" | "spend" | "refund" | "adjustment";
export type WalletSourceType = "topup" | "purchase" | "refund" | "adjustment";
export type PaymentEventSource = "create" | "poll" | "webhook" | "sandbox" | "expiry";

export interface TopupsTable {
  id: Generated<string>;
  member_id: ColumnType<string, string, never>;
  reference: ColumnType<string, string, never>;
  amount_cop: ColumnType<number, number, never>;
  method: ColumnType<"pse" | "card", "pse" | "card", never>;
  status: ColumnType<TopupStatusValue, TopupStatusValue | undefined, TopupStatusValue>;
  provider: ColumnType<string, string, never>;
  provider_ref: string | null;
  redirect_url: string | null;
  bank_code: string | null;
  bank_name: string | null;
  payer_document_type: string | null;
  payer_document_last4: string | null;
  idempotency_key: ColumnType<string, string, never>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
  last_checked_at: Timestamp | null;
  settled_at: Timestamp | null;
  credited_at: Timestamp | null;
}

export interface WalletLedgerTable {
  id: BigIntId;
  member_id: ColumnType<string, string, never>;
  delta_cop: ColumnType<number, number, never>;
  balance_after_cop: ColumnType<number, number, never>;
  kind: ColumnType<WalletKind, WalletKind, never>;
  source_type: ColumnType<WalletSourceType, WalletSourceType, never>;
  source_id: ColumnType<string, string, never>;
  topup_id: ColumnType<string | null, string | null | undefined, never>;
  store_id: ColumnType<string | null, string | null | undefined, never>;
  actor_type: ColumnType<AuditActorType, AuditActorType, never>;
  actor_id: ColumnType<string | null, string | null | undefined, never>;
  note: ColumnType<string | null, string | null | undefined, never>;
  created_at: CreatedAt;
}

export interface PaymentEventsTable {
  id: BigIntId;
  topup_id: ColumnType<string | null, string | null | undefined, never>;
  /** 0018. The order payment the notice was about; never together with `topup_id`. */
  order_payment_id: ColumnType<string | null, string | null | undefined, never>;
  provider: ColumnType<string, string, never>;
  provider_ref: ColumnType<string | null, string | null | undefined, never>;
  source: ColumnType<PaymentEventSource, PaymentEventSource, never>;
  status: ColumnType<Exclude<TopupStatusValue, "created"> | null, Exclude<TopupStatusValue, "created"> | null | undefined, never>;
  signature_ok: ColumnType<boolean | null, boolean | null | undefined, never>;
  payload: ColumnType<unknown, string | undefined, never>;
  received_at: ColumnType<Date, Date | string | undefined, never>;
}

/* ---------- 0018: an order paid from the phone ---------- */

/** One attempt to pay an order with a card at the provider. Same statuses and steps as a top-up. */
export interface OrderPaymentsTable {
  id: Generated<string>;
  order_id: ColumnType<string, string, never>;
  member_id: ColumnType<string, string, never>;
  provider: ColumnType<string, string, never>;
  /** `P-XXXXXX`: a top-up's alphabet, another prefix. */
  reference: ColumnType<string, string, never>;
  provider_ref: string | null;
  amount_cop: ColumnType<number, number, never>;
  status: ColumnType<TopupStatusValue, TopupStatusValue | undefined, TopupStatusValue>;
  redirect_url: string | null;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
  last_checked_at: Timestamp | null;
  settled_at: Timestamp | null;
}

/* ---------- 0010: the card in Apple Wallet and Google Wallet ---------- */

export interface WalletPassesTable {
  member_id: ColumnType<string, string, never>;
  serial: ColumnType<string, string, never>;
  code_version: ColumnType<number, number | undefined, number>;
  apple_issued_at: Timestamp | null;
  google_issued_at: Timestamp | null;
  change_seq: ColumnType<string, never, never>;
  synced_seq: ColumnType<string, never, string>;
  sync_attempts: ColumnType<number, never, number>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface ApplePassDevicesTable {
  device_id: ColumnType<string, string, never>;
  push_token: string;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
}

export interface ApplePassRegistrationsTable {
  device_id: ColumnType<string, string, never>;
  serial: ColumnType<string, string, never>;
  created_at: CreatedAt;
}

/* ---------- 0011: identity verification ---------- */

export type IdentityVerifiedVia = "provider" | "in_person";
/** `created`: saved, the provider not called yet. The contract shows it as `pending`. */
export type IdentitySessionStatusValue = "created" | "pending" | "approved" | "declined" | "resubmission" | "expired" | "error";
export type IdentityDocumentType = "CC" | "CE" | "PP" | "other";
export type IdentityRegistryMatch = "full_match" | "partial_match" | "no_match" | "inconclusive";
export type IdentityEventSource = "create" | "poll" | "webhook" | "sandbox" | "expiry";

export interface IdentitySessionsTable {
  id: Generated<string>;
  member_id: ColumnType<string, string, never>;
  provider: ColumnType<string, string, never>;
  provider_session_id: string | null;
  status: ColumnType<IdentitySessionStatusValue, IdentitySessionStatusValue | undefined, IdentitySessionStatusValue>;
  reason: IdentityReason | null;
  redirect_url: string | null;
  document_type: IdentityDocumentType | null;
  document_last4: string | null;
  cedula_match: boolean | null;
  registry_match: IdentityRegistryMatch | null;
  consent_version: ColumnType<string, string, never>;
  consent_id: ColumnType<string | null, string | null | undefined, never>;
  idempotency_key: ColumnType<string, string, never>;
  created_at: CreatedAt;
  updated_at: UpdatedAt;
  last_checked_at: Timestamp | null;
  decided_at: Timestamp | null;
  expires_at: ColumnType<Date, Date | string, never>;
}

export interface IdentityEventsTable {
  id: BigIntId;
  session_id: ColumnType<string | null, string | null | undefined, never>;
  provider: ColumnType<string, string, never>;
  provider_session_id: ColumnType<string | null, string | null | undefined, never>;
  source: ColumnType<IdentityEventSource, IdentityEventSource, never>;
  status: ColumnType<Exclude<IdentitySessionStatusValue, "created"> | null, Exclude<IdentitySessionStatusValue, "created"> | null | undefined, never>;
  signature_ok: ColumnType<boolean | null, boolean | null | undefined, never>;
  payload: ColumnType<unknown, string | undefined, never>;
  received_at: ColumnType<Date, Date | string | undefined, never>;
}

/* ---------- 0015: push notifications to the native app ---------- */

export type PushPlatform = "ios" | "android";

export interface PushDevicesTable {
  id: Generated<string>;
  member_id: string;
  session_id: string | null;
  token: ColumnType<string, string, never>;
  platform: PushPlatform;
  app_version: string | null;
  created_at: CreatedAt;
  last_seen_at: TimestampDefault;
  revoked_at: Timestamp | null;
  revoked_reason: string | null;
}

/* ---------- 0017: «Reservas» and «Califica nuestros productos» ---------- */

/** 0017. A table held from the app. Only `status` and `cancelled_at` move (once); never deleted. */
export interface BookingsTable {
  id: Generated<string>;
  member_id: ColumnType<string, string, never>;
  store_id: ColumnType<string, string, never>;
  kind: ColumnType<BookingKind, BookingKind, never>;
  people: ColumnType<number, number, never>;
  status: Generated<BookingStatus>;
  created_at: ColumnType<Date, Date | string | undefined, never>;
  hold_until: ColumnType<Date, Date | string, never>;
  cancelled_at: Timestamp | null;
}

/** 0017. Append-only: rating a product again adds a row; the newest one counts. */
export interface ProductRatingsTable {
  id: Generated<string>;
  member_id: ColumnType<string, string, never>;
  item_id: ColumnType<string, string, never>;
  rating: ColumnType<number, number, never>;
  comment: ColumnType<string | null, string | null | undefined, never>;
  created_at: ColumnType<Date, Date | string | undefined, never>;
}

export interface Database {
  stores: StoresTable;
  policies: PoliciesTable;
  staff_users: StaffUsersTable;
  staff_stores: StaffStoresTable;
  feature_flags: FeatureFlagsTable;
  invite_codes: InviteCodesTable;
  members: MembersTable;
  member_contacts: MemberContactsTable;
  sessions: SessionsTable;
  password_resets: PasswordResetsTable;
  login_codes: LoginCodesTable;
  otp_requests: OtpRequestsTable;
  phone_proofs: PhoneProofsTable;
  auth_throttle: AuthThrottleTable;
  consents: ConsentsTable;
  member_consents_current: MemberConsentsCurrentView;
  purchases: PurchasesTable;
  stamps: StampsTable;
  redemptions: RedemptionsTable;
  cereza_ledger: CerezaLedgerTable;
  campaigns: CampaignsTable;
  campaign_events: CampaignEventsTable;
  member_events: MemberEventsTable;
  taste_answers: TasteAnswersTable;
  audit_log: AuditLogTable;
  schema_migrations: SchemaMigrationsTable;
  reward_values: RewardValuesTable;
  reward_values_current: RewardValuesCurrentView;
  analytics_visit_days: AnalyticsVisitDaysView;
  analytics_store_visit_days: AnalyticsStoreVisitDaysView;
  order_counters: OrderCountersTable;
  orders: OrdersTable;
  order_lines: OrderLinesTable;
  order_events: OrderEventsTable;
  feedback: FeedbackTable;
  feedback_analyses: FeedbackAnalysesTable;
  feedback_alerts: FeedbackAlertsTable;
  member_ai_profiles: MemberAiProfilesTable;
  ai_usage: AiUsageTable;
  ai_batches: AiBatchesTable;
  tier_configs: TierConfigsTable;
  tier_config_levels: TierConfigLevelsTable;
  member_tiers: MemberTiersTable;
  tier_history: TierHistoryTable;
  topups: TopupsTable;
  wallet_ledger: WalletLedgerTable;
  payment_events: PaymentEventsTable;
  order_payments: OrderPaymentsTable;
  wallet_passes: WalletPassesTable;
  apple_pass_devices: ApplePassDevicesTable;
  apple_pass_registrations: ApplePassRegistrationsTable;
  identity_sessions: IdentitySessionsTable;
  identity_events: IdentityEventsTable;
  push_devices: PushDevicesTable;
  bookings: BookingsTable;
  product_ratings: ProductRatingsTable;
}

export type MemberRow = Selectable<MembersTable>;
export type NewMember = Insertable<MembersTable>;
export type MemberUpdate = Updateable<MembersTable>;
export type StaffRow = Selectable<StaffUsersTable>;
export type StoreRow = Selectable<StoresTable>;
export type SessionRow = Selectable<SessionsTable>;
export type PurchaseRow = Selectable<PurchasesTable>;
export type StampRow = Selectable<StampsTable>;
export type RedemptionRow = Selectable<RedemptionsTable>;
export type LedgerRow = Selectable<CerezaLedgerTable>;
export type ConsentRow = Selectable<ConsentsTable>;
export type ContactRow = Selectable<MemberContactsTable>;
export type OtpRequestRow = Selectable<OtpRequestsTable>;
export type PhoneProofRow = Selectable<PhoneProofsTable>;
export type CampaignRow = Selectable<CampaignsTable>;
export type PolicyRow = Selectable<PoliciesTable>;
export type InviteCodeRow = Selectable<InviteCodesTable>;
export type AuditLogRow = Selectable<AuditLogTable>;
export type FeatureFlagRow = Selectable<FeatureFlagsTable>;
/** Named apart from the contract's `RewardValueRow` (the panel's shape). */
export type RewardValueRecord = Selectable<RewardValuesTable>;
export type OrderRow = Selectable<OrdersTable>;
export type OrderLineRow = Selectable<OrderLinesTable>;
export type FeedbackRow = Selectable<FeedbackTable>;
export type FeedbackAlertRow = Selectable<FeedbackAlertsTable>;
export type MemberAiProfileRow = Selectable<MemberAiProfilesTable>;
export type MemberTierRow = Selectable<MemberTiersTable>;
export type TopupRow = Selectable<TopupsTable>;
export type OrderPaymentRow = Selectable<OrderPaymentsTable>;
export type WalletLedgerRow = Selectable<WalletLedgerTable>;
export type WalletPassRow = Selectable<WalletPassesTable>;
export type IdentitySessionRow = Selectable<IdentitySessionsTable>;
export type PushDeviceRow = Selectable<PushDevicesTable>;
export type BookingRow = Selectable<BookingsTable>;
export type ProductRatingRow = Selectable<ProductRatingsTable>;
