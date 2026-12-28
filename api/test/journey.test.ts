import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  COUNTER_TOKEN_PREFIX,
  ROUTES,
  type AddContactResponse,
  type AdjustCerezasResponse,
  type AdminMemberProfile,
  type AdminMemberSearchResponse,
  type AdminRedemptionRow,
  type AdminMemberResponse,
  type AdminStaffResponse,
  type AdminStoreResponse,
  type AdminSummaryResponse,
  type AuditRow,
  type CampaignResponse,
  type CampaignView,
  type ConfigResponse,
  type ConsumeRedemptionResponse,
  type CounterMemberResponse,
  type CounterPasswordResetResponse,
  type CounterRedeemResponse,
  type CounterTodayResponse,
  type CounterTokenResponse,
  type CounterVoidResponse,
  type CreateRedemptionResponse,
  type EventsResponse,
  type FlagResponse,
  type HomeDocument,
  type InviteCodeResponse,
  type MemberExport,
  type MemberSessionResponse,
  type Page,
  type PolicyResponse,
  type PurchaseResponse,
  type RegisterPurchaseResponse,
  type ResolveMemberResponse,
  type RouteId,
  type StaffSessionResponse,
  type StaffSetupCodeResponse,
} from "@/src/contract/api";
import {
  CASHIER_REVERSAL_MINUTES,
  MEMBER_DAILY_REDEMPTIONS,
  PESOS_PER_POINT,
  RESET_FREEZE_HOURS,
  STAMP_BONUS,
  WELCOME_BONUS,
  WELCOME_STAMPS,
  placeStampKey,
  rewardById,
  ticketPoints,
} from "@/src/data/rules";

import { ensureBootstrapAdmin } from "../src/db/bootstrap";
import { businessDate } from "../src/lib/time";
import { createTestApp, type TestApp, type TestClient, type TestResponse } from "./helpers/app";
import { testEnv } from "./helpers/env";
import { PENDING_ROUTES } from "./helpers/pending";

/**
 * The first day of the pilot, end to end, through the real app and nothing else: every step is an
 * HTTP request from the browser of the person who would make it. No factory writes a row. The one
 * thing done outside HTTP is what the process does at boot: creating the first admin from
 * `BOOTSTRAP_ADMIN_*`.
 *
 * The steps run in order and share what the day leaves behind; each `it` is one moment of it.
 * Where two modules meet (sign-up → counter QR → purchase → redemption → reversal → reset →
 * panel → campaign → events → a redemption started at the till and its void) the assertion is on
 * what the OTHER side then sees.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const STORE = "calle-93";
const OTHER_STORE = "zona-g";

const BOOT_PASSWORD = "clave-de-arranque-2026";
const ADMIN_PASSWORD = "la brujula apunta al norte 7";
const LEAD_PASSWORD = "encargada de la calle 93 ok";
const CASHIER_PASSWORD = "cajero del turno de manana 5";
const MEMBER_PASSWORD = "mi cafe de las tres 88";
const MEMBER_NEW_PASSWORD = "otra clave para mi cafe 99";

const MEMBER_CEDULA = "1032456789";
const MEMBER_NAME = "Laura Gómez Restrepo";
const RECEIPT = "36725-033-0118";

let t: TestApp;

/** One browser per person, as on the day. */
let adminBrowser: TestClient;
let leadBrowser: TestClient;
let cashierBrowser: TestClient;
let phone: TestClient;
let newPhone: TestClient;

/** What the day leaves behind, step by step. */
const day = {
  policyVersion: "2026-11",
  inviteCode: "",
  leadSetupCode: "",
  cashierSetupCode: "",
  leadId: "",
  cashierId: "",
  memberId: "",
  cashierRef: "",
  firstPurchaseId: "",
  firstPurchaseKey: crypto.randomUUID(),
  redemptionId: "",
  counterRedemptionId: "",
  resetCode: "",
  campaignId: "",
  startedOn: "",
};

/** The body of a call that must have worked; a refusal fails the step naming its code. */
function ok<T>(res: TestResponse<T>, status: number, step: string): T {
  expect(res.status, `${step}: ${res.status} ${res.error?.code ?? ""} ${JSON.stringify(res.error?.fields ?? res.error?.details ?? "")}`).toBe(status);
  return res.body;
}

function refused(res: TestResponse, status: number, code: string, step: string): void {
  expect({ status: res.status, code: res.error?.code }, step).toEqual({ status, code });
}

async function balance(): Promise<number> {
  const row = await t.db.selectFrom("members").select("cerezas").where("id", "=", day.memberId).executeTakeFirstOrThrow();
  return row.cerezas;
}

async function ledgerKinds(): Promise<string[]> {
  const rows = await t.db.selectFrom("cereza_ledger").select(["kind", "delta"]).where("member_id", "=", day.memberId).orderBy("id").execute();
  return rows.map((row) => `${row.kind}:${row.delta}`);
}

/** The member shows the QR of their phone and the till reads it. */
async function scan(member: TestClient, till: TestClient, step: string): Promise<ResolveMemberResponse> {
  const qr = ok(await member.get<CounterTokenResponse>("/me/counter-token"), 200, `${step}: the member's QR`);
  expect(qr.token.startsWith(COUNTER_TOKEN_PREFIX)).toBe(true);
  return ok(await till.post<ResolveMemberResponse>("/counter/members/resolve", { token: qr.token }), 200, `${step}: the till reads it`);
}

beforeAll(async () => {
  t = await createTestApp();
  // The day starts at ten in the morning in Bogotá, tomorrow by the wall clock: far from midnight,
  // so "the same business day" and "the next one" mean what the steps say whenever the suite runs.
  const tomorrow = businessDate(new Date(Date.now() + 24 * HOUR));
  t.clock.advance(new Date(`${tomorrow}T10:00:00-05:00`).getTime() - Date.now());
  day.startedOn = businessDate(t.clock.now());

  adminBrowser = t.client();
  leadBrowser = t.client();
  cashierBrowser = t.client();
  phone = t.client();
  newPhone = t.client();
});

afterAll(() => t.close());

