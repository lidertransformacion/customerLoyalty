import type {
  CampaignCard,
  ConsentPurpose,
  ConsentState,
  ContactView,
  HomeDocument,
  HomeNews,
  HomePick,
  LedgerEntryView,
  MemberNudge,
  MemberTierView,
  MemberView,
  ProfileDetailsView,
  RedemptionView,
  RewardView,
  StampView,
  TasteAnswerView,
  VerificationLevel,
} from "@/src/contract/api";
import { itemById, pointsForItem } from "@/src/data/menu";
import { INITIAL_STORE, rewardById, type Level, type StampFamily, type StoreId } from "@/src/data/rules";
import { copy } from "@/src/i18n/strings";

import type { Courtesy } from "./courtesy";

/**
 * The house account as the screens read it.
 *
 * Until 2026-11-27 this file was a reducer: the account lived on the phone and every cereza was
 * computed here. Now the server is the only source of truth. What is left is:
 * - `Account`, the view the screens draw, built from what the server answered (`accountFrom`);
 * - the sentences for the ledger, the stamps and the news, written from the server's `kind` and
 *   `labelArgs` with the copy of the language in use, so English keeps working;
 * - `Draft`, the order being put together on this phone. It is a shopping list, never a balance.
 *
 * Nothing here adds or takes cerezas. Pure: no window, no clock of its own.
 */

/** The copy the notes and the ledger lines are written with. Defaults to Spanish. */
export type Text = typeof copy;

/** The account of the trial version, kept in the browser. `legacy.ts` removes it on first run. */
export const LEGACY_ACCOUNT_KEY = "libertario-home-v1";

/** Where the order being put together is kept on this phone. */
export const DRAFT_KEY = "libertario-draft-v1";

/* ------------------------------------------------------------------ */
/* What the screens read                                               */
/* ------------------------------------------------------------------ */

export type Movement = {
  id: string;
  date: string;
  label: string;
  store: string | null;
  points: number;
};

/** A first time in the logbook. Stamps are never spent and never erased. */
export type Stamp = {
  family: StampFamily;
  key: string;
  label: string;
  at: string;
  store: string | null;
};

export type TableLine = {
  itemId: string;
  quantity: number;
};

export type OrderMode = "pickup" | "table";

export type PaidWith = "register" | "balance";

export type PlacedOrder = {
  code: string;
  mode: OrderMode;
  table: string;
  storeId: string;
  at: string;
  lines: TableLine[];
  points: number;
  paidWith?: PaidWith;
};

/** A prepaid-balance entry of the simulation (development builds only). Amounts in COP. */
export type WalletMovement = {
  id: string;
  date: string;
  label: string;
  amount: number;
  reference: string;
};

export type TopUpMethod = "pse" | "register";

/**
 * The order being put together. It lives on this phone only and holds no personal data:
 * what the guest means to ask for, and the table number if they typed one.
 */
export type Draft = {
  version: 1;
  table: string;
  order: TableLine[];
};

export const EMPTY_DRAFT: Draft = { version: 1, table: "", order: [] };

/**
 * What the simulated flows of the trial version keep while they are tried in a development build
 * (top-ups, an order sent from the table). In memory only; never in a production build.
 */
export type Demo = {
  balance: number;
  walletMovements: WalletMovement[];
  lastOrder?: PlacedOrder;
};

export const EMPTY_DEMO: Demo = { balance: 0, walletMovements: [] };

