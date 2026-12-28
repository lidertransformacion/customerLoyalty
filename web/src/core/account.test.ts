import type { HomeDocument, LedgerEntryView, MemberView, RedemptionView, StampView } from "@/src/contract/api";
import { CONSENT_PURPOSES } from "@/src/contract/api";
import { itemById } from "@/src/data/menu";
import { INITIAL_STORE, WELCOME_BONUS } from "@/src/data/program";
import { copy } from "@/src/i18n/strings";
import { describe, expect, it } from "vitest";

import {
  accountFrom,
  clockTime,
  effectFromChange,
  effectFromNews,
  EMPTY_DRAFT,
  firstNameOf,
  isDraft,
  ledgerLabel,
  memberChanged,
  movementFrom,
  orderTotal,
  redemptionOutcome,
  reduceDraft,
  stampFrom,
  stampLabel,
  type Draft,
} from "./account";

const AT = "2026-11-30T15:00:00.000Z";

function member(over: Partial<MemberView> = {}): MemberView {
  const consents = Object.fromEntries(CONSENT_PURPOSES.map((purpose) => [purpose, { granted: false, at: null, policyVersion: null }])) as MemberView["consents"];
  return {
    id: "8a1f0c1e-0000-4000-8000-000000000001",
    name: "Ana María Gómez",
    cedulaMasked: "•••• 6789",
    hasCedula: true,
    hasPassword: true,
    verificationLevel: 0,
    cerezas: WELCOME_BONUS,
    level: { earned: "rumbo", held: "rumbo" },
    stampCount: 2,
    visits: 0,
    lastPurchaseAt: null,
    homeStoreId: null,
    locale: "es",
    createdAt: AT,
    contacts: [],
    consents,
    canRedeem: false,
    redemptionsFrozenUntil: null,
    lastLedgerId: "1",
    activeRedemptionId: null,
    nudges: ["add_contact", "show_cedula_at_counter"],
    ...over,
  };
}

function entry(over: Partial<LedgerEntryView> & Pick<LedgerEntryView, "id" | "kind" | "delta">): LedgerEntryView {
  return { at: AT, balanceAfter: 0, storeId: null, purchaseId: null, redemptionId: null, labelArgs: {}, ...over };
}

function stamp(key: string, family: StampView["family"], storeId: string | null = null): StampView {
  return { id: `s-${key}`, family, key, storeId, at: AT, freshUntil: "2027-11-30T15:00:00.000Z" };
}

function home(over: Partial<HomeDocument> = {}): HomeDocument {
  return {
    member: member(),
    ledger: [entry({ id: "1", kind: "welcome", delta: WELCOME_BONUS, balanceAfter: WELCOME_BONUS })],
    ledgerCursor: null,
    stamps: [stamp("welcome:2", "welcome"), stamp("welcome:1", "welcome")],
    rewards: [
      { id: "cappuccino", cost: 300, requiredLevel: 1, available: false, blockedBy: "verification_required" },
      { id: "invite", cost: 150, requiredLevel: 1, available: false, blockedBy: "verification_required" },
      { id: "bagPaz", cost: 1000, requiredLevel: 2, available: false, blockedBy: "verification_required" },
    ],
    activeRedemption: null,
    sections: ["card", "courtesy", "rewards", "picks", "roasts", "logbook", "events", "ledger"],
    picks: [],
    roasts: [],
    greeting: null,
    campaign: null,
    tasteAnswers: [],
    news: null,
    personalised: false,
    serverTime: AT,
    ...over,
  };
}

function held(over: Partial<RedemptionView> = {}): RedemptionView {
  return {
    id: "r-1",
    rewardId: "cappuccino",
    cost: 300,
    status: "held",
    createdAt: AT,
    expiresAt: "2026-11-30T15:10:00.000Z",
    consumedAt: null,
    consumedStoreId: null,
    ...over,
  };
}