describe("before the doors open", () => {
  it("every route of the contract has a real handler: no stub, and none waiting", () => {
    const missing = (Object.keys(ROUTES) as RouteId[]).filter((id) => t.app.contractRoutes.get(id)?.implemented !== true);
    expect(missing).toEqual([]);
    // the list of a round's routes still being written is empty between rounds
    expect(PENDING_ROUTES).toEqual([]);
  });

  it("the process creates the first admin at boot, who must set their own password before anything else", async () => {
    const env = testEnv({ DATABASE_URL: t.database.url, BOOTSTRAP_ADMIN_USERNAME: "santiago", BOOTSTRAP_ADMIN_PASSWORD: BOOT_PASSWORD });
    expect(await ensureBootstrapAdmin(t.db, env, t.hasher, t.clock.now())).toBe("created");

    const signedIn = ok(await adminBrowser.post<StaffSessionResponse>("/staff/auth/login", { username: "santiago", password: BOOT_PASSWORD }), 200, "admin sign-in");
    expect(signedIn.staff).toMatchObject({ role: "admin", mustChangePassword: true });
    refused(await adminBrowser.get("/admin/stores"), 403, "password_change_required", "the panel is closed until then");

    const changed = ok(
      await adminBrowser.post<StaffSessionResponse>("/staff/auth/password", { currentPassword: BOOT_PASSWORD, newPassword: ADMIN_PASSWORD }),
      200,
      "admin sets their password",
    );
    expect(changed.staff.mustChangePassword).toBe(false);
    ok(await adminBrowser.get("/admin/stores"), 200, "the panel opens");
  });

  it("the admin publishes the policy and marks the pilot store", async () => {
    const before = ok(await t.client().get<ConfigResponse>("/config"), 200, "config");
    expect(before.policy).toBeNull();

    const published = ok(
      await adminBrowser.post<PolicyResponse>("/admin/policies", {
        version: day.policyVersion,
        dataPolicyUrl: "https://libertariocoffee.com/politica-de-datos",
        termsUrl: "https://libertariocoffee.com/terminos-brujula",
      }),
      201,
      "publish policy",
    );
    expect(published.policy.version).toBe(day.policyVersion);

    const store = ok(await adminBrowser.patch<AdminStoreResponse>(`/admin/stores/${STORE}`, { pilot: true }), 200, "mark pilot");
    expect(store.store).toMatchObject({ id: STORE, pilot: true, active: true });

    const config = ok(await t.client().get<ConfigResponse>("/config"), 200, "config");
    expect(config.policy?.version).toBe(day.policyVersion);
    expect(config.stores.find((item) => item.id === STORE)?.pilot).toBe(true);
    expect(config.signup).toEqual({ open: true, inviteRequired: true });
  });

  it("the admin creates a store lead and a cashier, who get a setup code and never a password", async () => {
    const lead = ok(
      // with their own cedula on file: the counter refuses a lead or a cashier without one (0003)
      await adminBrowser.post<StaffSetupCodeResponse>("/admin/staff", { username: "marcela", name: "Marcela Ruiz", role: "store_lead", storeIds: [STORE], cedula: "52.345.678" }),
      201,
      "create lead",
    );
    // the cashier works at two houses, so the session has to choose one
    const cashier = ok(
      await adminBrowser.post<StaffSetupCodeResponse>("/admin/staff", { username: "andres", name: "Andrés Peña", role: "cashier", storeIds: [STORE, OTHER_STORE], cedula: "79.876.543" }),
      201,
      "create cashier",
    );
    expect(lead.staff).toMatchObject({ role: "store_lead", storeIds: [STORE], mustChangePassword: true, hasPassword: true, lastLoginAt: null });
    expect(lead.setupCode).toMatch(/^\S{8}$/);
    expect(cashier.setupCode).not.toBe(lead.setupCode);
    day.leadSetupCode = lead.setupCode;
    day.cashierSetupCode = cashier.setupCode;
    day.leadId = lead.staff.id;
    day.cashierId = cashier.staff.id;

    // nobody signs in with the code as if it were a password
    refused(await t.client().post("/staff/auth/login", { username: "marcela", password: lead.setupCode }), 401, "invalid_credentials", "the code is not a password");
  });

  it("the admin creates the invite code of the cohort", async () => {
    const created = ok(
      await adminBrowser.post<InviteCodeResponse>("/admin/invite-codes", { code: "amigos-93", label: "Invitados Calle 93", maxUses: 2, storeId: STORE }),
      201,
      "create invite",
    );
    expect(created.inviteCode).toMatchObject({ code: "AMIGOS-93", uses: 0, maxUses: 2, active: true, storeId: STORE });
    day.inviteCode = created.inviteCode.code;
  });

  it("the lead and the cashier set their first passwords with their codes, and that signs them in", async () => {
    refused(
      await leadBrowser.post("/staff/auth/password", { username: "marcela", setupCode: day.cashierSetupCode, newPassword: LEAD_PASSWORD }),
      400,
      "reset_code_invalid",
      "somebody else's code",
    );
    const lead = ok(
      await leadBrowser.post<StaffSessionResponse>("/staff/auth/password", { username: "marcela", setupCode: day.leadSetupCode, newPassword: LEAD_PASSWORD }),
      200,
      "lead first password",
    );
    // one store: the session already works there
    expect(lead.staff).toMatchObject({ role: "store_lead", storeId: STORE, mustChangePassword: false });
    refused(
      await t.client().post("/staff/auth/password", { username: "marcela", setupCode: day.leadSetupCode, newPassword: "otra clave cualquiera 1" }),
      400,
      "reset_code_invalid",
      "a code works once",
    );

    const cashier = ok(
      await cashierBrowser.post<StaffSessionResponse>("/staff/auth/password", { username: "andres", setupCode: day.cashierSetupCode, newPassword: CASHIER_PASSWORD }),
      200,
      "cashier first password",
    );
    expect(cashier.staff).toMatchObject({ role: "cashier", storeId: null, mustChangePassword: false });
    expect(cashier.staff.stores.map((store) => store.id).sort()).toEqual([STORE, OTHER_STORE].sort());
    // the shift ends; the next step is a sign-in like any other morning
    expect((await cashierBrowser.post("/staff/auth/logout")).status).toBe(204);
    refused(await cashierBrowser.get("/staff/me"), 401, "unauthenticated", "signed out");
  });
});

describe("a guest becomes a member", () => {
  const form = () => ({
    name: MEMBER_NAME,
    cedula: "1.032.456.789",
    password: MEMBER_PASSWORD,
    policyVersion: day.policyVersion,
    consents: { adult: true, data_treatment: true, terms: true, personalisation: false, marketing_whatsapp: false, marketing_email: false, marketing_sms: false },
  });

  it("signs up with the invite code: 100 cerezas, the two welcome stamps and a session", async () => {
    refused(await phone.post("/auth/signup", form()), 403, "invite_required", "no code");
    refused(await phone.post("/auth/signup", { ...form(), inviteCode: "NO-EXISTE" }), 403, "invite_invalid", "a wrong code");
    refused(await phone.post("/auth/signup", { ...form(), inviteCode: day.inviteCode, password: `clave ${MEMBER_CEDULA}` }), 422, "weak_password", "the cedula as password");

    const signed = ok(await phone.post<MemberSessionResponse>("/auth/signup", { ...form(), inviteCode: day.inviteCode.toLowerCase() }), 201, "sign-up");
    expect(signed.member).toMatchObject({
      name: MEMBER_NAME,
      cedulaMasked: "•••• 6789",
      cerezas: WELCOME_BONUS,
      stampCount: WELCOME_STAMPS,
      verificationLevel: 0,
      level: { earned: "rumbo", held: "rumbo" },
      // the cohort's house, from the invite
      homeStoreId: STORE,
      // 0016: the small rewards are open from the start; only the bag waits for the cedula
      canRedeem: true,
      activeRedemptionId: null,
    });
    expect(signed.member.consents.terms.granted).toBe(true);
    expect(signed.member.consents.terms.policyVersion).toBe(day.policyVersion);
    expect(signed.member.consents.personalisation.granted).toBe(false);
    day.memberId = signed.member.id;

    expect(await ledgerKinds()).toEqual([`welcome:${WELCOME_BONUS}`]);
    const home = ok(await phone.get<HomeDocument>("/me/home"), 200, "home");
    expect(home.member.cerezas).toBe(100);
    expect(home.stamps.map((stamp) => stamp.key).sort()).toEqual(["welcome:1", "welcome:2"]);
    expect(home.campaign).toBeNull();

    // the admin's list shows the use
    const invites = ok(await adminBrowser.get<{ items: InviteCodeResponse["inviteCode"][] }>("/admin/invite-codes"), 200, "invites");
    expect(invites.items.find((item) => item.code === day.inviteCode)?.uses).toBe(1);
    // the same cedula again, from another phone with a valid code, is told so
    refused(await t.client().post("/auth/signup", { ...form(), inviteCode: day.inviteCode }), 409, "cedula_taken", "a second account");
  });

  it("cannot hold the bag yet: the cedula has not been seen at the counter (0016: the small rewards do not wait)", async () => {
    refused(await phone.post("/me/redemptions", { rewardId: "bagPaz" }, { idempotencyKey: true }), 403, "verification_required", "level 0");
  });

  it("adds a phone to recover the account later", async () => {
    const added = ok(await phone.post<AddContactResponse>("/me/contacts", { kind: "phone", value: "300 123 4567" }), 201, "contact");
    expect(added.contact).toMatchObject({ kind: "phone", masked: "•••• 4567", verified: false });
  });
});