export type Account = {
  /* ---------- from the server ---------- */
  id: string;
  name: string;
  /** `•••• 4321`, or `••••` for an account whose door is its phone (21-Dec). The full number is never in the browser after the form is sent. */
  cedulaMasked: string;
  /** 21-Dec: the account has a cedula on file. */
  hasCedula: boolean;
  /** 21-Dec: the account has a password; without one it signs in with a code to its phone. */
  hasPassword: boolean;
  verificationLevel: VerificationLevel;
  /** Cerezas, exactly as the server counts them. */
  points: number;
  /** The level held today. */
  level: Level;
  earnedLevel: Level;
  /** Schema 7: the card (Café, Plata, Oro, Negra) and its window; null from an older server. */
  tier?: MemberTierView | null;
  /** How many live stamps. */
  stamps: number;
  /** Newest first. */
  stampLog: Stamp[];
  visits: number;
  lastPurchaseAt: string | null;
  createdAt: string;
  /** The member's own house; the first one of the list until they choose. */
  storeId: string;
  /** False until the member chooses a house: `storeId` is then only the default, and Home says «Elige tu casa». */
  storeChosen?: boolean;
  contacts: ContactView[];
  consents: Record<ConsentPurpose, ConsentState>;
  canRedeem: boolean;
  redemptionsFrozenUntil: string | null;
  nudges: MemberNudge[];
  /** Gender and birth year, if the member gave them, and their consent. Null from a server older than 0002. */
  profileDetails: ProfileDetailsView | null;
  /** Newest first. */
  movements: Movement[];
  /** The same rows as the server sent them, newest first and without repeats: «Historial» groups them by purchase. */
  ledger: LedgerEntryView[];
  /** The cursor of the older movements, or null when these are all. */
  olderMovements: string | null;
  rewards: RewardView[];
  /** The reward waiting at the counter, if any. */
  activeRedemption: RedemptionView | null;
  campaign: CampaignCard | null;
  lastLedgerId: string | null;
  /** «Déjanos conocerte» (schema 5): the answers on file, and Home's picks ranked from them when `personalised`. */
  tasteAnswers: TasteAnswerView[];
  picks: HomePick[];
  personalised: boolean;

  /* ---------- on this phone ---------- */
  table: string;
  order: TableLine[];

  /* ---------- simulated, development builds only ---------- */
  lastOrder?: PlacedOrder;
  balance?: number;
  walletMovements?: WalletMovement[];
};

/** What the interface should do after a change: say something, pour, celebrate. */
export type Effect = {
  note?: string;
  roast?: "cup" | "level";
  celebrate?: boolean;
  warn?: boolean;
};

export type Clock = { now: () => Date; random: () => number };

export const systemClock: Clock = { now: () => new Date(), random: Math.random };

/* ------------------------------------------------------------------ */
/* From the server's answers to the view                               */
/* ------------------------------------------------------------------ */