describe("accountFrom: the server's answer as the screens read it", () => {
  it("takes every number from the server and computes none", () => {
    const account = accountFrom(home({ member: member({ cerezas: 437, stampCount: 5, visits: 3, level: { earned: "travesia", held: "rumbo" } }) }), { draft: EMPTY_DRAFT });
    expect(account.points).toBe(437);
    expect(account.stamps).toBe(5);
    expect(account.visits).toBe(3);
    // the level shown is the one held today, which the server decides (it may be below the earned one)
    expect(account.level).toBe("rumbo");
    expect(account.earnedLevel).toBe("travesia");
  });

  it("a welcome account: 100 cerezas, two welcome stamps, one movement", () => {
    const account = accountFrom(home(), { draft: EMPTY_DRAFT });
    expect(account.points).toBe(WELCOME_BONUS);
    expect(account.stampLog.map((item) => item.label)).toEqual(["Bienvenida 2", "Bienvenida 1"]);
    expect(account.movements).toEqual([{ id: "1", date: AT, label: copy.ledger.welcome, store: null, points: WELCOME_BONUS }]);
    expect(account.cedulaMasked).toBe("•••• 6789");
    expect(account.nudges).toContain("add_contact");
    expect(account.profileDetails).toBeNull();
  });

  it("carries the optional details exactly as the server sent them", () => {
    const profileDetails = { gender: "woman" as const, birthYear: 1990, askedAt: AT, consent: { granted: true, at: AT, policyVersion: "v1" } };
    expect(accountFrom(home({ member: member({ profileDetails }) }), { draft: EMPTY_DRAFT }).profileDetails).toEqual(profileDetails);
  });

  it("holds nothing the server did not send: no cedula, no phone, no email, no password", () => {
    const account = accountFrom(home(), { draft: EMPTY_DRAFT });
    const keys = Object.keys(account);
    for (const forbidden of ["idNumber", "cedula", "password", "phone", "email", "birthday", "code"]) expect(keys).not.toContain(forbidden);
    // the only trace of the cedula is the mask the server sent
    expect(account.cedulaMasked).toBe("•••• 6789");
  });

  it("falls on the first house until the member chooses one", () => {
    expect(accountFrom(home(), { draft: EMPTY_DRAFT }).storeId).toBe(INITIAL_STORE);
    expect(accountFrom(home({ member: member({ homeStoreId: "zona-g" }) }), { draft: EMPTY_DRAFT }).storeId).toBe("zona-g");
  });

  it("carries the order kept on this phone, and nothing simulated unless a development build hands it in", () => {
    const draft: Draft = { version: 1, table: "12", order: [{ itemId: "croix", quantity: 2 }] };
    const account = accountFrom(home(), { draft });
    expect(account.order).toEqual(draft.order);
    expect(account.table).toBe("12");
    expect(account.balance).toBeUndefined();
    expect(account.walletMovements).toBeUndefined();
    expect(account.lastOrder).toBeUndefined();

    const dev = accountFrom(home(), { draft, demo: { balance: 20000, walletMovements: [] } });
    expect(dev.balance).toBe(20000);
  });

  it("appends older ledger pages after Home's, without repeating a row, and hands on their cursor", () => {
    const first = home({ ledger: [entry({ id: "9", kind: "purchase", delta: 50 }), entry({ id: "8", kind: "stamp_bonus", delta: 20 })], ledgerCursor: "c1" });
    expect(accountFrom(first, { draft: EMPTY_DRAFT }).olderMovements).toBe("c1");
    const account = accountFrom(first, { draft: EMPTY_DRAFT, older: { entries: [entry({ id: "8", kind: "stamp_bonus", delta: 20 }), entry({ id: "7", kind: "welcome", delta: 100 })], cursor: null } });
    expect(account.movements.map((movement) => movement.id)).toEqual(["9", "8", "7"]);
    expect(account.olderMovements).toBeNull();
  });

  it("passes rewards, the reward waiting at the counter and the house's message through untouched", () => {
    const waiting = held();
    const campaign = { id: "c-1", surface: "home_card" as const, content: { title: "Cata abierta", body: "Sábado en Zona G." }, ctaRoute: "/menu", imageKey: null };
    const document = home({ activeRedemption: waiting, campaign });
    const account = accountFrom(document, { draft: EMPTY_DRAFT });
    expect(account.rewards).toBe(document.rewards);
    expect(account.activeRedemption).toBe(waiting);
    expect(account.campaign).toBe(campaign);
  });
});