describe("the first purchase at the counter", () => {
  it("the cashier signs in and has to pick the store before the till works", async () => {
    refused(await cashierBrowser.post("/staff/auth/login", { username: "andres", password: "no es esta clave" }), 401, "invalid_credentials", "wrong password");
    const signedIn = ok(await cashierBrowser.post<StaffSessionResponse>("/staff/auth/login", { username: "andres", password: CASHIER_PASSWORD }), 200, "cashier sign-in");
    expect(signedIn.staff.storeId).toBeNull();
    refused(await cashierBrowser.get("/counter/today"), 409, "store_required", "no store yet");
    refused(await cashierBrowser.put("/staff/me/store", { storeId: "usaquen" }), 403, "store_scope", "not one of theirs");

    // the other house is theirs, but it is not in the pilot: the member is found, the purchase is not taken
    ok(await cashierBrowser.put<StaffSessionResponse>("/staff/me/store", { storeId: OTHER_STORE }), 200, "pick the other store");
    const there = await scan(phone, cashierBrowser, "at the other house");
    refused(
      await cashierBrowser.post("/counter/purchases", { memberRef: there.memberRef, receiptRef: RECEIPT, amountCop: 50_000 }, { idempotencyKey: true }),
      403,
      "store_not_pilot",
      "not a pilot store",
    );

    const picked = ok(await cashierBrowser.put<StaffSessionResponse>("/staff/me/store", { storeId: STORE }), 200, "pick the pilot store");
    expect(picked.staff.storeId).toBe(STORE);
    // the reference from the other house is no good here
    refused(
      await cashierBrowser.post("/counter/purchases", { memberRef: there.memberRef, receiptRef: RECEIPT, amountCop: 50_000 }, { idempotencyKey: true }),
      400,
      "member_ref_invalid",
      "a reference of another store",
    );
  });

  it("resolves the member by the QR of their phone", async () => {
    const found = await scan(phone, cashierBrowser, "first visit");
    expect(found.identifiedBy).toBe("qr");
    expect(found.member).toMatchObject({
      firstName: "Laura",
      lastInitial: "G.",
      cedulaLast4: "6789",
      cerezas: 100,
      level: "rumbo",
      verificationLevel: 0,
      isNew: true,
      firstTimeAtStore: true,
      purchasesToday: 0,
      canRedeem: true,
      activeRedemption: null,
    });
    // nothing the counter could copy down
    expect(JSON.stringify(found)).not.toContain(MEMBER_CEDULA);
    expect(JSON.stringify(found)).not.toContain(day.memberId);
    day.cashierRef = found.memberRef;
  });

  it("COP 50.000 earn 50 cerezas for the ticket and 20 for the first stamp of the house: 170 with the welcome", async () => {
    // The rule: `ticketPoints` in src/data/rules.ts, one cereza per COP 1.000 of the printed total
    // (PESOS_PER_POINT), rounded down per ticket; and STAMP_BONUS for the place stamp, because it is
    // the member's first time at this house.
    expect(ticketPoints({ amountCop: 50_000 })).toEqual({ base: 50_000 / PESOS_PER_POINT, grainBonus: 0, prepaidBonus: 0, total: 50 });

    const res = ok(
      await cashierBrowser.post<RegisterPurchaseResponse>(
        "/counter/purchases",
        { memberRef: day.cashierRef, receiptRef: `Orden ${RECEIPT}`, amountCop: 50_000 },
        { idempotencyKey: day.firstPurchaseKey },
      ),
      201,
      "register the purchase",
    );
    expect(res.earned).toEqual({ base: 50, grainBonus: 0, prepaidBonus: 0, stampBonus: STAMP_BONUS, total: 70, debtPaid: 0 });
    expect(res.purchase).toMatchObject({ storeId: STORE, receiptRef: "367250330118", amountCop: 50_000, cerezasEarned: 50, stampBonus: 20, stampsEarned: 1, status: "posted", identifiedBy: "qr", reversible: true });
    expect(res.purchase.businessDate).toBe(day.startedOn);
    expect(res.stamps.map((stamp) => stamp.key)).toEqual([placeStampKey(STORE)]);
    expect(res.member).toMatchObject({ cerezas: 170, isNew: false, firstTimeAtStore: false, purchasesToday: 1 });
    day.firstPurchaseId = res.purchase.id;

    expect(await ledgerKinds()).toEqual(["welcome:100", "purchase:50", "stamp_bonus:20"]);
  });

  it("the member's phone learns it from the ledger: cerezas pour in and the stamp is news", async () => {
    const me = ok(await phone.get<MemberSessionResponse>("/me"), 200, "me");
    expect(me.member).toMatchObject({ cerezas: 170, stampCount: 3, visits: 1 });
    const firstRow = (await t.db.selectFrom("cereza_ledger").select("id").where("member_id", "=", day.memberId).orderBy("id").limit(1).executeTakeFirstOrThrow()).id;
    const home = ok(await phone.get<HomeDocument>("/me/home", { query: { since: firstRow } }), 200, "home since the welcome");
    expect(home.news).toMatchObject({ earned: 70, levelUp: null });
    expect(home.news?.stamps.map((stamp) => stamp.key)).toEqual([placeStampKey(STORE)]);
    expect(home.ledger.map((row) => row.kind)).toEqual(["stamp_bonus", "purchase", "welcome"]);
  });

  it("the same form sent again (same Idempotency-Key) answers the same purchase and moves nothing", async () => {
    const again = ok(
      await cashierBrowser.post<RegisterPurchaseResponse>(
        "/counter/purchases",
        { memberRef: day.cashierRef, receiptRef: `Orden ${RECEIPT}`, amountCop: 50_000 },
        { idempotencyKey: day.firstPurchaseKey },
      ),
      201,
      "the retry",
    );
    expect(again.purchase.id).toBe(day.firstPurchaseId);
    expect(again.earned.total).toBe(70);
    expect(again.member.cerezas).toBe(170);
    expect(await balance()).toBe(170);
    expect(await ledgerKinds()).toHaveLength(3);
    // the same key for another amount is a different request
    refused(
      await cashierBrowser.post("/counter/purchases", { memberRef: day.cashierRef, receiptRef: RECEIPT, amountCop: 60_000 }, { idempotencyKey: day.firstPurchaseKey }),
      409,
      "idempotency_key_reused",
      "same key, other amount",
    );
  });

  it("the same receipt cannot earn twice, however it is typed", async () => {
    for (const spelling of [RECEIPT, "Orden 36725-33-118", "36725 033 0118"]) {
      refused(
        await cashierBrowser.post("/counter/purchases", { memberRef: day.cashierRef, receiptRef: spelling, amountCop: 50_000 }, { idempotencyKey: true }),
        409,
        "receipt_already_registered",
        `the receipt again as "${spelling}"`,
      );
    }
    // bare digits are not an Odoo reference at all (0003): refused before anything is looked up
    refused(
      await cashierBrowser.post("/counter/purchases", { memberRef: day.cashierRef, receiptRef: "0367250330118", amountCop: 50_000 }, { idempotencyKey: true }),
      422,
      "receipt_format_invalid",
      "the receipt as bare digits",
    );
    expect(await balance()).toBe(170);
    const today = ok(await cashierBrowser.get<CounterTodayResponse>("/counter/today"), 200, "today");
    expect(today.totals).toEqual({ purchases: 1, reversed: 0, amountCop: 50_000, cerezas: 70, byQr: 1, byCedula: 0, redemptions: 0, cerezasRedeemed: 0 });
  });
});