function lookup(table: Record<string, string>, key: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

function houseName(storeId: string, text: Text): string {
  return lookup(text.stores.names, storeId) ?? storeId;
}

/** The house on a ledger row: the same short name as every other screen, "Calle 93" (review N10). */
function houseLedgerName(storeId: string | null, text: Text): string | null {
  if (!storeId) return null;
  return houseName(storeId, text);
}

/** `place:calle-93` → "Calle 93", `method:filter` → "Filtrado", `home:PAZ` → "Bolsa PAZ", `welcome:1` → "Bienvenida 1". */
export function stampLabel(key: string, family: StampFamily, text: Text = copy): string {
  const cut = key.indexOf(":");
  const rest = cut >= 0 ? key.slice(cut + 1) : key;
  if (family === "place") return houseName(rest, text);
  if (family === "welcome") {
    const index = Number(rest);
    return Number.isInteger(index) && index > 0 ? text.logbook.welcomeStamp(index) : text.logbook.families.welcome;
  }
  if (family === "method") return lookup(text.logbook.methods, rest) ?? rest;
  if (family === "home") return text.logbook.bag(rest);
  if (family === "profile") return rest;
  return rest || text.logbook.families[family];
}

export function stampFrom(view: StampView, text: Text = copy): Stamp {
  return {
    family: view.family,
    key: view.key,
    label: stampLabel(view.key, view.family, text),
    at: view.at,
    store: houseLedgerName(view.storeId, text),
  };
}

function familyOfKey(key: string): StampFamily {
  const family = key.split(":")[0];
  if (family === "profile" || family === "method" || family === "place" || family === "home" || family === "learn" || family === "welcome") {
    return family;
  }
  return "place";
}

/** The line of one ledger row, from its kind and what it was about. The server never sends a sentence. */
export function ledgerLabel(entry: Pick<LedgerEntryView, "kind" | "labelArgs">, text: Text = copy): string {
  const args = entry.labelArgs ?? {};
  const reward = args.rewardId && rewardById(args.rewardId) ? text.rewards[args.rewardId].name : null;
  switch (entry.kind) {
    case "welcome":
      return text.ledger.welcome;
    case "purchase":
      return typeof args.amountCop === "number" && args.amountCop > 0 ? text.ledger.purchaseOf(args.amountCop) : text.ledger.purchase;
    case "grain_bonus":
      return text.ledger.grainBonus;
    case "tier_bonus":
      return text.tiers.ledgerBonus(text.tiers.names[args.tier ?? "plata"]);
    case "prepaid_bonus":
      return text.ledger.prepaidBonus;
    case "stamp_bonus":
      return args.stampKey
        ? text.ledger.stamp(stampLabel(args.stampKey, args.stampFamily ?? familyOfKey(args.stampKey), text))
        : text.ledger.stamp(text.logbook.families[args.stampFamily ?? "place"]);
    case "redemption":
      return reward ? text.ledger.redemption(reward) : text.ledger.redemptionPlain;
    case "redemption_release":
      return reward ? text.ledger.redemptionReturned(reward) : text.ledger.redemptionReturnedPlain;
    case "invitation":
      return text.ledger.invitationPlain;
    case "migration":
      return text.ledger.migration;
    case "adjustment":
      return text.ledger.adjustment;
    case "reversal":
      return args.reverses === undefined || args.reverses === "purchase" || args.reverses === "grain_bonus" || args.reverses === "stamp_bonus" || args.reverses === "prepaid_bonus" || args.reverses === "tier_bonus"
        ? text.ledger.reversalOfPurchase
        : text.ledger.reversal;
    case "expiry":
      return text.ledger.expiry;
    default:
      return text.ledger.adjustment;
  }
}

export function movementFrom(entry: LedgerEntryView, text: Text = copy): Movement {
  return {
    id: entry.id,
    date: entry.at,
    label: ledgerLabel(entry, text),
    store: houseLedgerName(entry.storeId, text),
    points: entry.delta,
  };
}

export type LocalParts = {
  draft: Draft;
  /** Only in a development build. */
  demo?: Demo;
  /** Ledger pages older than the ones Home carries, already fetched. */
  older?: { entries: LedgerEntryView[]; cursor: string | null };
};

/** The account the screens draw: the server's answer, plus the order kept on this phone. */
export function accountFrom(home: HomeDocument, local: LocalParts, text: Text = copy): Account {
  const member = home.member;
  const seen = new Set<string>();
  const entries = [...home.ledger, ...(local.older?.entries ?? [])].filter((entry) => {
    if (seen.has(entry.id)) return false;
    seen.add(entry.id);
    return true;
  });
  return {
    id: member.id,
    name: member.name,
    cedulaMasked: member.cedulaMasked,
    // an older server says nothing about the doors: a masked number means a cedula, and every account had a password
    hasCedula: member.hasCedula ?? member.cedulaMasked !== "••••",
    hasPassword: member.hasPassword ?? true,
    verificationLevel: member.verificationLevel,
    points: member.cerezas,
    level: member.level.held,
    earnedLevel: member.level.earned,
    tier: member.tier ?? null,
    stamps: member.stampCount,
    stampLog: home.stamps.map((stamp) => stampFrom(stamp, text)),
    visits: member.visits,
    lastPurchaseAt: member.lastPurchaseAt,
    createdAt: member.createdAt,
    storeId: member.homeStoreId ?? INITIAL_STORE,
    storeChosen: member.homeStoreId !== null && member.homeStoreId !== undefined,
    contacts: member.contacts,
    consents: member.consents,
    canRedeem: member.canRedeem,
    redemptionsFrozenUntil: member.redemptionsFrozenUntil,
    nudges: member.nudges,
    profileDetails: member.profileDetails ?? null,
    movements: entries.map((entry) => movementFrom(entry, text)),
    ledger: entries,
    olderMovements: local.older ? local.older.cursor : home.ledgerCursor,
    rewards: home.rewards,
    activeRedemption: home.activeRedemption,
    campaign: home.campaign,
    lastLedgerId: member.lastLedgerId,
    tasteAnswers: home.tasteAnswers,
    picks: home.personalised ? home.picks : [],
    personalised: home.personalised && home.picks.length > 0,
    table: local.draft.table,
    order: local.draft.order,
    ...(local.demo
      ? {
          balance: local.demo.balance,
          walletMovements: local.demo.walletMovements,
          ...(local.demo.lastOrder ? { lastOrder: local.demo.lastOrder } : {}),
        }
      : {}),
  };
}

/**
 * Whether what `GET /me` says differs from what the app holds: a new ledger row, a reward handed
 * over, "cédula vista" marked at the counter, a consent changed on another phone. Any of them
 * means Home has to be asked for again.
 */
export function memberChanged(held: MemberView, fresh: MemberView): boolean {
  return JSON.stringify(held) !== JSON.stringify(fresh);
}

/**
 * A clock time as people say it (`3:45 p. m`). A reward waits "until 3:45", never "for 6 more minutes".
 * Without the last full stop of `p. m.`: in the copy a time always closes its sentence, and the
 * sentence brings its own.
 */
export function clockTime(iso: string, locale: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  // non-breaking spaces (review N5): "p. m" never starts a line on its own
  return at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" }).replace(/\.$/, "").replace(/\s/g, "\u00a0");
}

/** The first name, to greet with. */
export function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

/* ------------------------------------------------------------------ */
/* What the app says and does about news from the server               */
/* ------------------------------------------------------------------ */

/** What a purchase registered at the counter does on the phone: the pour, the beans and one sentence. */
export function effectFromNews(news: HomeNews | null, text: Text = copy): Effect {
  if (!news) return {};
  const stamps = news.stamps.length;
  // schema 7: a new card is the bigger news; the stamps are a collection now
  if (news.tierUp) {
    const card = text.tiers.upNote(text.tiers.names[news.tierUp]);
    return { roast: "level", celebrate: true, note: news.earned > 0 ? `${text.notes.earned(news.earned, stamps)} ${card}` : card };
  }
  if (news.levelUp) {
    const level = text.notes.levelUp(text.levels[news.levelUp].name);
    return {
      roast: "level",
      celebrate: true,
      note: news.earned > 0 ? `${text.notes.earned(news.earned, stamps)} ${level}` : level,
    };
  }
  if (news.earned > 0) return { roast: "cup", celebrate: true, note: text.notes.earned(news.earned, stamps) };
  if (stamps > 0) return { celebrate: true, note: text.notes.newStamps(stamps) };
  return {};
}

export type RedemptionOutcome = { kind: "consumed" | "returned"; redemption: RedemptionView };

/**
 * What became of the reward that was waiting at the counter. Handing it over writes no ledger
 * row; giving the cerezas back (an expired or released hold) writes a `redemption_release`.
 */
export function redemptionOutcome(before: RedemptionView | null, next: Pick<HomeDocument, "activeRedemption" | "ledger">): RedemptionOutcome | null {
  if (!before) return null;
  if (next.activeRedemption?.id === before.id) return null;
  const returned = next.ledger.some((entry) => entry.kind === "redemption_release" && entry.redemptionId === before.id);
  return { kind: returned ? "returned" : "consumed", redemption: before };
}

function rewardName(rewardId: string, text: Text): string {
  return rewardById(rewardId) ? text.rewards[rewardId as keyof Text["rewards"]].name : text.ledger.redemptionPlain;
}

function joinNotes(...notes: (string | undefined)[]): string | undefined {
  const said = notes.filter((note): note is string => !!note);
  return said.length > 0 ? said.join(" ") : undefined;
}

/**
 * Everything the phone does when a fresh Home differs from the one it held: the purchase poured and
 * celebrated, and what became of the reward that was waiting on this phone. Rewards the phone did
 * not ask for (spent at the till from the code, or undone by a lead) are not a note: each opens its
 * own receipt (`counterReceipts` in `counter-news.ts`), so they are left out here.
 */
export function effectFromChange(before: Pick<HomeDocument, "activeRedemption">, next: Pick<HomeDocument, "activeRedemption" | "ledger" | "news">, text: Text = copy): Effect {
  const earned = effectFromNews(next.news, text);
  const found = redemptionOutcome(before.activeRedemption, next);
  // handed over and undone by a lead within one poll: it was delivered, and the void opens its own receipt
  const voided = !!found && found.kind === "returned" && !!next.news?.voided?.some((item) => item.redemptionId === found.redemption.id);
  const outcome = found && voided ? { ...found, kind: "consumed" as const } : found;
  const waiting = outcome ? (outcome.kind === "returned" ? text.redeem.returned(rewardName(outcome.redemption.rewardId, text)) : text.redeem.delivered(rewardName(outcome.redemption.rewardId, text))) : undefined;
  const note = joinNotes(waiting, earned.note);
  const celebrate = earned.celebrate || outcome?.kind === "consumed";
  return { ...earned, ...(celebrate ? { celebrate: true } : {}), ...(note ? { note } : {}) };
}

/* ------------------------------------------------------------------ */
/* The order kept on this phone                                        */
/* ------------------------------------------------------------------ */

/**
 * What a screen can ask the account to do without waiting for an answer.
 * The first four touch only this phone (the order being put together) or the member's own house.
 * The last four are the simulated flows of the trial version: they exist only in a development
 * build, behind the server's flags, and never change a cereza.
 */
export type Action =
  | { type: "chooseStore"; storeId: StoreId }
  | { type: "setTable"; table: string }
  | { type: "addToTable"; itemId: string }
  | { type: "removeFromTable"; itemId: string }
  | { type: "postOrder"; mode: OrderMode; payWith?: PaidWith }
  | { type: "clearLastOrder" }
  | { type: "claimCourtesy"; courtesy: Courtesy }
  | { type: "topUp"; amount: number; method: TopUpMethod; reference: string; bank?: string; storeId?: string };

export type DraftAction = Extract<Action, { type: "setTable" | "addToTable" | "removeFromTable" }> | { type: "clearOrder" };

export function isDraft(value: unknown): value is Draft {
  if (!value || typeof value !== "object") return false;
  const draft = value as Partial<Draft>;
  return (
    draft.version === 1 &&
    typeof draft.table === "string" &&
    Array.isArray(draft.order) &&
    draft.order.every(
      (line) => !!line && typeof line === "object" && typeof (line as TableLine).itemId === "string" && Number.isInteger((line as TableLine).quantity) && (line as TableLine).quantity > 0,
    )
  );
}

export function reduceDraft(draft: Draft, action: DraftAction): Draft {
  switch (action.type) {
    case "setTable":
      return { ...draft, table: action.table.replace(/\D/g, "").slice(0, 3) };

    case "addToTable": {
      const order = draft.order.map((line) => ({ ...line }));
      const line = order.find((entry) => entry.itemId === action.itemId);
      if (line) line.quantity += 1;
      else order.push({ itemId: action.itemId, quantity: 1 });
      return { ...draft, order };
    }

    case "removeFromTable": {
      const order = draft.order
        .map((line) => (line.itemId === action.itemId ? { ...line, quantity: line.quantity - 1 } : line))
        .filter((line) => line.quantity > 0);
      return { ...draft, order };
    }

    case "clearOrder":
      return { ...draft, order: [] };

    default:
      return draft;
  }
}

/** What the order adds up to. The cerezas are an estimate: the counter registers the ticket and the server counts. */
export function orderTotal(order: TableLine[]): { price: number; points: number; count: number } {
  let price = 0;
  let points = 0;
  let count = 0;
  for (const line of order) {
    const item = itemById(line.itemId);
    if (!item) continue;
    price += item.price * line.quantity;
    points += pointsForItem(item) * line.quantity;
    count += line.quantity;
  }
  return { price, points, count };
}

/** The line under the name on the card's back: the masked cedula, or the masked phone of an account whose door is its phone (21-Dec). */
export function cardCode(account: Pick<Account, "cedulaMasked" | "hasCedula" | "contacts">): string {
  if (account.hasCedula) return account.cedulaMasked;
  return account.contacts.find((contact) => contact.kind === "phone")?.masked ?? "";
}
