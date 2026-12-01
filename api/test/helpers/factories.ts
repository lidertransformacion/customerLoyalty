import { randomBytes, randomInt } from "node:crypto";

import type {
  CampaignAudience,
  CampaignContent,
  CampaignStatus,
  CampaignSurface,
  AnyConsentPurpose,
  ConsentSource,
  ContactKind,
  EnforcedStaffRole,
  IdentifiedBy,
  ScanInput,
  VerificationLevel,
} from "@/src/contract/api";
import { WELCOME_BONUS, type RewardId } from "@/src/data/rules";

import { withMemberLock } from "../../src/db/tx";
import type { CampaignRow, ContactRow, MemberRow, RedemptionRow, StaffRow } from "../../src/db/types";
import { postLedger } from "../../src/domain/ledger";
import { postPurchase, type PostedPurchase } from "../../src/domain/purchases";
import { holdRedemption, redeemAtCounter } from "../../src/domain/redemptions";
import { cedulaHmac, cedulaLast4 } from "../../src/lib/cedula";
import type { CandidateBy, PresenceVia } from "../../src/lib/countertoken";
import { receiptRaw, requireReceiptRef } from "../../src/lib/receipt";
import { createSession } from "../../src/lib/session";
import type { TestApp, TestClient } from "./app";

/**
 * Rows a test needs before it can ask its question: a member, a staff member, a session, a
 * purchase, a held reward, a consent, a campaign.
 * They write straight to the database (no HTTP), so a test about purchases does not depend on
 * sign-up working. Passwords are hashed for real, with the app's own hasher; purchases and
 * redemptions go through the same domain functions the routes use, so the ledger is always right.
 *
 * SHARED BY EVERY TRACK. Add a factory here only if two modules need it; a helper only one
 * module's tests use lives in `test/<module>/helpers.ts`, owned by that track.
 */

export const TEST_PASSWORD = "una clave de prueba 42";

/** A valid, random 10-digit cedula (a NUIP: starts with 1). */
export function randomCedula(): string {
  return `1${String(randomInt(0, 1_000_000_000)).padStart(9, "0")}`.replace(/^1(\d)\1{8}$/, "1023456789");
}

export type MemberOptions = {
  name?: string;
  cedula?: string;
  password?: string;
  verificationLevel?: VerificationLevel;
  /** Starting balance, posted as a welcome row (default: the welcome bonus). Zero posts nothing. */
  cerezas?: number;
  homeStoreId?: string;
  isTest?: boolean;
  status?: "active" | "suspended";
};

export type TestMember = { row: MemberRow; cedula: string; password: string };