describe("cédula vista, and the first reward", () => {
  it("only the lead marks the cedula as seen, with the document in hand", async () => {
    refused(await cashierBrowser.post("/counter/members/id-seen", { memberRef: day.cashierRef, cedula: MEMBER_CEDULA }), 403, "forbidden", "a cashier");

    // the lead types the number from the document
    const found = ok(await leadBrowser.post<ResolveMemberResponse>("/counter/members/resolve", { cedula: "1.032.456.789" }), 200, "the lead finds the member");
    expect(found.identifiedBy).toBe("cedula");
    refused(await leadBrowser.post("/counter/members/id-seen", { memberRef: found.memberRef, cedula: "1032456780" }), 422, "cedula_mismatch", "another number");
    // a reference issued to the cashier is not the lead's
    refused(await leadBrowser.post("/counter/members/id-seen", { memberRef: day.cashierRef, cedula: MEMBER_CEDULA }), 400, "member_ref_invalid", "the cashier's reference");

    const seen = ok(await leadBrowser.post<CounterMemberResponse>("/counter/members/id-seen", { memberRef: found.memberRef, cedula: MEMBER_CEDULA }), 200, "cedula seen");
    expect(seen.member).toMatchObject({ verificationLevel: 1, canRedeem: true });

    const me = ok(await phone.get<MemberSessionResponse>("/me"), 200, "me");
    expect(me.member).toMatchObject({ verificationLevel: 1, canRedeem: true });
    expect(me.member.nudges).not.toContain("show_cedula_at_counter");
  });

  it("the member holds a reward: the cerezas leave the balance at once", async () => {
    const reward = rewardById("invite");
    expect(reward?.points).toBe(150);
    const key = crypto.randomUUID();
    const held = ok(await phone.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: key }), 201, "hold");
    expect(held.redemption).toMatchObject({ rewardId: "invite", cost: 150, status: "held" });
    expect(held.member).toMatchObject({ cerezas: 20, activeRedemptionId: held.redemption.id });
    day.redemptionId = held.redemption.id;

    // a double tap takes nothing more; a second reward waits for the first
    const again = ok(await phone.post<CreateRedemptionResponse>("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: key }), 201, "the same tap");
    expect(again.redemption.id).toBe(day.redemptionId);
    expect(await balance()).toBe(20);
    refused(await phone.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true }), 409, "redemption_already_active", "a second hold");
  });

  it("the cashier sees the reward waiting and hands it over", async () => {
    const found = await scan(phone, cashierBrowser, "the member comes back to the till");
    expect(found.member.activeRedemption).toMatchObject({ id: day.redemptionId, rewardId: "invite", status: "held" });
    expect(found.member.cerezas).toBe(20);
    day.cashierRef = found.memberRef;

    const handed = ok(
      await cashierBrowser.post<ConsumeRedemptionResponse>("/counter/redemptions/consume", { memberRef: found.memberRef, redemptionId: day.redemptionId }),
      200,
      "hand over",
    );
    expect(handed.redemption).toMatchObject({ status: "consumed", consumedStoreId: STORE });
    expect(handed.member.activeRedemption).toBeNull();
    // the answer was lost on the way: the same tap again is the same answer, not "it failed"
    const twice = ok(
      await cashierBrowser.post<ConsumeRedemptionResponse>("/counter/redemptions/consume", { memberRef: found.memberRef, redemptionId: day.redemptionId }),
      200,
      "hand over, again",
    );
    expect(twice.redemption.consumedAt).toBe(handed.redemption.consumedAt);

    // the phone learns it by the hold going away; the cerezas stay spent and cannot be taken back
    const me = ok(await phone.get<MemberSessionResponse>("/me"), 200, "me");
    expect(me.member).toMatchObject({ cerezas: 20, activeRedemptionId: null });
    refused(await phone.delete(`/me/redemptions/${day.redemptionId}`), 409, "redemption_not_active", "cancel after the hand-over");
    expect(await ledgerKinds()).toEqual(["welcome:100", "purchase:50", "stamp_bonus:20", "redemption:-150"]);
  });
});

describe("mistakes at the till are reversed, inside the time each person has", () => {
  let wrongAmount = "";
  let late = "";

  it("the cashier undoes their own entry within fifteen minutes", async () => {
    const posted = ok(
      await cashierBrowser.post<RegisterPurchaseResponse>("/counter/purchases", { memberRef: day.cashierRef, receiptRef: "36725-033-0119", amountCop: 12_000 }, { idempotencyKey: true }),
      201,
      "second purchase",
    );
    // no stamp this time: the house is not new any more
    expect(posted.earned).toEqual({ base: 12, grainBonus: 0, prepaidBonus: 0, stampBonus: 0, total: 12, debtPaid: 0 });
    expect(posted.member.cerezas).toBe(32);
    wrongAmount = posted.purchase.id;

    refused(await cashierBrowser.post(`/counter/purchases/${wrongAmount}/reverse`, { reason: "other" }), 422, "reason_required", "`other` without a note");
    const undone = ok(await cashierBrowser.post<PurchaseResponse>(`/counter/purchases/${wrongAmount}/reverse`, { reason: "wrong_amount" }), 200, "the cashier reverses");
    expect(undone.purchase).toMatchObject({ status: "reversed", reversible: false });
    expect(undone.purchase.reversal).toMatchObject({ reason: "wrong_amount", cerezasReversed: 12, shortfall: 0 });
    expect(await balance()).toBe(20);
    refused(await cashierBrowser.post(`/counter/purchases/${wrongAmount}/reverse`, { reason: "wrong_amount" }), 409, "already_reversed", "twice");

    // the receipt is free again: the right amount can be registered with it
    const right = ok(
      await cashierBrowser.post<RegisterPurchaseResponse>("/counter/purchases", { memberRef: day.cashierRef, receiptRef: "36725-033-0119", amountCop: 8_000 }, { idempotencyKey: true }),
      201,
      "the same receipt with the right amount",
    );
    expect(right.member.cerezas).toBe(28);
    late = right.purchase.id;
  });

  it("after fifteen minutes the cashier cannot; the lead can, the same business day", async () => {
    t.clock.advance((CASHIER_REVERSAL_MINUTES + 1) * MINUTE);
    refused(await cashierBrowser.post(`/counter/purchases/${late}/reverse`, { reason: "refund" }), 403, "reversal_window_closed", "the cashier, too late");
    expect(await balance()).toBe(28);

    const store = ok(await leadBrowser.get<CounterTodayResponse>("/counter/today", { query: { scope: "store" } }), 200, "the lead's list of the store");
    expect(store.entries.find((entry) => entry.id === late)).toMatchObject({ reversible: true, staff: { id: day.cashierId } });
    refused(await cashierBrowser.get("/counter/today", { query: { scope: "store" } }), 403, "forbidden", "the store's list is not the cashier's");

    const undone = ok(await leadBrowser.post<PurchaseResponse>(`/counter/purchases/${late}/reverse`, { reason: "refund" }), 200, "the lead reverses");
    expect(undone.purchase.reversal).toMatchObject({ reason: "refund", cerezasReversed: 8, by: { id: day.leadId } });
    expect(await balance()).toBe(20);

    const mine = ok(await cashierBrowser.get<CounterTodayResponse>("/counter/today"), 200, "the cashier's day");
    // the reward the cashier handed over this morning is theirs too
    expect(mine.totals).toEqual({ purchases: 1, reversed: 2, amountCop: 50_000, cerezas: 70, byQr: 1, byCedula: 0, redemptions: 1, cerezasRedeemed: 150 });
  });
});

describe("the member forgets the password", () => {
  it("the cashier cannot issue a reset; the lead does, with the three checks, and gets a code, never a password", async () => {
    const checks = { originalDocument: true, photoMatches: true, nameMatches: true };
    refused(await cashierBrowser.post("/counter/password-resets", { cedula: MEMBER_CEDULA, checks }), 403, "forbidden", "a cashier");
    refused(await leadBrowser.post("/counter/password-resets", { cedula: MEMBER_CEDULA, checks: { ...checks, photoMatches: false } }), 422, "checks_incomplete", "a check missing");

    const issued = ok(await leadBrowser.post<CounterPasswordResetResponse>("/counter/password-resets", { cedula: MEMBER_CEDULA, checks }), 201, "reset code");
    expect(issued.code).toMatch(/^\S{8}$/);
    expect(issued.memberFirstName).toBe("Laura");
    day.resetCode = issued.code;

    // issuing the code signed the lost phone out at once
    refused(await phone.get("/me"), 401, "unauthenticated", "the old phone");
  });

  it("the member sets a new password with the code on another phone, and is signed in", async () => {
    refused(
      await newPhone.post("/auth/password-reset/consume", { cedula: MEMBER_CEDULA, code: "AAAAAAAA", newPassword: MEMBER_NEW_PASSWORD }),
      400,
      "reset_code_invalid",
      "a wrong code",
    );
    const res = await newPhone.post<MemberSessionResponse>("/auth/password-reset/consume", { cedula: MEMBER_CEDULA, code: day.resetCode, newPassword: MEMBER_NEW_PASSWORD });
    const signed = ok(res, 200, "consume the code");
    expect(signed.member).toMatchObject({ id: day.memberId, cerezas: 20, canRedeem: false });
    const frozenUntil = new Date(signed.member.redemptionsFrozenUntil ?? 0).getTime();
    expect(Math.abs(frozenUntil - (t.clock.now().getTime() + RESET_FREEZE_HOURS * HOUR))).toBeLessThan(MINUTE);
    ok(await newPhone.get("/me"), 200, "the new phone is signed in");

    refused(
      await t.client().post("/auth/password-reset/consume", { cedula: MEMBER_CEDULA, code: day.resetCode, newPassword: "y otra clave mas 123" }),
      400,
      "reset_code_invalid",
      "the code again",
    );
  });

  it("the old password is dead and the new one signs in", async () => {
    refused(await phone.post("/auth/login", { cedula: MEMBER_CEDULA, password: MEMBER_PASSWORD }), 401, "invalid_credentials", "the old password");
    const back = ok(await phone.post<MemberSessionResponse>("/auth/login", { cedula: "1.032.456.789", password: MEMBER_NEW_PASSWORD }), 200, "the new password");
    expect(back.member.id).toBe(day.memberId);
    // both phones are the member's now
    ok(await newPhone.get("/me"), 200, "the other phone stays in");
  });

  it("redemptions rest for a day after a reset", async () => {
    const res = await phone.post("/me/redemptions", { rewardId: "invite" }, { idempotencyKey: true });
    refused(res, 403, "redemptions_frozen", "a hold inside the 24 hours");
    expect(res.error?.details?.until).toEqual(expect.any(String));
    const found = await scan(phone, cashierBrowser, "the counter sees the freeze");
    expect(found.member).toMatchObject({ canRedeem: false });
    expect(found.member.redemptionsFrozenUntil).toEqual(expect.any(String));
    day.cashierRef = found.memberRef;
  });
});

