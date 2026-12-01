/**
 * A typed stand-in for the admin analytics API, written from `src/contract/api.ts`, for the tests
 * and for screenshots while the real handlers are being written (design D 8, track d1).
 *
 * NOT imported by any screen, so no build carries it. Deterministic: the same `today`, scenario
 * and filters give the same numbers. Self-contained on purpose (type imports only), so a Node
 * script can load it with type stripping and answer the browser's requests with it.
 *
 * Two scenarios:
 * - `mature`: about 200 days of programme, every ratio sufficient.
 * - `early`: the first 12 days of the pilot: counts, and "Aún no hay datos suficientes" elsewhere.
 */

import type {
  AdminCompositionResponse,
  AdminLoyaltyResponse,
  AdminMemberExportRequest,
  AdminMemberExportResponse,
  AdminMemberListRequest,
  AdminMemberListResponse,
  AdminMemberListRow,
  AdminMemberProfile,
  AdminOperationsResponse,
  AdminOverviewResponse,
  AdminPointsResponse,
  AdminRedemptionRow,
  AnalyticsScope,
  CohortRow,
  DurationStat,
  IssuedKind,
  MemberListSort,
  OverviewTotals,
  Page,
  PurchaseView,
  Ratio,
  RecencyBand,
  RewardStat,
  VerificationLevel,
} from "@/src/contract/api";

export type FakeScenario = "mature" | "early";

export type FakeOptions = { today: string; scenario?: FakeScenario };

/* ------------------------------------------------------------------ */
/* Small tools                                                         */
/* ------------------------------------------------------------------ */

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function ratio(numerator: number, denominator: number, sufficient: boolean, reason: Ratio["reason"] = null): Ratio {
  return {
    numerator,
    denominator,
    value: sufficient && denominator > 0 ? numerator / denominator : null,
    sufficient: sufficient && denominator > 0,
    reason: sufficient && denominator > 0 ? null : (reason ?? "small_base"),
  };
}

const PILOT_STORES = ["zona-g", "calle-93"] as const;
const ALL_STORES = ["zona-g", "calle-93", "calle-85", "usaquen"] as const;
const REWARD_POINTS = { cappuccino: 300, invite: 150, bagPaz: 1000 } as const;
const REWARD_PRICE = { cappuccino: 12_500, invite: 12_500, bagPaz: 44_100 } as const;

function programStart(opts: FakeOptions): string {
  return addDays(opts.today, (opts.scenario ?? "mature") === "early" ? -11 : -199);
}

function scope(opts: FakeOptions, from: string, to: string, storeId: string | null): AnalyticsScope {
  const start = programStart(opts);
  return {
    from,
    to,
    storeId,
    programStart: start,
    daysSinceStart: Math.max(0, daysBetween(start, to) + 1),
    generatedAt: `${opts.today}T15:00:00.000Z`,
    tookMs: 140,
  };
}

/* ------------------------------------------------------------------ */
/* Daily cells, per store                                              */
/* ------------------------------------------------------------------ */

type Cell = OverviewTotals & { byQr: number; byCedula: number; buyers: number };

function zero(): Cell {
  return {
    signups: 0,
    purchases: 0,
    purchaseAmountCop: 0,
    cerezasIssued: 0,
    cerezasRedeemed: 0,
    redemptions: 0,
    redemptionValueCop: 0,
    redemptionCostCop: null,
    reversals: 0,
    voids: 0,
    byQr: 0,
    byCedula: 0,
    buyers: 0,
  };
}