describe("the sentences: ledger rows and stamps are written from kinds and keys, never from server text", () => {
  it("names a stamp from its key", () => {
    expect(stampLabel("place:calle-93", "place")).toBe("Calle 93");
    expect(stampLabel("place:una-sede-nueva", "place")).toBe("una-sede-nueva");
    expect(stampLabel("welcome:1", "welcome")).toBe("Bienvenida 1");
    expect(stampLabel("profile:PAZ", "profile")).toBe("PAZ");
    expect(stampLabel("method:filter", "method")).toBe("Filtrado");
    expect(stampLabel("home:PAZ", "home")).toBe("Bolsa PAZ");
  });

  it("a stamp earned at a house says which", () => {
    expect(stampFrom(stamp("place:zona-g", "place", "zona-g"))).toEqual({ family: "place", key: "place:zona-g", label: "Zona G", at: AT, store: "Zona G" });
  });

  it("writes one line per ledger kind", () => {
    expect(ledgerLabel({ kind: "welcome", labelArgs: {} })).toBe("Bienvenida a Brújula");
    expect(ledgerLabel({ kind: "purchase", labelArgs: { amountCop: 50000 } })).toBe("Compra · $50.000");
    expect(ledgerLabel({ kind: "purchase", labelArgs: {} })).toBe("Compra");
    expect(ledgerLabel({ kind: "stamp_bonus", labelArgs: { stampKey: "place:calle-93", stampFamily: "place" } })).toBe("Sello · Calle 93");
    expect(ledgerLabel({ kind: "stamp_bonus", labelArgs: { stampKey: "place:calle-93" } })).toBe("Sello · Calle 93");
    expect(ledgerLabel({ kind: "redemption", labelArgs: { rewardId: "cappuccino" } })).toBe("Canje · Cappuccino");
    expect(ledgerLabel({ kind: "redemption_release", labelArgs: { rewardId: "invite" } })).toBe("Canje devuelto · Invitar un café");
    expect(ledgerLabel({ kind: "reversal", labelArgs: { reverses: "purchase" } })).toBe("Compra anulada");
    expect(ledgerLabel({ kind: "reversal", labelArgs: { reverses: "adjustment" } })).toBe("Anulación");
    expect(ledgerLabel({ kind: "adjustment", labelArgs: {} })).toBe("Ajuste de la casa");
    expect(ledgerLabel({ kind: "expiry", labelArgs: {} })).toBe("Cerezas vencidas");
  });

  it("a movement keeps the signed cerezas of the row and the house it happened at", () => {
    const movement = movementFrom(entry({ id: "12", kind: "redemption", delta: -300, storeId: "calle-93", labelArgs: { rewardId: "cappuccino" } }));
    expect(movement).toEqual({ id: "12", date: AT, label: "Canje · Cappuccino", store: "Calle 93", points: -300 });
  });

  it("says a clock time, never a countdown", () => {
    // 15:10 UTC is 10:10 in Bogotá, the zone the tests run in
    expect(clockTime("2026-11-30T15:10:00.000Z", "es-CO").replace(/\s/g, " ")).toMatch(/^10:10/);
    // the sentence it closes brings the full stop: "hasta las 10:10 a. m." and never "a. m.."
    expect(clockTime("2026-11-30T15:10:00.000Z", "es-CO").endsWith(".")).toBe(false);
    expect(copy.redeem.held("Cappuccino", clockTime("2026-11-30T15:10:00.000Z", "es-CO"))).not.toContain("..");
    expect(clockTime("not a date", "es-CO")).toBe("");
    // its spaces do not break (review N5)
    expect(clockTime("2026-11-30T15:10:00.000Z", "es-CO")).not.toMatch(/ /);
  });

  it("greets by the first name", () => {
    expect(firstNameOf("  Ana María Gómez ")).toBe("Ana");
    expect(firstNameOf("Luz")).toBe("Luz");
  });
});