describe("the admin's afternoon", () => {
  it("finds the member by the exact cedula and by name, and never by a piece of the number", async () => {
    const byCedula = ok(await adminBrowser.post<AdminMemberSearchResponse>("/admin/members/search", { cedula: MEMBER_CEDULA }), 200, "search by cedula");
    expect(byCedula.items).toHaveLength(1);
    expect(byCedula.items[0]).toMatchObject({ id: day.memberId, name: MEMBER_NAME, cedulaMasked: "•••• 6789", cerezas: 20, verificationLevel: 1, visits: 1, homeStoreId: STORE, status: "active" });
    const byName = ok(await adminBrowser.post<AdminMemberSearchResponse>("/admin/members/search", { name: "gomez laura" }), 200, "search by name");
    expect(byName.items.map((item) => item.id)).toEqual([day.memberId]);
    expect((await adminBrowser.post("/admin/members/search", { name: "6789" })).status).toBe(400);
    refused(await leadBrowser.post("/admin/members/search", { cedula: MEMBER_CEDULA }), 403, "forbidden", "the panel is the admin's");
  });

  it("adjusts the balance with a typed reason, once, however often the form is sent", async () => {
    const key = crypto.randomUUID();
    refused(await adminBrowser.post(`/admin/members/${day.memberId}/adjustments`, { delta: 300, reason: "" }, { idempotencyKey: key }), 422, "reason_required", "no reason");
    const body = { delta: 300, reason: "Cortesía por la espera del primer día" };
    const adjusted = ok(await adminBrowser.post<AdjustCerezasResponse>(`/admin/members/${day.memberId}/adjustments`, body, { idempotencyKey: key }), 201, "adjust");
    expect(adjusted.entry).toMatchObject({ kind: "adjustment", delta: 300, balanceAfter: 320, note: body.reason });
    expect(adjusted.member.cerezas).toBe(320);
    const again = ok(await adminBrowser.post<AdjustCerezasResponse>(`/admin/members/${day.memberId}/adjustments`, body, { idempotencyKey: key }), 201, "adjust, again");
    expect(again.entry.id).toBe(adjusted.entry.id);
    expect(await balance()).toBe(320);

    // the member's phone sees it as a line of its own, and it is not "earned" news
    const home = ok(await phone.get<HomeDocument>("/me/home"), 200, "home");
    expect(home.member.cerezas).toBe(320);
    expect(home.ledger[0]).toMatchObject({ kind: "adjustment", delta: 300, balanceAfter: 320 });
    // the typed reason is the panel's: it does not travel to the phone
    expect(JSON.stringify(home)).not.toContain("Cortesía por la espera");
  });

  it("reads the member's file: the books of the whole day in one place", async () => {
    const profile = ok(await adminBrowser.get<AdminMemberProfile>(`/admin/members/${day.memberId}`), 200, "profile");
    expect(profile.member).toMatchObject({ id: day.memberId, cerezas: 320, verificationLevel: 1, idSeenBy: { id: day.leadId } });
    expect(profile.member.contacts.map((contact) => contact.masked)).toEqual(["•••• 4567"]);
    expect(profile.ledger.map((row) => `${row.kind}:${row.delta}`).reverse()).toEqual([
      "welcome:100",
      "purchase:50",
      "stamp_bonus:20",
      "redemption:-150",
      "purchase:12",
      "reversal:-12",
      "purchase:8",
      "reversal:-8",
      "adjustment:300",
    ]);
    expect(profile.purchases.map((purchase) => purchase.status).sort()).toEqual(["posted", "reversed", "reversed"]);
    expect(profile.redemptions.map((redemption) => redemption.status)).toEqual(["consumed"]);
    expect(profile.stamps.map((stamp) => stamp.key).sort()).toEqual([placeStampKey(STORE), "welcome:1", "welcome:2"].sort());
    expect(profile.consents.filter((consent) => consent.granted).map((consent) => consent.purpose).sort()).toEqual(["adult", "data_treatment", "terms"]);
  });

  it("sees the team as it is and the reward that was handed over, with who handed it", async () => {
    const staff = ok(await adminBrowser.get<{ items: AdminStaffResponse["staff"][] }>("/admin/staff"), 200, "staff");
    const byName = new Map(staff.items.map((item) => [item.username, item]));
    expect(byName.get("andres")).toMatchObject({ role: "cashier", active: true, mustChangePassword: false, hasPassword: true, storeIds: [STORE, OTHER_STORE].sort() });
    expect(byName.get("andres")?.lastLoginAt).toEqual(expect.any(String));
    expect(byName.get("marcela")).toMatchObject({ role: "store_lead", mustChangePassword: false, storeIds: [STORE] });
    expect(byName.get("santiago")).toMatchObject({ role: "admin", mustChangePassword: false, storeIds: [] });

    const redemptions = ok(await adminBrowser.get<Page<AdminRedemptionRow>>("/admin/redemptions", { query: { status: "consumed" } }), 200, "redemptions");
    expect(redemptions.items).toHaveLength(1);
    expect(redemptions.items[0]).toMatchObject({ id: day.redemptionId, memberId: day.memberId, memberName: MEMBER_NAME, consumedStoreId: STORE, consumedBy: { id: day.cashierId, name: "Andrés Peña" } });
  });

  it("reads the summary: it adds up to the ledger", async () => {
    const summary = ok(await adminBrowser.get<AdminSummaryResponse>("/admin/summary"), 200, "summary");
    expect(summary.to).toBe(day.startedOn);
    expect(summary.totals).toMatchObject({
      signups: 1,
      identifiedPurchases: 1,
      purchaseAmountCop: 50_000,
      // welcome 100 + ticket 50 + stamp 20 + (12 − 12) + (8 − 8) + adjustment 300
      cerezasIssued: 470,
      cerezasRedeemed: 150,
      redemptions: 1,
      reversals: 2,
      members: 1,
      membersCedulaSeen: 1,
      cerezasOutstanding: 320,
    });
    expect(summary.totals.cerezasIssued - summary.totals.cerezasRedeemed).toBe(await balance());
    expect(summary.byDay.at(-1)).toMatchObject({ date: day.startedOn, signups: 1, identifiedPurchases: 1, reversals: 2, redemptions: 1 });
    expect(summary.byStore.find((store) => store.storeId === STORE)).toMatchObject({ identifiedPurchases: 1, purchaseAmountCop: 50_000, redemptions: 1, byQr: 1, byCedula: 0 });
  });

  it("reads the audit log: who did what to this member, and not one cedula, code or password in it", async () => {
    const page = ok(
      await adminBrowser.get<Page<AuditRow>>("/admin/audit", { query: { targetType: "member", targetId: day.memberId, limit: "200" } }),
      200,
      "audit of the member",
    );
    const actions = page.items.map((row) => row.action);
    for (const action of [
      "member.signup",
      "member.contact_added",
      "counter.member_resolved",
      "member.id_seen",
      "member.password_reset_issued",
      "member.password_reset_consumed",
      "admin.member_searched",
      "member.adjusted",
      "admin.member_viewed",
    ]) {
      expect(actions, action).toContain(action);
    }
    const idSeen = page.items.find((row) => row.action === "member.id_seen");
    expect(idSeen).toMatchObject({ actorType: "staff", actorId: day.leadId, actorName: "Marcela Ruiz", actorRole: "store_lead", storeId: STORE });

    const purchases = ok(await adminBrowser.get<Page<AuditRow>>("/admin/audit", { query: { action: "purchase.reversed" } }), 200, "audit of the reversals");
    expect(purchases.items.map((row) => row.actorId).sort()).toEqual([day.cashierId, day.leadId].sort());

    const everything = JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute()) + t.logText();
    for (const secret of [MEMBER_CEDULA, "1.032.456.789", MEMBER_PASSWORD, MEMBER_NEW_PASSWORD, CASHIER_PASSWORD, LEAD_PASSWORD, ADMIN_PASSWORD, BOOT_PASSWORD, day.resetCode, day.leadSetupCode, day.cashierSetupCode, "3001234567", MEMBER_NAME]) {
      expect(everything.includes(secret), `"${secret.slice(0, 4)}…" in the audit log or the logs`).toBe(false);
    }
  });
});