function cell(opts: FakeOptions, date: string, storeId: string): Cell {
  const start = programStart(opts);
  if (date < start || date > opts.today) return zero();
  const rand = seeded(hash(`${date}|${storeId}`));
  const age = daysBetween(start, date);
  const growth = Math.min(1, 0.25 + age / 120);
  const weekendBoost = [5, 6].includes((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) ? 1.35 : 1;
  const base = storeId === "zona-g" ? 1 : 0.7;
  const purchases = Math.round((6 + rand() * 18) * growth * weekendBoost * base);
  const amount = purchases * Math.round(14_000 + rand() * 9_000);
  const signups = Math.round((age < 14 ? 6 : 2) * rand() * base * 1.6);
  const redemptions = age > 10 ? Math.floor(rand() * 4 * growth * base) : 0;
  const redeemedCerezas = redemptions * (rand() > 0.3 ? 300 : 150);
  const reversals = rand() > 0.88 ? 1 : 0;
  const voids = redemptions > 0 && rand() > 0.9 ? 1 : 0;
  const byQr = Math.round(purchases * (0.45 + rand() * 0.3));
  return {
    signups,
    purchases,
    purchaseAmountCop: amount,
    cerezasIssued: Math.round(amount / 100) + signups * 50 - reversals * 150,
    cerezasRedeemed: redeemedCerezas,
    redemptions,
    redemptionValueCop: redemptions * 12_500,
    redemptionCostCop: null,
    reversals,
    voids,
    byQr,
    byCedula: purchases - byQr,
    buyers: Math.max(0, purchases - Math.floor(rand() * 3)),
  };
}

function addCell(into: Cell, c: Cell): void {
  into.signups += c.signups;
  into.purchases += c.purchases;
  into.purchaseAmountCop += c.purchaseAmountCop;
  into.cerezasIssued += c.cerezasIssued;
  into.cerezasRedeemed += c.cerezasRedeemed;
  into.redemptions += c.redemptions;
  into.redemptionValueCop += c.redemptionValueCop;
  into.reversals += c.reversals;
  into.voids += c.voids;
  into.byQr += c.byQr;
  into.byCedula += c.byCedula;
  into.buyers += c.buyers;
}

function totalsOf(c: Cell): OverviewTotals {
  const { byQr: _q, byCedula: _c, buyers: _b, ...totals } = c;
  return totals;
}

function storesFor(storeId: string | null): readonly string[] {
  return storeId ? [storeId] : PILOT_STORES;
}

function days(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

function sumRange(opts: FakeOptions, from: string, to: string, stores: readonly string[]): Cell {
  const total = zero();
  for (const d of days(from, to)) for (const s of stores) addCell(total, cell(opts, d, s));
  return total;
}

/* ------------------------------------------------------------------ */
/* Ratios that depend on the scenario                                  */
/* ------------------------------------------------------------------ */

function isEarly(opts: FakeOptions): boolean {
  return (opts.scenario ?? "mature") === "early";
}

function fidelityFor(opts: FakeOptions, to: string, storeId: string | null): AdminOverviewResponse["fidelity"] {
  const scale = storeId ? (storeId === "zona-g" ? 0.58 : storeId === "calle-93" ? 0.42 : 0) : 1;
  if (isEarly(opts)) {
    return {
      ratio: ratio(0, 0, false, "short_history"),
      entryFrom: addDays(to, -119),
      entryTo: addDays(to, -30),
      returnDays: 30,
      returnedEver: { numerator: Math.round(9 * scale), denominator: Math.round(34 * scale) },
    };
  }
  const den = Math.round(184 * scale);
  const num = Math.round(den * (storeId === "calle-93" ? 0.37 : 0.43));
  return {
    ratio: ratio(num, den, den >= 20),
    entryFrom: addDays(to, -119),
    entryTo: addDays(to, -30),
    returnDays: 30,
    returnedEver: { numerator: Math.round(312 * scale), denominator: Math.round(605 * scale) },
  };
}

function activeFor(opts: FakeOptions, storeId: string | null, long: boolean): Ratio {
  const scale = storeId ? (storeId === "zona-g" ? 0.55 : storeId === "calle-93" ? 0.38 : 0.04) : 1;
  if (isEarly(opts)) {
    const den = Math.round(41 * scale);
    return long ? ratio(Math.round(den * 0.7), den, false, "short_history") : ratio(Math.round(den * 0.68), den, den >= 20, "small_base");
  }
  const den = Math.round(742 * scale);
  return ratio(Math.round(den * (long ? 0.61 : 0.38)), den, den >= 20, "small_base");
}

/* ------------------------------------------------------------------ */
/* Endpoints                                                           */
/* ------------------------------------------------------------------ */

export function fakeOverview(opts: FakeOptions, query: { from: string; to: string; storeId?: string | null }): AdminOverviewResponse {
  const storeId = query.storeId ?? null;
  const stores = storesFor(storeId);
  const byDay = days(query.from, query.to).map((date) => {
    const c = zero();
    for (const s of stores) addCell(c, cell(opts, date, s));
    return { date, ...totalsOf(c) };
  });
  const total = sumRange(opts, query.from, query.to, stores);
  const length = daysBetween(query.from, query.to) + 1;
  const prevTo = addDays(query.from, -1);
  const prevFrom = addDays(prevTo, -(length - 1));
  const previous =
    prevFrom >= programStart(opts)
      ? (() => {
          const p = sumRange(opts, prevFrom, prevTo, stores);
          return { ...totalsOf(p), from: prevFrom, to: prevTo, purchasingMembers: Math.round(p.buyers * 0.55) };
        })()
      : null;
  const members = isEarly(opts) ? 41 : 742;
  const outstanding = isEarly(opts) ? 6_150 : 98_420;
  const byStore = PILOT_STORES.filter((s) => !storeId || s === storeId).map((s) => {
    const c = sumRange(opts, query.from, query.to, [s]);
    return {
      storeId: s,
      ...totalsOf(c),
      byQr: c.byQr,
      byCedula: c.byCedula,
      purchasingMembers: Math.round(c.buyers * 0.55),
      fidelity: fidelityFor(opts, query.to, s).ratio,
      active30: activeFor(opts, s, false),
    };
  });
  return {
    scope: scope(opts, query.from, query.to, storeId),
    now: {
      members: storeId ? Math.round(members * 0.5) : members,
      membersCedulaSeen: Math.round(members * 0.63),
      exposure: exposure(outstanding, isEarly(opts) ? 0 : 412),
    },
    totals: totalsOf(total),
    purchasingMembers: Math.round(total.buyers * 0.55),
    previous,
    fidelity: fidelityFor(opts, query.to, storeId),
    active30: activeFor(opts, storeId, false),
    active90: activeFor(opts, storeId, true),
    ticket: {
      averageCop: total.purchases >= 5 ? Math.round(total.purchaseAmountCop / total.purchases) : null,
      medianCop: total.purchases >= 5 ? Math.round((total.purchaseAmountCop / total.purchases) * 0.92) : null,
      purchases: total.purchases,
    },
    byDay,
    byStore,
    topUps: { status: "under_construction" },
    locked: ["sales_share", "enrolment_rate", "member_vs_guest_ticket"],
  };
}

function exposure(outstanding: number, delivered: number): AdminPointsResponse["exposure"] {
  const rate = 12_500 / 150;
  return {
    cerezasOutstanding: outstanding,
    referenceRewardId: "invite",
    menuCopPerCereza: rate,
    costCopPerCereza: null,
    maxAtMenuCop: Math.round(outstanding * rate),
    maxAtCostCop: null,
    observedMenuCopPerCereza: delivered >= 30 ? 44.6 : null,
    provisional: true,
  };
}

function duration(median: number | null, reached: number, notYet: number): DurationStat {
  return { medianDays: reached >= 10 ? median : null, reached, notYet, sufficient: reached >= 10 };
}

export function fakeLoyalty(opts: FakeOptions, query: { to: string; storeId?: string | null }): AdminLoyaltyResponse {
  const storeId = query.storeId ?? null;
  const early = isEarly(opts);
  const weeks: AdminLoyaltyResponse["fidelityByWeek"] = [];
  if (!early) {
    let sunday = query.to;
    while ((new Date(`${sunday}T12:00:00Z`).getUTCDay() + 7) % 7 !== 0) sunday = addDays(sunday, -1);
    for (let i = 11; i >= 0; i -= 1) {
      const asOf = addDays(sunday, -7 * i);
      const den = 120 + (11 - i) * 6;
      weeks.push({ asOf, ratio: ratio(Math.round(den * (0.36 + (11 - i) * 0.006)), den, true) });
    }
  }
  const cohorts: CohortRow[] = [];
  if (!early) {
    const [y, m] = query.to.split("-").map(Number) as [number, number];
    for (let i = 5; i >= 0; i -= 1) {
      const date = new Date(Date.UTC(y, m - 1 - i, 1));
      const cohort = date.toISOString().slice(0, 7);
      const size = [118, 96, 104, 88, 131, 74][5 - i] ?? 80;
      // Month +k is finished when the cohort month plus k is before the current month.
      const retained: (number | null)[] = [];
      for (let k = 1; k <= 5; k += 1) retained.push(k < i ? Math.round(size * (0.42 - k * 0.05)) : null);
      cohorts.push({ cohort, size, sufficient: size >= 10, retained });
    }
  }
  const s = storeId ? 0.5 : 1;
  return {
    scope: scope(opts, query.to, query.to, storeId),
    fidelity: fidelityFor(opts, query.to, storeId),
    fidelityByWeek: weeks,
    active30: activeFor(opts, storeId, false),
    active90: activeFor(opts, storeId, true),
    recency: early
      ? { active: 28, at_risk: 0, dormant: 0, lost: 0, never: 13 }
      : { active: Math.round(282 * s), at_risk: Math.round(119 * s), dormant: Math.round(74 * s), lost: Math.round(131 * s), never: Math.round(136 * s) },
    frequency: early
      ? { purchasesPerMember: null, medianPurchases: null, purchasingMembers: 8 }
      : { purchasesPerMember: 2.4, medianPurchases: 2, purchasingMembers: Math.round(388 * s) },
    firstPurchase: early ? duration(null, 7, 34) : duration(3, 606, 136),
    secondVisit: early ? duration(null, 4, 24) : duration(11, 312, 294),
    firstRedemption: early ? duration(null, 0, 41) : duration(46, 233, 509),
    cohorts,
    byStore: PILOT_STORES.map((id) => ({
      storeId: id,
      fidelity: fidelityFor(opts, query.to, id).ratio,
      active30: activeFor(opts, id, false),
      active90: activeFor(opts, id, true),
    })),
  };
}

export function fakePoints(opts: FakeOptions, query: { from: string; to: string; storeId?: string | null }): AdminPointsResponse {
  const storeId = query.storeId ?? null;
  const stores = storesFor(storeId);
  const total = sumRange(opts, query.from, query.to, stores);
  const early = isEarly(opts);
  const issuedByKind: Record<IssuedKind, number> = {
    welcome: total.signups * 50,
    purchase: Math.round(total.purchaseAmountCop / 100) - total.reversals * 0,
    stamp_bonus: early ? 400 : Math.round(total.purchases * 4),
    adjustment: early ? 0 : 250,
    reversal: -total.reversals * 150,
    other: 0,
  };
  const issued = Object.values(issuedByKind).reduce((a, b) => a + b, 0);
  const redemptions = total.redemptions;
  const cap = Math.round(redemptions * 0.66);
  const inv = redemptions - cap;
  const byReward: RewardStat[] = (["cappuccino", "invite", "bagPaz"] as const).map((id) => {
    const n = id === "cappuccino" ? cap : id === "invite" ? inv : 0;
    return {
      rewardId: id,
      points: REWARD_POINTS[id],
      menuPriceCop: REWARD_PRICE[id],
      costCop: null,
      provisional: true,
      redemptions: n,
      cerezas: n * REWARD_POINTS[id],
      valueCop: n * REWARD_PRICE[id],
      costTotalCop: null,
      atCounter: Math.round(n * 0.4),
      inApp: n - Math.round(n * 0.4),
      voided: id === "cappuccino" ? total.voids : 0,
      expiredOrReleased: id === "bagPaz" ? 0 : Math.round(n * 0.08),
    };
  });
  const redeemed = byReward.reduce((a, r) => a + r.cerezas, 0) + 300;
  const outstanding = early ? 6_150 : 98_420;
  return {
    scope: scope(opts, query.from, query.to, storeId),
    issued,
    issuedByKind,
    redeemed,
    redemptionRate: storeId ? ratio(0, 0, false, "programme_wide_only") : early ? ratio(600, 8_100, false, "short_history") : ratio(61_200, 159_620, true),
    redeemerRate: storeId ? ratio(0, 0, false, "programme_wide_only") : early ? ratio(1, 8, false, "small_base") : ratio(141, 412, true),
    heldNow: 300,
    exposure: exposure(outstanding, early ? 0 : 412),
    byReward,
    byDay: days(query.from, query.to).map((date) => {
      const c = zero();
      for (const s of stores) addCell(c, cell(opts, date, s));
      return { date, issued: c.cerezasIssued, redeemed: c.cerezasRedeemed };
    }),
    balanceBands: early
      ? [
          { from: 0, to: 149, members: 27, cerezas: 2_300 },
          { from: 150, to: 299, members: 12, cerezas: 2_650 },
          { from: 300, to: 999, members: 2, cerezas: 1_200 },
          { from: 1000, to: null, members: 0, cerezas: 0 },
        ]
      : [
          { from: 0, to: 149, members: 391, cerezas: 21_480 },
          { from: 150, to: 299, members: 187, cerezas: 39_920 },
          { from: 300, to: 999, members: 152, cerezas: 61_740 },
          { from: 1000, to: null, members: 12, cerezas: 14_880 },
        ],
    reconciliation: { ledgerNet: outstanding + 900, balances: outstanding + 900, balancesLive: outstanding, balancesDeleted: 900, balanced: true },
  };
}

export function fakeComposition(opts: FakeOptions, query: { to: string; storeId?: string | null }): AdminCompositionResponse {
  const early = isEarly(opts);
  const storeId = query.storeId ?? null;
  const s = storeId ? (storeId === "zona-g" ? 0.55 : storeId === "calle-93" ? 0.38 : 0.04) : 1;
  const members = Math.round((early ? 41 : 742) * s);
  const lvl = early ? { rumbo: 41, travesia: 0, origen: 0 } : { rumbo: 604, travesia: 121, origen: 17 };
  return {
    scope: scope(opts, query.to, query.to, storeId),
    members,
    byLevel: { rumbo: Math.round(lvl.rumbo * s), travesia: Math.round(lvl.travesia * s), origen: Math.round(lvl.origen * s) },
    byVerification: [
      { level: 0, members: Math.round(members * 0.37) },
      { level: 1, members: members - Math.round(members * 0.37) },
      { level: 2, members: 0 },
    ],
    byHomeStore: storeId
      ? [{ storeId, members }]
      : early
        ? [
            { storeId: "zona-g", members: 23 },
            { storeId: "calle-93", members: 16 },
            { storeId: null, members: 2 },
          ]
        : [
            { storeId: "zona-g", members: 408 },
            { storeId: "calle-93", members: 282 },
            { storeId: "calle-85", members: 30 },
            { storeId: null, members: 22 },
          ],
    byStatus: { active: members - (early ? 0 : 3), suspended: early ? 0 : 3 },
    funnel: early ? { registered: members, purchased: Math.round(34 * s), repeated: Math.round(9 * s) } : { registered: members, purchased: Math.round(606 * s), repeated: Math.round(312 * s) },
    redeemedAmongPurchased: early ? { numerator: 1, denominator: Math.round(34 * s) } : { numerator: Math.round(233 * s), denominator: Math.round(606 * s) },
    coverage: early
      ? { phone: Math.round(members * 0.8), email: Math.round(members * 0.44), personalisation: Math.round(members * 0.3), marketingAny: Math.round(members * 0.22) }
      : { phone: Math.round(members * 0.86), email: Math.round(members * 0.52), personalisation: Math.round(members * 0.41), marketingAny: Math.round(members * 0.33) },
    demographics: early
      ? {
          enabled: true,
          gender: { of: 41, respondents: 6, sufficient: false, percentages: false, folded: false, cells: [] },
          age: { of: 41, respondents: 6, sufficient: false, percentages: false, folded: false, cells: [], granularity: "fine" },
        }
      : {
          enabled: true,
          gender: {
            of: 742,
            respondents: 214,
            sufficient: true,
            percentages: true,
            folded: true,
            cells: [
              { key: "woman", count: 118 },
              { key: "man", count: 89 },
              { key: "other", count: 7 },
              { key: "none", count: 528 },
            ],
          },
          age: {
            of: 742,
            respondents: 198,
            sufficient: true,
            percentages: true,
            folded: false,
            granularity: "fine",
            cells: [
              { key: "18-24", count: 31 },
              { key: "25-34", count: 77 },
              { key: "35-44", count: 49 },
              { key: "45-54", count: 23 },
              { key: "55-64", count: 11 },
              { key: "65+", count: 7 },
              { key: "none", count: 544 },
            ],
          },
        },
  };
}

export function fakeOperations(opts: FakeOptions, query: { from: string; to: string; storeId?: string | null }): AdminOperationsResponse {
  const early = isEarly(opts);
  const k = early ? 0.15 : 1;
  const staff = [
    { id: "5a1f0000-0000-4000-8000-000000000001", name: "Camila Rojas", role: "cashier" as const, hasCedula: true },
    { id: "5a1f0000-0000-4000-8000-000000000002", name: "Andrés Gómez", role: "cashier" as const, hasCedula: true },
    { id: "5a1f0000-0000-4000-8000-000000000003", name: "Valentina Ruiz", role: "store_lead" as const, hasCedula: true },
    { id: "5a1f0000-0000-4000-8000-000000000004", name: "Julián Pardo", role: "cashier" as const, hasCedula: false },
    { id: "5a1f0000-0000-4000-8000-000000000005", name: "Daniela Mora", role: "store_lead" as const, hasCedula: true },
  ];
  const byStaff = staff.map((p, i) => {
    const purchases = Math.round([412, 288, 151, 97, 64][i]! * k);
    const flags: AdminOperationsResponse["byStaff"][number]["flags"] = [];
    if (i === 0 && !early) flags.push("repeat_member", "single_cashier_member");
    if (i === 1 && !early) flags.push("keyboard_redemptions");
    if (i === 2 && !early) flags.push("many_voids");
    if (!p.hasCedula) flags.push("no_cedula_on_file");
    if (i === 4 && !early) flags.push("searches_without_follow_up");
    return {
      staff: { id: p.id, name: p.name },
      role: p.role,
      hasCedula: p.hasCedula,
      purchases,
      amountCop: purchases * 17_800,
      byQr: Math.round(purchases * 0.58),
      byCedula: purchases - Math.round(purchases * 0.58),
      reversals: Math.round(purchases * 0.015),
      redemptionsDelivered: Math.round(purchases * 0.12),
      redemptionsAtCounter: Math.round(purchases * 0.05),
      redemptionsByKeyboard: i === 1 && !early ? 4 : 0,
      voids: i === 2 && !early ? 3 : 0,
      typedSearches: Math.round(purchases * 0.08),
      searchesWithoutFollowUp: i === 4 && !early ? 6 : 0,
      idSeen: Math.round(purchases * 0.2),
      passwordResets: i === 2 ? 1 : 0,
      flags,
    };
  });
  return {
    scope: scope(opts, query.from, query.to, query.storeId ?? null),
    byStaff,
    repeatPairs: early
      ? []
      : [
          { staff: byStaff[0]!.staff, memberId: memberId(17), memberFirstName: "Laura", purchases: 9, amountCop: 162_000 },
          { staff: byStaff[1]!.staff, memberId: memberId(42), memberFirstName: "Santiago", purchases: 6, amountCop: 98_500 },
        ],
    concentration: early
      ? []
      : [{ staff: byStaff[0]!.staff, memberId: memberId(17), memberFirstName: "Laura", purchasesByStaff: 9, purchasesTotal: 10, redemptionsByStaff: 2 }],
    adjustments: early ? { count: 0, netCerezas: 0 } : { count: 4, netCerezas: 250 },
  };
}

/* ------------------------------------------------------------------ */
/* The member list                                                     */
/* ------------------------------------------------------------------ */

const FIRST = ["Laura", "Santiago", "Valentina", "Andrés", "Camila", "Juan Pablo", "María José", "Sebastián", "Daniela", "Felipe", "Ana María", "Nicolás", "Isabela", "Mateo", "Paula", "Julián", "Sara", "Tomás", "Manuela", "Alejandro"];
const LAST = ["Gómez", "Rodríguez", "Martínez", "López", "García", "Muñoz", "Restrepo", "Hernández", "Ospina", "Vargas", "Castro", "Salazar", "Mejía", "Quintero", "Rojas", "Ruiz"];

type FakeMember = AdminMemberListRow & { cedula: string; email: string | null };

function memberId(i: number): string {
  return `f4ce0000-0000-4000-8000-${String(i).padStart(12, "0")}`;
}

function strip(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function members(opts: FakeOptions): FakeMember[] {
  const early = isEarly(opts);
  const count = early ? 43 : 748;
  const start = programStart(opts);
  const span = daysBetween(start, opts.today);
  const out: FakeMember[] = [];
  for (let i = 1; i <= count; i += 1) {
    const r = seeded(hash(`member|${i}`));
    const name = `${FIRST[Math.floor(r() * FIRST.length)]} ${LAST[Math.floor(r() * LAST.length)]}`;
    const created = addDays(start, Math.floor(r() * (span + 1)));
    const purchases = r() > 0.18 ? Math.floor(r() * (early ? 3 : 14)) : 0;
    const visitDays = Math.max(0, purchases - (purchases > 2 ? 1 : 0));
    const amount = purchases * Math.round(13_000 + r() * 12_000);
    const redemptions = purchases > 3 ? Math.floor(r() * 3) : 0;
    const redeemedCerezas = redemptions * 300;
    const earned = Math.round(amount / 100) + 50;
    const lastDays = purchases > 0 ? Math.floor(r() * Math.min(120, daysBetween(created, opts.today) + 1)) : null;
    const activity: RecencyBand = lastDays === null ? "never" : lastDays <= 30 ? "active" : lastDays <= 60 ? "at_risk" : lastDays <= 90 ? "dormant" : "lost";
    const cedula = String(10_000_000 + Math.floor(r() * 89_999_999));
    const store = r() > 0.04 ? (r() > 0.42 ? "zona-g" : "calle-93") : r() > 0.5 ? "calle-85" : null;
    const isTest = i % 97 === 0;
    const status = i % 211 === 0 ? "suspended" : "active";
    out.push({
      id: memberId(i),
      name,
      cedulaMasked: `•••• ${cedula.slice(-4)}`,
      status,
      verificationLevel: (purchases > 0 && r() > 0.3 ? 1 : 0) as VerificationLevel,
      level: purchases > 9 ? "origen" : purchases > 5 ? "travesia" : "rumbo",
      cerezas: Math.max(0, earned - redeemedCerezas),
      homeStoreId: store,
      lastPurchaseAt: lastDays === null ? null : `${addDays(opts.today, -lastDays)}T17:${String(10 + (i % 50)).padStart(2, "0")}:00.000Z`,
      createdAt: `${created}T14:00:00.000Z`,
      isTest,
      controlGroup: i % 31 === 0,
      purchases,
      purchaseAmountCop: amount,
      visitDays,
      cerezasEarned: earned,
      cerezasRedeemed: redeemedCerezas,
      redemptions,
      redeemedValueCop: redemptions * 12_500,
      topUpsCop: null,
      hasPhone: r() > 0.14,
      hasEmail: r() > 0.48,
      activity,
      cedula,
      email: r() > 0.5 ? `${strip(name).replace(/\s+/g, ".")}${i}@correo.co` : null,
    });
  }
  return out;
}

const SORTERS: Record<MemberListSort, (a: FakeMember, b: FakeMember) => number> = {
  created_desc: (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  created_asc: (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  name_asc: (a, b) => a.name.localeCompare(b.name, "es") || a.id.localeCompare(b.id),
  cerezas_desc: (a, b) => b.cerezas - a.cerezas || a.id.localeCompare(b.id),
  last_purchase_desc: (a, b) => (b.lastPurchaseAt ?? "").localeCompare(a.lastPurchaseAt ?? "") || a.id.localeCompare(b.id),
  purchases_desc: (a, b) => b.purchases - a.purchases || a.id.localeCompare(b.id),
  amount_desc: (a, b) => b.purchaseAmountCop - a.purchaseAmountCop || a.id.localeCompare(b.id),
  redeemed_desc: (a, b) => b.cerezasRedeemed - a.cerezasRedeemed || a.id.localeCompare(b.id),
};

function filtered(opts: FakeOptions, request: Pick<AdminMemberListRequest, "filters" | "sort">): FakeMember[] {
  const f = request.filters ?? {};
  const words = f.q ? strip(f.q).split(/\s+/).filter(Boolean) : [];
  return members(opts)
    .filter((m) => m.status !== "deleted")
    .filter((m) => f.includeTest || !m.isTest)
    .filter((m) => words.every((w) => strip(m.name).split(/[\s-]+/).some((part) => part.startsWith(w))))
    .filter((m) => !f.cedula || m.cedula === f.cedula)
    .filter((m) => !f.email || m.email === f.email)
    .filter((m) => !f.homeStoreId || m.homeStoreId === f.homeStoreId)
    .filter((m) => !f.verificationLevels?.length || f.verificationLevels.includes(m.verificationLevel))
    .filter((m) => !f.statuses?.length || f.statuses.includes(m.status as "active" | "suspended"))
    .filter((m) => !f.activity?.length || f.activity.includes(m.activity))
    .filter((m) => !f.joinedFrom || m.createdAt.slice(0, 10) >= f.joinedFrom)
    .filter((m) => !f.joinedTo || m.createdAt.slice(0, 10) <= f.joinedTo)
    .filter((m) => f.hasContact === undefined || (m.hasPhone || m.hasEmail) === f.hasContact)
    .filter((m) => f.hasRedeemed === undefined || m.redemptions > 0 === f.hasRedeemed)
    .filter((m) => f.minCerezas === undefined || m.cerezas >= f.minCerezas)
    .sort(SORTERS[request.sort ?? "created_desc"]);
}

function publicRow(m: FakeMember): AdminMemberListRow {
  const { cedula: _c, email: _e, ...row } = m;
  return row;
}

export type FakeFailure = { status: number; code: string };

export function fakeMemberList(opts: FakeOptions, request: AdminMemberListRequest): AdminMemberListResponse | FakeFailure {
  const f = request.filters ?? {};
  if ([f.q, f.cedula, f.email].filter((v) => v !== undefined).length > 1) return { status: 400, code: "validation_failed" };
  const sort = request.sort ?? "created_desc";
  let offset = 0;
  if (request.cursor) {
    const [cursorSort, at] = request.cursor.split(":");
    if (cursorSort !== sort || !at || !/^\d+$/.test(at)) return { status: 400, code: "validation_failed" };
    offset = Number(at);
  }
  const limit = Math.max(1, Math.min(200, request.limit ?? 50));
  const all = filtered(opts, request);
  const items = all.slice(offset, offset + limit).map(publicRow);
  const next = offset + limit < all.length ? `${sort}:${offset + limit}` : null;
  return { items, nextCursor: next, total: request.cursor ? null : all.length, tookMs: 38 };
}

export function fakeMemberExport(opts: FakeOptions, request: AdminMemberExportRequest): AdminMemberExportResponse | FakeFailure {
  if (!request.reason || request.reason.trim().length < 5) return { status: 400, code: "reason_required" };
  const rows = filtered(opts, request).slice(0, 5000);
  const header = "ID;Nombre;Cédula;Sede;Nivel;Verificación;Estado;Cerezas;Compras;Valor compras;Días de visita;Última compra;Canjes;Cerezas canjeadas;Valor canjeado;Tiene celular;Tiene correo;Inscrito";
  const lines = rows.map((m) =>
    [m.id, m.name, m.cedulaMasked, m.homeStoreId ?? "", m.level, m.verificationLevel, m.status, m.cerezas, m.purchases, m.purchaseAmountCop, m.visitDays, m.lastPurchaseAt?.slice(0, 10) ?? "", m.redemptions, m.cerezasRedeemed, m.redeemedValueCop, m.hasPhone ? "sí" : "no", m.hasEmail ? "sí" : "no", m.createdAt.slice(0, 10)].join(";"),
  );
  return { filename: `clientes-brujula-${opts.today}.csv`, csv: `﻿${[header, ...lines].join("\r\n")}\r\n`, rows: rows.length, truncated: false };
}

export function fakeMemberProfile(opts: FakeOptions, id: string): AdminMemberProfile | FakeFailure {
  const m = members(opts).find((x) => x.id === id);
  if (!m) return { status: 404, code: "member_not_found" };
  const staff = { id: "5a1f0000-0000-4000-8000-000000000001", name: "Camila Rojas" };
  const purchases: PurchaseView[] = Array.from({ length: Math.min(m.purchases, 6) }, (_, i) => {
    const date = addDays(opts.today, -(i * 9 + 1));
    const amount = 14_000 + ((i * 3_700) % 11_000);
    return {
      id: `bb000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      storeId: m.homeStoreId ?? "zona-g",
      businessDate: date,
      receiptRef: `F-${String(48_120 + i)}`,
      amountCop: amount,
      grainAmountCop: 0,
      cerezasEarned: Math.floor(amount / 100),
      stampBonus: 0,
      stampsEarned: i === 0 ? 1 : 0,
      status: "posted",
      identifiedBy: i % 2 === 0 ? "qr" : "cedula",
      createdAt: `${date}T16:20:00.000Z`,
      staff,
      memberFirstName: m.name.split(" ")[0] ?? "",
      memberLastInitial: (m.name.split(" ").pop() ?? "").slice(0, 1),
      memberCedulaLast4: m.cedulaMasked.slice(-4),
      reversible: true,
      reversibleUntil: null,
      reversal: null,
    };
  });
  const redemptions: AdminMemberProfile["redemptions"] = Array.from({ length: m.redemptions }, (_, i) => {
    const date = addDays(opts.today, -(i * 12 + 3));
    return {
      id: `cc000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      rewardId: "cappuccino",
      cost: 300,
      status: "consumed",
      createdAt: `${date}T15:00:00.000Z`,
      expiresAt: `${date}T15:15:00.000Z`,
      consumedAt: `${date}T15:03:00.000Z`,
      consumedStoreId: m.homeStoreId ?? "zona-g",
      initiatedBy: i === 0 ? "counter" : "member",
      voidedAt: null,
    };
  });
  return {
    member: {
      ...publicRow(m),
      visits: m.purchases,
      contacts: [
        ...(m.hasPhone ? [{ id: "dd000000-0000-4000-8000-000000000001", kind: "phone" as const, masked: "•••• 4321", verified: false, createdAt: m.createdAt }] : []),
        ...(m.hasEmail ? [{ id: "dd000000-0000-4000-8000-000000000002", kind: "email" as const, masked: "l•••@correo.co", verified: false, createdAt: m.createdAt }] : []),
      ],
      idSeenAt: m.verificationLevel >= 1 ? m.createdAt : null,
      idSeenBy: m.verificationLevel >= 1 ? staff : null,
      redemptionsFrozenUntil: null,
      activeSessions: 1,
    },
    ledger: [
      ...purchases.map((p, i) => ({
        id: String(900 - i),
        at: p.createdAt,
        kind: "purchase" as const,
        delta: p.cerezasEarned,
        balanceAfter: m.cerezas,
        storeId: p.storeId,
        purchaseId: p.id,
        redemptionId: null,
        labelArgs: { amountCop: p.amountCop },
        actor: staff,
        note: null,
      })),
      {
        id: "1",
        at: m.createdAt,
        kind: "welcome" as const,
        delta: 50,
        balanceAfter: 50,
        storeId: null,
        purchaseId: null,
        redemptionId: null,
        labelArgs: {},
        actor: null,
        note: null,
      },
    ],
    stamps: [],
    consents: [
      { id: "1", purpose: "data_treatment", granted: true, policyVersion: "dev-1", source: "signup", at: m.createdAt },
      { id: "2", purpose: "marketing_whatsapp", granted: m.hasPhone, policyVersion: "dev-1", source: "signup", at: m.createdAt },
    ],
    purchases,
    redemptions,
  };
}

/* ------------------------------------------------------------------ */
/* One answer per request, for a fake fetch or a browser interceptor   */
/* ------------------------------------------------------------------ */

export type FakeAnswer = { status: number; body: unknown };

function failure(status: number, code: string): FakeAnswer {
  return { status, body: { error: { code, message: code } } };
}

function isFailure(value: unknown): value is FakeFailure {
  return typeof value === "object" && value !== null && "code" in value && "status" in value && !("items" in value);
}

function wrap(value: unknown, status = 200): FakeAnswer {
  if (isFailure(value)) return failure(value.status, value.code);
  return { status, body: value };
}

/**
 * The answer to `method path?query` (path under `/api/v1`), or null when the fake does not know
 * that route (the caller passes it on to the real API).
 */
export function fakeAnswer(opts: FakeOptions, method: string, pathWithQuery: string, body: unknown): FakeAnswer | null {
  const url = new URL(pathWithQuery, "http://fake.local");
  const path = url.pathname.replace(/^\/api\/v1/, "");
  const q = url.searchParams;
  const from = q.get("from") ?? addDays(opts.today, -29);
  const to = q.get("to") ?? opts.today;
  const storeId = q.get("storeId");
  const range = { from, to, storeId };
  if (method === "GET" && path === "/admin/analytics/overview") return wrap(fakeOverview(opts, range));
  if (method === "GET" && path === "/admin/analytics/loyalty") return wrap(fakeLoyalty(opts, { to, storeId }));
  if (method === "GET" && path === "/admin/analytics/points") return wrap(fakePoints(opts, range));
  if (method === "GET" && path === "/admin/analytics/members") return wrap(fakeComposition(opts, { to, storeId }));
  if (method === "GET" && path === "/admin/analytics/operations") return wrap(fakeOperations(opts, range));
  if (method === "POST" && path === "/admin/members/list") return wrap(fakeMemberList(opts, (body ?? {}) as AdminMemberListRequest));
  if (method === "POST" && path === "/admin/members/export") return wrap(fakeMemberExport(opts, (body ?? {}) as AdminMemberExportRequest));
  const profile = /^\/admin\/members\/(f4ce0000-[0-9a-f-]+)$/.exec(path);
  if (method === "GET" && profile) return wrap(fakeMemberProfile(opts, profile[1]!));
  if (method === "GET" && path === "/admin/redemptions") return wrap(fakeRedemptions(opts, q));
  if (method === "GET" && path === "/admin/purchases") return wrap(fakePurchases(opts, q));
  const voidMatch = /^\/admin\/redemptions\/([0-9a-f-]+)\/void$/.exec(path);
  if (method === "POST" && voidMatch) {
    const row = fakeRedemptions(opts, new URLSearchParams()).items.find((r) => r.id === voidMatch[1]);
    if (!row) return failure(404, "not_found");
    return wrap({ redemption: { ...row, voidedAt: `${opts.today}T18:00:00.000Z`, voidReason: (body as { reason?: string } | null)?.reason ?? "other" } });
  }
  return null;
}

function fakeRedemptions(opts: FakeOptions, q: URLSearchParams): Page<AdminRedemptionRow> {
  const early = isEarly(opts);
  const n = early ? 2 : 14;
  const items: AdminRedemptionRow[] = Array.from({ length: n }, (_, i) => {
    const date = addDays(opts.today, -Math.floor(i / 2));
    const voided = i === 3;
    return {
      id: `ee000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      rewardId: i % 3 === 2 ? "invite" : "cappuccino",
      cost: i % 3 === 2 ? 150 : 300,
      status: "consumed",
      createdAt: `${date}T15:0${i % 10}:00.000Z`,
      expiresAt: `${date}T15:2${i % 10}:00.000Z`,
      consumedAt: `${date}T15:1${i % 10}:00.000Z`,
      consumedStoreId: i % 2 === 0 ? "zona-g" : "calle-93",
      initiatedBy: i % 2 === 0 ? "counter" : "member",
      voidedAt: voided ? `${date}T16:00:00.000Z` : null,
      memberId: memberId(i + 5),
      memberName: `${FIRST[i % FIRST.length]} ${LAST[i % LAST.length]}`,
      consumedBy: { id: "5a1f0000-0000-4000-8000-000000000001", name: i % 2 ? "Andrés Gómez" : "Camila Rojas" },
      valueCop: i % 3 === 2 ? 12_500 : 12_500,
      costCop: null,
      voidedBy: voided ? { id: "5a1f0000-0000-4000-8000-000000000003", name: "Valentina Ruiz" } : null,
      voidReason: voided ? "wrong_reward" : null,
      presenceInput: i % 2 === 0 ? (i === 4 ? "keyboard" : "camera") : null,
    };
  });
  const storeId = q.get("storeId");
  const voidedParam = q.get("voided");
  const filteredItems = items
    .filter((r) => !storeId || r.consumedStoreId === storeId)
    .filter((r) => voidedParam === null || (voidedParam === "true") === Boolean(r.voidedAt));
  return { items: filteredItems, nextCursor: null };
}

function fakePurchases(opts: FakeOptions, q: URLSearchParams): Page<PurchaseView> {
  const n = isEarly(opts) ? 6 : 20;
  const storeId = q.get("storeId");
  const items: PurchaseView[] = Array.from({ length: n }, (_, i) => {
    const date = addDays(opts.today, -Math.floor(i / 4));
    const amount = 12_000 + ((i * 4_300) % 26_000);
    return {
      id: `ab000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      storeId: i % 3 === 0 ? "calle-93" : "zona-g",
      businessDate: date,
      receiptRef: `F-${String(51_200 + i)}`,
      amountCop: amount,
      grainAmountCop: i % 5 === 0 ? 44_100 : 0,
      cerezasEarned: Math.floor(amount / 100),
      stampBonus: 0,
      stampsEarned: 0,
      status: i === 6 ? "reversed" : "posted",
      identifiedBy: i % 2 ? "cedula" : "qr",
      createdAt: `${date}T1${i % 10}:15:00.000Z`,
      staff: { id: "5a1f0000-0000-4000-8000-000000000001", name: i % 2 ? "Andrés Gómez" : "Camila Rojas" },
      memberFirstName: FIRST[(i + 3) % FIRST.length]!.split(" ")[0]!,
      memberLastInitial: LAST[(i + 2) % LAST.length]!.slice(0, 1),
      memberCedulaLast4: String(1000 + ((i * 137) % 9000)),
      reversible: i !== 6,
      reversibleUntil: null,
      reversal:
        i === 6
          ? { at: `${date}T19:00:00.000Z`, by: { id: "5a1f0000-0000-4000-8000-000000000003", name: "Valentina Ruiz" }, reason: "wrong_amount", note: null, cerezasReversed: Math.floor(amount / 100), shortfall: 0 }
          : null,
    };
  });
  return { items: items.filter((p) => !storeId || p.storeId === storeId), nextCursor: null };
}

/** Every store slug the fake knows, for tests. */
export const FAKE_STORES = ALL_STORES;