describe("noticing a change", () => {
  it("the same member view is no change", () => {
    expect(memberChanged(member(), member())).toBe(false);
  });

  it("a new ledger row, a reward handed over or a cedula seen at the counter each are", () => {
    expect(memberChanged(member(), member({ lastLedgerId: "2", cerezas: 170 }))).toBe(true);
    expect(memberChanged(member({ activeRedemptionId: "r-1" }), member({ activeRedemptionId: null }))).toBe(true);
    expect(memberChanged(member(), member({ verificationLevel: 1, canRedeem: true, nudges: ["add_contact"] }))).toBe(true);
  });
});

describe("what the phone does about news from the counter", () => {
  it("nothing new, nothing to do", () => {
    expect(effectFromNews(null)).toEqual({});
    expect(effectFromNews({ earned: 0, stamps: [], levelUp: null })).toEqual({});
  });

  it("a purchase pours a cup, celebrates and says what the server counted", () => {
    const effect = effectFromNews({ earned: 70, stamps: [stamp("place:calle-93", "place", "calle-93")], levelUp: null });
    expect(effect).toEqual({ roast: "cup", celebrate: true, note: "Sumaste 70 cerezas y un sello nuevo." });
    expect(effectFromNews({ earned: 50, stamps: [], levelUp: null }).note).toBe("Sumaste 50 cerezas.");
  });

  it("a new level pours for the level and names it", () => {
    const effect = effectFromNews({ earned: 40, stamps: [stamp("place:zona-g", "place"), stamp("profile:PAZ", "profile")], levelUp: "travesia" });
    expect(effect.roast).toBe("level");
    expect(effect.celebrate).toBe(true);
    expect(effect.note).toBe("Sumaste 40 cerezas y 2 sellos nuevos. Llegaste a Travesía.");
  });

  it("a reward that disappears without a release row was handed over", () => {
    const outcome = redemptionOutcome(held(), { activeRedemption: null, ledger: [entry({ id: "5", kind: "redemption", delta: -300, redemptionId: "r-1" })] });
    expect(outcome?.kind).toBe("consumed");
    expect(effectFromChange({ activeRedemption: held() }, { activeRedemption: null, ledger: [], news: null })).toEqual({ celebrate: true, note: "Entregado: Cappuccino. Que lo disfrutes." });
  });

  it("a reward whose cerezas came back was not collected in time", () => {
    const ledger = [entry({ id: "6", kind: "redemption_release", delta: 300, redemptionId: "r-1", labelArgs: { rewardId: "cappuccino" } })];
    expect(redemptionOutcome(held(), { activeRedemption: null, ledger })?.kind).toBe("returned");
    const effect = effectFromChange({ activeRedemption: held() }, { activeRedemption: null, ledger, news: { earned: 0, stamps: [], levelUp: null } });
    expect(effect).toEqual({ note: "Cappuccino no se recogió a tiempo. Tus cerezas volvieron." });
  });

  it("a reward still waiting, or none at all, is no outcome", () => {
    expect(redemptionOutcome(held(), { activeRedemption: held(), ledger: [] })).toBeNull();
    expect(redemptionOutcome(null, { activeRedemption: null, ledger: [] })).toBeNull();
  });

  it("a reward spent at the till or undone by a lead is not a note: it opens its own receipt", () => {
    const item = { redemptionId: "r-9", rewardId: "invite" as const, cost: 150, storeId: "calle-93", at: "2026-11-30T13:00:00.000Z" };
    const news = { earned: 0, stamps: [], levelUp: null, redeemedAtCounter: [item], voided: [{ ...item, redemptionId: "r-8" }] };
    expect(effectFromChange({ activeRedemption: null }, { activeRedemption: null, ledger: [], news })).toEqual({});
  });

  it("the reward that was waiting on this phone is told once, as handed over", () => {
    const news = { earned: 0, stamps: [], levelUp: null, redeemedAtCounter: [{ redemptionId: "r-1", rewardId: "cappuccino" as const, cost: 300, storeId: null, at: "2026-11-30T13:00:00.000Z" }] };
    expect(effectFromChange({ activeRedemption: held() }, { activeRedemption: null, ledger: [], news }).note).toBe("Entregado: Cappuccino. Que lo disfrutes.");
  });

  it("a waiting reward handed over and voided within one poll is told as delivered, not as uncollected", () => {
    const ledger = [entry({ id: "7", kind: "redemption_release", delta: 300, redemptionId: "r-1", labelArgs: { rewardId: "cappuccino" } })];
    const news = { earned: 0, stamps: [], levelUp: null, redeemedAtCounter: [], voided: [{ redemptionId: "r-1", rewardId: "cappuccino" as const, cost: 300, storeId: "calle-93", at: "2026-11-30T13:00:00.000Z" }] };
    expect(effectFromChange({ activeRedemption: held() }, { activeRedemption: null, ledger, news }).note).toBe("Entregado: Cappuccino. Que lo disfrutes.");
  });

  it("a purchase and a reward handed over in the same visit say both", () => {
    const effect = effectFromChange({ activeRedemption: held() }, { activeRedemption: null, ledger: [], news: { earned: 12, stamps: [], levelUp: null } });
    expect(effect.roast).toBe("cup");
    expect(effect.celebrate).toBe(true);
    expect(effect.note).toBe("Entregado: Cappuccino. Que lo disfrutes. Sumaste 12 cerezas.");
  });
});