describe("a message from the house", () => {
  const seen = (type: "campaign_shown" | "campaign_tapped" | "campaign_dismissed") => ({ id: crypto.randomUUID(), type, at: t.clock.now().toISOString(), campaignId: day.campaignId });

  it("the admin writes a campaign; a draft shows nowhere, and neither does an active one while the switch is off", async () => {
    const created = ok(
      await adminBrowser.post<CampaignResponse>("/admin/campaigns", {
        name: "Bienvenida piloto",
        surface: "home_card",
        content: { es: { kicker: "Nuevo", title: "Ya estás en Brújula", body: "Muestra tu código en la barra y suma cerezas.", ctaLabel: "Ver la carta" }, en: { title: "You are in", body: "Show your code at the counter." } },
        ctaRoute: "/menu",
        audience: { storeIds: [STORE], minVerificationLevel: 1 },
        maxImpressionsPerMember: 2,
      }),
      201,
      "create campaign",
    );
    expect(created.campaign).toMatchObject({ status: "draft", stats: { membersShown: 0, shown: 0, tapped: 0, dismissed: 0 } });
    day.campaignId = created.campaign.id;
    expect(ok(await phone.get<HomeDocument>("/me/home"), 200, "home").campaign).toBeNull();

    const active = ok(await adminBrowser.post<CampaignResponse>(`/admin/campaigns/${day.campaignId}/status`, { status: "active" }), 200, "activate");
    expect(active.campaign.status).toBe("active");
    // `campaigns` is off on Monday: nothing reaches Home until the admin throws the switch
    expect(ok(await phone.get<HomeDocument>("/me/home"), 200, "home").campaign).toBeNull();
    const flag = ok(await adminBrowser.put<FlagResponse>("/admin/flags/campaigns", { enabled: true }), 200, "switch campaigns on");
    expect(flag.flag).toMatchObject({ key: "campaigns", enabled: true });
  });

  it("the member's Home shows it at once, in their language, until the cap of two impressions", async () => {
    // the very next request: the switch does not wait for the ten seconds of the cache
    const home = ok(await phone.get<HomeDocument>("/me/home"), 200, "home");
    expect(home.campaign).toEqual({
      id: day.campaignId,
      surface: "home_card",
      content: { kicker: "Nuevo", title: "Ya estás en Brújula", body: "Muestra tu código en la barra y suma cerezas.", ctaLabel: "Ver la carta" },
      ctaRoute: "/menu",
      imageKey: null,
    });

    expect(ok(await phone.post<EventsResponse>("/me/events", { events: [seen("campaign_shown")] }), 202, "first impression").accepted).toBe(1);
    expect(ok(await phone.get<HomeDocument>("/me/home"), 200, "home").campaign?.id).toBe(day.campaignId);
    // the second impression and a tap arrive together, and the batch is delivered twice by a nervous network
    const batch = { events: [seen("campaign_shown"), seen("campaign_tapped")] };
    ok(await newPhone.post<EventsResponse>("/me/events", batch), 202, "second impression");
    ok(await newPhone.post<EventsResponse>("/me/events", batch), 202, "the same batch again");
    expect(ok(await phone.get<HomeDocument>("/me/home"), 200, "home").campaign).toBeNull();
  });

  it("the admin reads its numbers", async () => {
    const got = ok(await adminBrowser.get<CampaignResponse>(`/admin/campaigns/${day.campaignId}`), 200, "campaign");
    expect(got.campaign.stats).toEqual({ membersShown: 1, shown: 2, tapped: 1, dismissed: 0 });
    const list = ok(await adminBrowser.get<{ items: CampaignView[] }>("/admin/campaigns"), 200, "campaigns");
    expect(list.items.map((item) => item.id)).toEqual([day.campaignId]);
    const paused = ok(await adminBrowser.post<CampaignResponse>(`/admin/campaigns/${day.campaignId}/status`, { status: "paused" }), 200, "pause");
    expect(paused.campaign.status).toBe("paused");
  });
});

describe("what the app tells the house about its use", () => {
  const usage = (type: string, extra: Record<string, unknown> = {}) => ({ id: crypto.randomUUID(), type, at: t.clock.now().toISOString(), surface: "/home", ...extra });
  const stored = async () => (await t.db.selectFrom("member_events").select("type").where("member_id", "=", day.memberId).orderBy("id").execute()).map((row) => row.type);

  it("without the personalisation consent the events are accepted and dropped", async () => {
    const res = ok(await phone.post<EventsResponse>("/me/events", { events: [usage("app_open"), usage("screen_view")] }), 202, "events without consent");
    expect(res.accepted).toBe(2);
    expect(await stored()).toEqual([]);
  });

  it("with it they are stored, once each; withdrawing it erases them", async () => {
    const granted = ok(await phone.put<MemberSessionResponse>("/me/consents/personalisation", { granted: true }), 200, "grant");
    expect(granted.member.consents.personalisation).toMatchObject({ granted: true, policyVersion: day.policyVersion });

    const batch = { events: [usage("app_open"), usage("item_view", { itemId: "cappuccino", section: "espresso", storeId: STORE, props: { position: 2, fromSearch: false } })] };
    expect(ok(await phone.post<EventsResponse>("/me/events", batch), 202, "events with consent").accepted).toBe(2);
    ok(await phone.post<EventsResponse>("/me/events", batch), 202, "the same batch again");
    expect(await stored()).toEqual(["app_open", "item_view"]);
    // a typed search, a cedula or an email never get in, whatever the consent says
    expect((await phone.post("/me/events", { events: [usage("search", { props: { query: "capuchino grande" } })] })).status).toBe(400);
    expect((await phone.post("/me/events", { events: [usage("screen_view", { itemId: MEMBER_CEDULA })] })).status).toBe(400);

    const exported = ok(await phone.get<MemberExport>("/me/export"), 200, "export");
    expect(exported.events.map((event) => event.type)).toEqual(["app_open", "item_view"]);
    expect(exported.ledger).toHaveLength(9);
    expect(exported.purchases).toHaveLength(3);

    const withdrawn = ok(await phone.put<MemberSessionResponse>("/me/consents/personalisation", { granted: false }), 200, "withdraw");
    expect(withdrawn.member.consents.personalisation.granted).toBe(false);
    expect(await stored()).toEqual([]);
    ok(await phone.post<EventsResponse>("/me/events", { events: [usage("app_open")] }), 202, "after the withdrawal");
    expect(await stored()).toEqual([]);
  });
});