export async function makeMember(t: TestApp, options: MemberOptions = {}): Promise<TestMember> {
  const cedula = options.cedula ?? randomCedula();
  const password = options.password ?? TEST_PASSWORD;
  const level = options.verificationLevel ?? 0;
  const now = t.clock.now();
  const inserted = await t.db
    .insertInto("members")
    .values({
      name: options.name ?? "Laura Gómez",
      cedula_hmac: cedulaHmac(t.env.cedulaHmacKey, cedula),
      cedula_last4: cedulaLast4(cedula),
      password_hash: await t.hasher.hash(password),
      verification_level: level,
      id_seen_at: level >= 1 ? now : null,
      home_store_id: options.homeStoreId ?? null,
      is_test: options.isTest ?? false,
      status: options.status ?? "active",
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const cerezas = options.cerezas ?? WELCOME_BONUS;
  if (cerezas > 0) {
    await withMemberLock(t.db, inserted.id, (trx) =>
      postLedger(trx, inserted.id, {
        kind: "welcome",
        delta: cerezas,
        sourceType: "signup",
        sourceId: inserted.id,
        actor: { type: "system" },
      }),
    );
  }
  const row = await t.db.selectFrom("members").selectAll().where("id", "=", inserted.id).executeTakeFirstOrThrow();
  return { row, cedula, password };
}

export type StaffOptions = {
  role?: EnforcedStaffRole;
  username?: string;
  name?: string;
  password?: string | null;
  storeIds?: string[];
  /**
   * Their own cedula. A cashier or a lead gets a random one when this is left out: the counter
   * refuses them without one (30-Nov review, S4). `null` makes one without, for the tests of that.
   */
  cedula?: string | null;
  mustChangePassword?: boolean;
  active?: boolean;
};

export type TestStaff = { row: StaffRow; password: string | null; storeIds: string[] };

let staffCounter = 0;

export async function makeStaff(t: TestApp, options: StaffOptions = {}): Promise<TestStaff> {
  staffCounter += 1;
  const role = options.role ?? "cashier";
  const password = options.password === undefined ? TEST_PASSWORD : options.password;
  const storeIds = options.storeIds ?? (role === "admin" ? [] : ["calle-93"]);
  const cedula = options.cedula === undefined ? (role === "admin" ? null : randomCedula()) : options.cedula;
  const row = await t.db
    .insertInto("staff_users")
    .values({
      username: options.username ?? `${role.replace("_", "")}${staffCounter}`,
      name: options.name ?? `Persona ${staffCounter}`,
      role,
      password_hash: password === null ? null : await t.hasher.hash(password),
      must_change_password: options.mustChangePassword ?? false,
      cedula_hmac: cedula ? cedulaHmac(t.env.cedulaHmacKey, cedula) : null,
      active: options.active ?? true,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  for (const storeId of storeIds) {
    await t.db.insertInto("staff_stores").values({ staff_id: row.id, store_id: storeId }).execute();
  }
  return { row, password, storeIds };
}

/** A client already signed in as that member. */
export async function memberClient(t: TestApp, memberId: string): Promise<TestClient> {
  const session = await createSession(t.db, { kind: "member", memberId }, t.clock.now());
  const client = t.client();
  client.setSession("member", session.token);
  return client;
}

/** A client already signed in as that staff member, working at `storeId` (null: no store chosen yet). */
export async function staffClient(t: TestApp, staffId: string, storeId: string | null = "calle-93"): Promise<TestClient> {
  const session = await createSession(t.db, { kind: "staff", staffId, storeId }, t.clock.now());
  const client = t.client();
  client.setSession("staff", session.token);
  return client;
}

/** Marks a store as open for the pilot (the migration creates the four houses with `pilot = false`). */
export async function makePilotStore(t: TestApp, storeId = "calle-93"): Promise<void> {
  await t.db.updateTable("stores").set({ pilot: true, active: true }).where("id", "=", storeId).execute();
}

export async function makePolicy(t: TestApp, version = "test-1"): Promise<string> {
  await t.db
    .insertInto("policies")
    .values({
      version,
      data_policy_url: "https://example.test/politica-de-datos",
      terms_url: "https://example.test/terminos",
      effective_from: new Date(t.clock.now().getTime() - 60_000),
    })
    .onConflict((conflict) => conflict.column("version").doNothing())
    .execute();
  return version;
}

export async function makeInviteCode(t: TestApp, options: { code?: string; maxUses?: number; storeId?: string | null; expiresAt?: Date | null; active?: boolean } = {}): Promise<string> {
  const code = options.code ?? `TEST-${randomInt(1000, 9999)}`;
  await t.db
    .insertInto("invite_codes")
    .values({
      code,
      label: "Prueba",
      max_uses: options.maxUses ?? 10,
      store_id: options.storeId ?? null,
      expires_at: options.expiresAt ?? null,
      active: options.active ?? true,
    })
    .execute();
  return code;
}

export async function setFlag(t: TestApp, key: Parameters<TestApp["ctx"]["flags"]["set"]>[0], enabled: boolean): Promise<void> {
  await t.ctx.flags.set(key, enabled, null);
}

/** A whole receipt number nobody has used: `NNNNN-NNN-NNNN`, as Odoo prints it. */
export function randomReceipt(): string {
  return `${randomInt(10_000, 99_999)}-${String(randomInt(0, 1000)).padStart(3, "0")}-${String(randomInt(0, 10_000)).padStart(4, "0")}`;
}

export type PurchaseOptions = {
  /** The cashier. One is made when omitted. */
  staffId?: string;
  storeId?: string;
  amountCop?: number;
  grainAmountCop?: number;
  receiptRef?: string;
  identifiedBy?: IdentifiedBy;
  /** When it was registered. Default: the app's clock. */
  at?: Date;
};

/**
 * A posted purchase with everything it earns (ledger rows, the place stamp the first time, the
 * visit), written by `postPurchase` itself. It skips `assertPurchaseAllowed`, so a test can build
 * a fourth purchase of the day or one at a store that is not a pilot store.
 */
export async function makePurchase(t: TestApp, memberId: string, options: PurchaseOptions = {}): Promise<PostedPurchase & { staffId: string }> {
  const staffId = options.staffId ?? (await makeStaff(t, { role: "cashier" })).row.id;
  const store = await t.db.selectFrom("stores").selectAll().where("id", "=", options.storeId ?? "calle-93").executeTakeFirstOrThrow();
  const typed = options.receiptRef ?? randomReceipt();
  const posted = await withMemberLock(t.db, memberId, (trx, member) =>
    postPurchase(trx, member, {
      store,
      staff: { id: staffId, cedulaHmac: null },
      receiptRaw: receiptRaw(typed),
      receiptRef: requireReceiptRef(typed),
      amountCop: options.amountCop ?? 50_000,
      ...(options.grainAmountCop === undefined ? {} : { grainAmountCop: options.grainAmountCop }),
      identifiedBy: options.identifiedBy ?? "qr",
      idempotencyKey: crypto.randomUUID(),
      now: options.at ?? t.clock.now(),
    }),
  );
  return { ...posted, staffId };
}

/**
 * A reward waiting at the counter, held through `holdRedemption`: the member needs the
 * verification level and the cerezas for it (`makeMember(t, { verificationLevel: 1, cerezas: 300 })`).
 */
export async function makeHeldRedemption(t: TestApp, memberId: string, options: { rewardId?: RewardId; at?: Date } = {}): Promise<RedemptionRow> {
  const held = await withMemberLock(t.db, memberId, (trx, member) =>
    holdRedemption(trx, member, { rewardId: options.rewardId ?? "invite", idempotencyKey: crypto.randomUUID(), now: options.at ?? t.clock.now() }),
  );
  return held.redemption;
}

/** The signed reference the counter page holds after resolving a member: what every counter action sends back. */
export function makeMemberRef(
  t: TestApp,
  input: { memberId: string; staffId: string; storeId?: string; identifiedBy?: IdentifiedBy; at?: Date },
): string {
  return t.ctx.tokens.issueMemberRef(
    { memberId: input.memberId, staffId: input.staffId, storeId: input.storeId ?? "calle-93", identifiedBy: input.identifiedBy ?? "qr" },
    input.at ?? t.clock.now(),
  ).memberRef;
}

/** One consent row, as sign-up or the settings screen would append it. Makes the policy version if it is missing. */
export async function grantConsent(
  t: TestApp,
  memberId: string,
  purpose: AnyConsentPurpose,
  granted = true,
  options: { policyVersion?: string; source?: ConsentSource } = {},
): Promise<void> {
  const policyVersion = await makePolicy(t, options.policyVersion ?? "test-1");
  await t.db
    .insertInto("consents")
    .values({ member_id: memberId, purpose, granted, policy_version: policyVersion, source: options.source ?? "signup" })
    .execute();
}

export type CampaignOptions = {
  name?: string;
  surface?: CampaignSurface;
  status?: CampaignStatus;
  content?: { es: CampaignContent; en?: CampaignContent };
  ctaRoute?: string | null;
  audience?: CampaignAudience;
  startsAt?: Date | null;
  endsAt?: Date | null;
  maxImpressionsPerMember?: number;
  priority?: number;
  excludesControl?: boolean;
};

/** An in-app message, active by default and for everybody. */
export async function makeCampaign(t: TestApp, options: CampaignOptions = {}): Promise<CampaignRow> {
  return t.db
    .insertInto("campaigns")
    .values({
      name: options.name ?? "Prueba",
      surface: options.surface ?? "home_card",
      status: options.status ?? "active",
      content: JSON.stringify(options.content ?? { es: { title: "Hola", body: "Un mensaje de prueba." } }),
      cta_route: options.ctaRoute ?? null,
      audience: JSON.stringify(options.audience ?? {}),
      starts_at: options.startsAt ?? null,
      ends_at: options.endsAt ?? null,
      max_impressions_per_member: options.maxImpressionsPerMember ?? 1,
      priority: options.priority ?? 0,
      excludes_control: options.excludesControl ?? true,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/* ------------------------------------------------------------------ */
/* 0002: contacts, the counter's search and presence references, a     */
/* redemption started at the till                                     */
/* ------------------------------------------------------------------ */

/** A live contact, as `POST /me/contacts` stores it: an E.164 phone or a lower-case email. */
export async function makeContact(t: TestApp, memberId: string, options: { kind?: ContactKind; value?: string } = {}): Promise<ContactRow> {
  const kind = options.kind ?? "email";
  const value = options.value ?? (kind === "email" ? `persona${randomInt(1_000_000)}@example.test` : `+57300${String(randomInt(10_000_000)).padStart(7, "0")}`);
  return t.db.insertInto("member_contacts").values({ member_id: memberId, kind, value }).returningAll().executeTakeFirstOrThrow();
}

/** What a hit of `POST /counter/members/search` hands back: opens the scanner for that member, for that cashier at that store. */
export function makeCandidateRef(t: TestApp, input: { memberId: string; staffId: string; storeId?: string; by?: CandidateBy; at?: Date }): string {
  return t.ctx.tokens.issueCandidateRef(
    { memberId: input.memberId, staffId: input.staffId, storeId: input.storeId ?? "calle-93", by: input.by ?? "name" },
    input.at ?? t.clock.now(),
  ).candidateRef;
}

/**
 * What a QR resolve with `purpose: "redeem"` hands back. Without `proof`, a random one: a code
 * nobody has used yet. Pass the proof of a real token (`t.ctx.tokens.verifyCounterToken(…).proof`)
 * to test "one code, one reward".
 */
export function makePresenceRef(
  t: TestApp,
  input: { memberId: string; staffId: string; storeId?: string; proof?: Buffer; via?: PresenceVia; input?: ScanInput; at?: Date },
): string {
  return t.ctx.tokens.issuePresenceRef(
    {
      memberId: input.memberId,
      staffId: input.staffId,
      storeId: input.storeId ?? "calle-93",
      proof: input.proof ?? randomBytes(16),
      via: input.via ?? "scan",
      input: input.input ?? "camera",
    },
    input.at ?? t.clock.now(),
  ).presenceRef;
}

/**
 * A reward started and delivered at the till, through `redeemAtCounter`: the member needs the
 * verification level and the cerezas (`makeMember(t, { verificationLevel: 1, cerezas: 300 })`).
 * A cashier at `calle-93` is made when no staff is given.
 */
export async function makeCounterRedemption(
  t: TestApp,
  memberId: string,
  options: { staffId?: string; storeId?: string; rewardId?: RewardId; at?: Date; input?: ScanInput; proof?: Buffer } = {},
): Promise<RedemptionRow> {
  const staffId = options.staffId ?? (await makeStaff(t, { role: "cashier", storeIds: [options.storeId ?? "calle-93"] })).row.id;
  const staff = await t.db.selectFrom("staff_users").select(["id", "cedula_hmac"]).where("id", "=", staffId).executeTakeFirstOrThrow();
  const store = await t.db.selectFrom("stores").select(["id", "timezone"]).where("id", "=", options.storeId ?? "calle-93").executeTakeFirstOrThrow();
  return withMemberLock(t.db, memberId, (trx, member) =>
    redeemAtCounter(trx, member, {
      rewardId: options.rewardId ?? "invite",
      idempotencyKey: crypto.randomUUID(),
      presence: { proof: options.proof ?? randomBytes(16), input: options.input ?? "camera" },
      staff: { id: staff.id, cedulaHmac: staff.cedula_hmac },
      store,
      now: options.at ?? t.clock.now(),
    }),
  );
}