describe("the order kept on this phone", () => {
  it("is zero for an empty order", () => {
    expect(orderTotal([])).toEqual({ price: 0, points: 0, count: 0 });
  });

  it("sums price, an estimate of cerezas and units per line, doubles beans and skips unknown items", () => {
    const croissant = itemById("croix");
    const bag = itemById("paz-340");
    if (!croissant || !bag) throw new Error("fixtures are not on the menu");
    const total = orderTotal([
      { itemId: "croix", quantity: 2 },
      { itemId: "paz-340", quantity: 1 },
      { itemId: "no-such-item", quantity: 5 },
    ]);
    expect(total.count).toBe(3);
    expect(total.price).toBe(croissant.price * 2 + bag.price);
    expect(total.points).toBe(Math.floor(croissant.price / 1000) * 2 + Math.floor(bag.price / 1000) * 2);
  });

  it("addToTable adds a line and then raises its quantity", () => {
    const once = reduceDraft(EMPTY_DRAFT, { type: "addToTable", itemId: "croix" });
    expect(once.order).toEqual([{ itemId: "croix", quantity: 1 }]);
    expect(reduceDraft(once, { type: "addToTable", itemId: "croix" }).order).toEqual([{ itemId: "croix", quantity: 2 }]);
    // the draft handed in is never changed in place
    expect(EMPTY_DRAFT.order).toEqual([]);
  });

  it("removeFromTable lowers the quantity and drops the line at zero", () => {
    const two: Draft = { version: 1, table: "", order: [{ itemId: "croix", quantity: 2 }] };
    const one = reduceDraft(two, { type: "removeFromTable", itemId: "croix" });
    expect(one.order).toEqual([{ itemId: "croix", quantity: 1 }]);
    expect(reduceDraft(one, { type: "removeFromTable", itemId: "croix" }).order).toEqual([]);
  });

  it("setTable keeps at most three digits and clearOrder empties the list", () => {
    expect(reduceDraft(EMPTY_DRAFT, { type: "setTable", table: "mesa 1234" }).table).toBe("123");
    expect(reduceDraft({ version: 1, table: "4", order: [{ itemId: "croix", quantity: 1 }] }, { type: "clearOrder" })).toEqual({ version: 1, table: "4", order: [] });
  });

  it("only reads back a draft of its own shape", () => {
    expect(isDraft({ version: 1, table: "", order: [{ itemId: "croix", quantity: 1 }] })).toBe(true);
    expect(isDraft(null)).toBe(false);
    expect(isDraft({ version: 1, table: "", order: [{ itemId: "croix", quantity: 0 }] })).toBe(false);
    // the account of the trial version is not a draft: nothing of it is ever read
    expect(isDraft({ version: 1, code: "LBT-1234-ABC", points: 4000, movements: [] })).toBe(false);
  });
});