describe("the switches and the brakes", () => {
  it("with `earn_counter` off the till registers nothing", async () => {
    ok(await adminBrowser.put<FlagResponse>("/admin/flags/earn_counter", { enabled: false }), 200, "switch earning off");
    const res = await cashierBrowser.post("/counter/purchases", { memberRef: day.cashierRef, receiptRef: "36725-033-0120", amountCop: 20_000 }, { idempotencyKey: true });
    refused(res, 403, "feature_off", "a purchase with the switch off");
    expect(res.error?.details?.flag).toBe("earn_counter");
    // the app is told too, so it can hide what is off
    expect(ok(await t.client().get<ConfigResponse>("/config"), 200, "config").flags.earn_counter).toBe(false);
    ok(await adminBrowser.put<FlagResponse>("/admin/flags/earn_counter", { enabled: true }), 200, "switch earning on");
    expect(await balance()).toBe(320);
  });

  it("in maintenance nothing changes, reads and sign-ins still work, and the admin can switch it off", async () => {
    ok(await adminBrowser.put<FlagResponse>("/admin/flags/maintenance", { enabled: true }), 200, "maintenance on");
    refused(await phone.patch("/me", { locale: "en" }), 503, "maintenance", "a change during maintenance");
    refused(await cashierBrowser.post("/counter/members/resolve", { cedula: MEMBER_CEDULA }), 503, "maintenance", "the till during maintenance");
    ok(await phone.get("/me/home"), 200, "a read during maintenance");
    ok(await t.client().post("/auth/login", { cedula: MEMBER_CEDULA, password: MEMBER_NEW_PASSWORD }), 200, "a sign-in during maintenance");
    expect(ok(await t.client().get<ConfigResponse>("/config"), 200, "config")).toMatchObject({ maintenance: true, signup: { open: false } });

    ok(await adminBrowser.put<FlagResponse>("/admin/flags/maintenance", { enabled: false }), 200, "maintenance off");
    expect(ok(await phone.patch<MemberSessionResponse>("/me", { locale: "en" }), 200, "the change, afterwards").member.locale).toBe("en");
    ok(await phone.patch("/me", { locale: "es" }), 200, "and back");
  });

  it("a suspended account is closed everywhere at once, and comes back whole", async () => {
    const reason = "Revisión de un reclamo del cliente";
    const suspended = ok(await adminBrowser.post<AdminMemberResponse>(`/admin/members/${day.memberId}/status`, { status: "suspended", reason }), 200, "suspend");
    expect(suspended.member.status).toBe("suspended");

    refused(await phone.get("/me"), 401, "unauthenticated", "the phone of a suspended member");
    // told why only to somebody who proves the password
    refused(await phone.post("/auth/login", { cedula: MEMBER_CEDULA, password: "no es esta clave" }), 401, "invalid_credentials", "a wrong password");
    refused(await phone.post("/auth/login", { cedula: MEMBER_CEDULA, password: MEMBER_NEW_PASSWORD }), 403, "account_suspended", "the right password");

    // the counter still finds them, sees why, and can register nothing
    const found = ok(await leadBrowser.post<ResolveMemberResponse>("/counter/members/resolve", { cedula: MEMBER_CEDULA }), 200, "the lead finds the member");
    expect(found.member).toMatchObject({ status: "suspended", canRedeem: false });
    refused(
      await leadBrowser.post("/counter/purchases", { memberRef: found.memberRef, receiptRef: "36725-033-0121", amountCop: 20_000 }, { idempotencyKey: true }),
      403,
      "account_suspended",
      "a purchase for a suspended member",
    );

    ok(await adminBrowser.post<AdminMemberResponse>(`/admin/members/${day.memberId}/status`, { status: "active", reason: "Reclamo resuelto a favor del cliente" }), 200, "restore");
    const back = ok(await phone.post<MemberSessionResponse>("/auth/login", { cedula: MEMBER_CEDULA, password: MEMBER_NEW_PASSWORD }), 200, "sign-in after the restore");
    expect(back.member).toMatchObject({ id: day.memberId, cerezas: 320, verificationLevel: 1 });
    ok(await newPhone.post("/auth/login", { cedula: MEMBER_CEDULA, password: MEMBER_NEW_PASSWORD }), 200, "the other phone signs in again");
  });
});

describe("the next morning", () => {
  it("yesterday's staff sessions are over: everybody signs in again", async () => {
    t.clock.advance(24 * HOUR);
    refused(await leadBrowser.get("/staff/me"), 401, "unauthenticated", "the lead's session");
    refused(await adminBrowser.get("/admin/summary"), 401, "unauthenticated", "the admin's session");
    // the member's phone is still in: ninety days, not twelve hours
    ok(await phone.get("/me"), 200, "the member's phone");

    const lead = ok(await leadBrowser.post<StaffSessionResponse>("/staff/auth/login", { username: "marcela", password: LEAD_PASSWORD }), 200, "lead sign-in");
    expect(lead.staff.storeId).toBe(STORE);
    ok(await adminBrowser.post<StaffSessionResponse>("/staff/auth/login", { username: "santiago", password: ADMIN_PASSWORD }), 200, "admin sign-in");
  });

  it("a cappuccino at the till: the code is read to redeem, the cashier spends it, the phone is told", async () => {
    ok(await cashierBrowser.post<StaffSessionResponse>("/staff/auth/login", { username: "andres", password: CASHIER_PASSWORD, storeId: STORE }), 200, "cashier sign-in at the store");
    const before = (await t.db.selectFrom("cereza_ledger").select("id").where("member_id", "=", day.memberId).orderBy("id", "desc").limit(1).executeTakeFirstOrThrow()).id;

    // the till reads the code once to know who it is, and again, declared, to redeem: only that read pays
    const qr = ok(await phone.get<CounterTokenResponse>("/me/counter-token"), 200, "the member's QR");
    const identified = ok(await cashierBrowser.post<ResolveMemberResponse>("/counter/members/resolve", { token: qr.token }), 200, "the till reads it");
    expect(identified.presenceRef).toBeUndefined();
    expect(identified.member).toMatchObject({ cerezas: 320, canRedeem: true, redeemedToday: 0 });
    const forRedeem = ok(
      await cashierBrowser.post<ResolveMemberResponse>("/counter/members/resolve", { token: qr.token, purpose: "redeem", expect: identified.memberRef, input: "camera" }),
      200,
      "the till reads it to redeem",
    );
    expect(forRedeem.presenceRef).toEqual(expect.any(String));
    // a presence minted for this cashier is nobody else's
    refused(
      await leadBrowser.post("/counter/redemptions", { presenceRef: forRedeem.presenceRef, rewardId: "cappuccino" }, { idempotencyKey: true }),
      400,
      "presence_invalid",
      "the cashier's presence at the lead's till",
    );

    const key = crypto.randomUUID();
    const body = { presenceRef: forRedeem.presenceRef, rewardId: "cappuccino" };
    const redeemed = ok(await cashierBrowser.post<CounterRedeemResponse>("/counter/redemptions", body, { idempotencyKey: key }), 201, "redeem a cappuccino");
    expect(redeemed.redemption).toMatchObject({ rewardId: "cappuccino", cost: rewardById("cappuccino")?.points, status: "consumed", consumedStoreId: STORE, voidedAt: null });
    expect(redeemed.member).toMatchObject({ cerezas: 20, redeemedToday: 1 });
    // a cashier never voids, least of all their own hand-over
    expect(redeemed).toMatchObject({ voidable: false, voidableUntil: null });
    day.counterRedemptionId = redeemed.redemption.id;
    // the answer was lost: the same sheet again is the same redemption, not a second one
    const again = ok(await cashierBrowser.post<CounterRedeemResponse>("/counter/redemptions", body, { idempotencyKey: key }), 201, "the same sheet");
    expect(again.redemption.id).toBe(day.counterRedemptionId);
    expect(await balance()).toBe(20);

    const home = ok(await phone.get<HomeDocument>("/me/home", { query: { since: before } }), 200, "home since this morning");
    expect(home.member.cerezas).toBe(20);
    expect(home.news?.redeemedAtCounter).toEqual([
      { redemptionId: day.counterRedemptionId, rewardId: "cappuccino", cost: 300, storeId: STORE, at: expect.any(String) },
    ]);
    expect(home.news?.voided ?? []).toEqual([]);
  });

  it("the lead voids it the same day: the cerezas come back, the day's allowance does not", async () => {
    const after = (await t.db.selectFrom("cereza_ledger").select("id").where("member_id", "=", day.memberId).orderBy("id", "desc").limit(1).executeTakeFirstOrThrow()).id;
    const path = `/counter/redemptions/${day.counterRedemptionId}/void`;
    refused(await cashierBrowser.post(path, { reason: "wrong_reward" }), 403, "forbidden", "a cashier voids");
    refused(await leadBrowser.post(path, { reason: "other" }), 422, "reason_required", "`other` without a note");

    const store = ok(await leadBrowser.get<CounterTodayResponse>("/counter/today", { query: { scope: "store" } }), 200, "the lead's day");
    expect(store.redemptions?.find((entry) => entry.id === day.counterRedemptionId)).toMatchObject({ voidable: true, voidedAt: null, staff: { id: day.cashierId } });
    expect(store.totals).toMatchObject({ redemptions: 1, cerezasRedeemed: 300 });

    const voided = ok(await leadBrowser.post<CounterVoidResponse>(path, { reason: "wrong_reward" }), 200, "the lead voids");
    expect(voided.redemption.voidedAt).toEqual(expect.any(String));
    expect(voided.member).toMatchObject({ cerezas: 320, redeemedToday: 1 });
    refused(await leadBrowser.post(path, { reason: "wrong_reward" }), 409, "already_voided", "twice");
    expect(await balance()).toBe(320);

    const home = ok(await phone.get<HomeDocument>("/me/home", { query: { since: after } }), 200, "home since the redemption");
    expect(home.member.cerezas).toBe(320);
    expect(home.news?.voided?.map((item) => item.redemptionId)).toEqual([day.counterRedemptionId]);
    expect(home.news?.redeemedAtCounter ?? []).toEqual([]);

    // voided, it no longer counts in the day's totals, but it still counts toward the member's one a day
    const later = ok(await leadBrowser.get<CounterTodayResponse>("/counter/today", { query: { scope: "store" } }), 200, "the lead's day, after");
    expect(later.totals).toMatchObject({ redemptions: 0, cerezasRedeemed: 0 });
    const qr = ok(await phone.get<CounterTokenResponse>("/me/counter-token"), 200, "the member's QR again");
    const forRedeem = ok(await cashierBrowser.post<ResolveMemberResponse>("/counter/members/resolve", { token: qr.token, purpose: "redeem" }), 200, "read to redeem again");
    expect(forRedeem.member.redeemedToday).toBe(MEMBER_DAILY_REDEMPTIONS);
    refused(
      await cashierBrowser.post("/counter/redemptions", { presenceRef: forRedeem.presenceRef, rewardId: "invite" }, { idempotencyKey: true }),
      429,
      "redemption_daily_limit",
      "a second reward the same day",
    );
    expect(await balance()).toBe(320);
    expect(await ledgerKinds()).toEqual(expect.arrayContaining(["redemption:-300", "redemption_release:300"]));
  });

  it("the lead can no longer reverse yesterday's purchase; the admin can, from the panel", async () => {
    refused(await leadBrowser.post(`/counter/purchases/${day.firstPurchaseId}/reverse`, { reason: "duplicate" }), 403, "reversal_window_closed", "the lead, the day after");
    expect(await balance()).toBe(320);

    const listed = ok(await adminBrowser.get<Page<PurchaseResponse["purchase"]>>("/admin/purchases", { query: { status: "posted", memberId: day.memberId } }), 200, "admin purchases");
    expect(listed.items.map((purchase) => purchase.id)).toEqual([day.firstPurchaseId]);
    expect(listed.items[0]).toMatchObject({ reversible: true, reversibleUntil: null });

    const undone = ok(
      await adminBrowser.post<PurchaseResponse>(`/admin/purchases/${day.firstPurchaseId}/reverse`, { reason: "other", note: "El cliente devolvió el pedido" }),
      200,
      "the admin reverses",
    );
    // the ticket's 50 and the stamp's 20 go back; the stamp goes with them
    expect(undone.purchase.reversal).toMatchObject({ reason: "other", cerezasReversed: 70, shortfall: 0 });
    expect(await balance()).toBe(250);

    const me = ok(await phone.get<MemberSessionResponse>("/me"), 200, "me");
    expect(me.member).toMatchObject({ cerezas: 250, stampCount: WELCOME_STAMPS, visits: 0, lastPurchaseAt: null });

    // the export still lists the stamp, now told apart as revoked
    const exported = ok(await phone.get<MemberExport>("/me/export"), 200, "export");
    const place = exported.stamps.find((stamp) => stamp.key === placeStampKey(STORE));
    expect(place?.revokedAt).toEqual(expect.any(String));
    expect(exported.stamps.filter((stamp) => !stamp.revokedAt).map((stamp) => stamp.key).sort()).toEqual(["welcome:1", "welcome:2"]);
  });

  it("the books close: the balance is the sum of the ledger, and the summary agrees", async () => {
    const rows = await t.db.selectFrom("cereza_ledger").select(["delta", "balance_after"]).where("member_id", "=", day.memberId).orderBy("id").execute();
    let running = 0;
    for (const row of rows) {
      running += row.delta;
      expect(row.balance_after).toBe(running);
    }
    expect(running).toBe(250);
    expect(await balance()).toBe(250);

    const summary = ok(await adminBrowser.get<AdminSummaryResponse>("/admin/summary"), 200, "summary");
    expect(summary.totals).toMatchObject({ signups: 1, identifiedPurchases: 0, purchaseAmountCop: 0, reversals: 3, redemptions: 1, cerezasOutstanding: 250 });
    expect(summary.totals.cerezasIssued - summary.totals.cerezasRedeemed).toBe(250);
  });

  it("the staff member who leaves is switched off, and their session with them", async () => {
    const cashier = ok(await cashierBrowser.post<StaffSessionResponse>("/staff/auth/login", { username: "andres", password: CASHIER_PASSWORD, storeId: STORE }), 200, "cashier sign-in at the store");
    expect(cashier.staff.storeId).toBe(STORE);
    const off = ok(await adminBrowser.patch<AdminStaffResponse>(`/admin/staff/${day.cashierId}`, { active: false }), 200, "deactivate");
    expect(off.staff.active).toBe(false);
    refused(await cashierBrowser.get("/counter/today"), 401, "unauthenticated", "the session of a deactivated account");
    refused(await cashierBrowser.post("/staff/auth/login", { username: "andres", password: CASHIER_PASSWORD }), 401, "invalid_credentials", "signing in again");
  });

  it("a deletion erases the person and keeps the books; the cedula can then sign up afresh", async () => {
    const deleted = ok(
      await adminBrowser.post<AdminMemberResponse>(`/admin/members/${day.memberId}/status`, { status: "deleted", reason: "Solicitud de supresión del titular" }),
      200,
      "delete",
    );
    expect(deleted.member).toMatchObject({ id: day.memberId, status: "deleted", name: "" });

    // nobody is behind the number any more: not at the phone, not at the counter, not in the search
    refused(await phone.get("/me"), 401, "unauthenticated", "the phone of a deleted account");
    refused(await phone.post("/auth/login", { cedula: MEMBER_CEDULA, password: MEMBER_NEW_PASSWORD }), 401, "invalid_credentials", "signing in to a deleted account");
    refused(await leadBrowser.post("/counter/members/resolve", { cedula: MEMBER_CEDULA }), 404, "member_not_found", "the counter");
    expect(ok(await adminBrowser.post<AdminMemberSearchResponse>("/admin/members/search", { cedula: MEMBER_CEDULA }), 200, "search").items).toEqual([]);

    // the books stay, by id: the ledger, the purchases, the consents; the person does not
    const file = ok(await adminBrowser.get<AdminMemberProfile>(`/admin/members/${day.memberId}`), 200, "the file of a deleted account");
    expect(file.member).toMatchObject({ status: "deleted", name: "", contacts: [], activeSessions: 0 });
    // the nine of the first day, the cappuccino and its void, and the admin's reversal
    expect(file.ledger).toHaveLength(12);
    expect(file.purchases).toHaveLength(3);
    const row = await t.db.selectFrom("members").select(["name", "status"]).where("id", "=", day.memberId).executeTakeFirstOrThrow();
    expect(row).toEqual({ name: null, status: "deleted" });
    expect(await t.db.selectFrom("member_contacts").select("id").where("member_id", "=", day.memberId).execute()).toEqual([]);
    expect(await t.db.selectFrom("member_events").select("id").where("member_id", "=", day.memberId).execute()).toEqual([]);

    // the same person signs up again, with the last use of the invite: a new account, a new welcome
    const form = {
      name: MEMBER_NAME,
      cedula: MEMBER_CEDULA,
      password: MEMBER_PASSWORD,
      inviteCode: day.inviteCode,
      policyVersion: day.policyVersion,
      consents: { adult: true, data_treatment: true, terms: true, personalisation: true, marketing_whatsapp: false, marketing_email: false, marketing_sms: false },
    };
    const fresh = ok(await phone.post<MemberSessionResponse>("/auth/signup", form), 201, "sign-up after the deletion");
    expect(fresh.member.id).not.toBe(day.memberId);
    expect(fresh.member).toMatchObject({ cerezas: WELCOME_BONUS, stampCount: WELCOME_STAMPS, verificationLevel: 0, visits: 0 });
    expect(fresh.member.consents.personalisation.granted).toBe(true);
    const found = ok(await adminBrowser.post<AdminMemberSearchResponse>("/admin/members/search", { cedula: MEMBER_CEDULA }), 200, "search");
    expect(found.items.map((item) => item.id)).toEqual([fresh.member.id]);

    // the cohort is full now
    refused(await t.client().post("/auth/signup", { ...form, cedula: "52345678", password: "una clave distinta 31" }), 403, "invite_invalid", "a third use of two");
  });
});
