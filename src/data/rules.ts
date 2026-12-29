/**
 * Brújula, the house program: every constant and pure function, with no customer copy.
 * The guest counts cerezas; the code keeps calling them points.
 * COP 1.000 at the register = 1 cereza. Rules from the Brújula deck of 3 November 2026.
 *
 * This file is compiled three times (Expo root, `web/` and `api/`), so it must not
 * import anything and must not touch Node or DOM APIs. The server and the browser
 * read the same numbers from here: a rule is never rewritten on either side.
 */

/**
 * Bumped when a rule below changes. Stored on every purchase, ledger row, stamp and redemption.
 * 2: one delivered redemption per member per business day (owner, 30-Nov-2026), and no staff
 * member redeems on the account that has their own cedula.
 * 3: a reversal that comes up short leaves a debt that later credits pay first, and burns the
 * receipt; a receipt is the Odoo order reference padded to 5-3-4; a place stamp moves to the
 * purchase that still earns it instead of being revoked (30-Nov review).
 */
export const RULE_VERSION = 3;

export const PESOS_PER_POINT = 1000;

/** Whole-bean bags earn double: the house wants its coffee in the guest's kitchen. */
export const GRAIN_MULTIPLIER = 2;

/** Paying with the prepaid balance earns double, the way a registered Starbucks card does. Loading it earns nothing by itself. */
export const PREPAID_MULTIPLIER = 2;

/** Signing up: 100 cerezas and two stamps in the logbook. */
export const WELCOME_BONUS = 100;
export const WELCOME_STAMPS = 2;

/** Every first time (a profile, a method, a house, a bag, a tasting) is a stamp and 20 cerezas. */
export const STAMP_BONUS = 20;

/** A first time counts again after this many months. */
export const STAMP_MONTHS = 12;

/**
 * Levels climb on stamps, never on spend.
 * Travesía needs stamps from two families; Origen needs one from Casa and one from Aprender.
 */
export const STAMPS_FOR_TRAVESIA = 6;
export const STAMPS_FOR_ORIGEN = 12;

/** A level holds with one visit every 90 days. Resting longer drops one level, never two. */
export const LEVEL_KEEP_DAYS = 90;

/** Cerezas never expire while the guest keeps coming: only after 12 months without a purchase, with 30 days' notice. */
export const INACTIVITY_MONTHS = 12;
export const EXPIRY_NOTICE_DAYS = 30;

/** Coming from Leal: 910 points bought a cappuccino; 300 cerezas buy the same one. Rounded up for the member. */
export const LEAL_POINTS_PER_CAPPUCCINO = 910;

/** The Expo app still draws the eight-cup card. The web app runs the logbook. */
export const CUPS_FOR_FILTER = 8;

export type RewardId = "welcome" | "cappuccino" | "invite" | "bagPaz";

export const REWARD_IDS: readonly RewardId[] = ["welcome", "cappuccino", "invite", "bagPaz"];

export type Reward = {
  id: RewardId;
  points: number;
  /**
   * Schema 12: the member takes it once in their life. A delivered one that was not voided closes it
   * (`409 reward_already_claimed`); a void opens it again, the way it gives cerezas back.
   */
  oncePerMember?: boolean;
};

/**
 * Schema 12: «Tu primera experiencia de café premium», a very select coffee only for members.
 * Free (0 cerezas), once per member, no verification asked, handed over at the counter like any
 * other reward (the app's rotating QR, never the Wallet card).
 */
export const WELCOME_REWARD_ID: "welcome" = "welcome";

/** 300 is a cappuccino. 150 invites one for somebody else: the only way to pay less for the same coffee. */
export const REWARDS: readonly Reward[] = [
  { id: WELCOME_REWARD_ID, points: 0, oncePerMember: true },
  { id: "cappuccino", points: 300 },
  { id: "invite", points: 150 },
  { id: "bagPaz", points: 1000 },
];

/** The rewards bought with cerezas: the ones every per-cereza rate and balance band is cut at. */
export const PAID_REWARDS: readonly Reward[] = REWARDS.filter((reward) => reward.points > 0);

/** True for a reward a member takes once in their life (the welcome experience). */
export function isOncePerMember(reward: Pick<Reward, "oncePerMember">): boolean {
  return reward.oncePerMember === true;
}

export const CAPPUCCINO_POINTS = 300;

export function rewardById(id: string): Reward | undefined {
  return REWARDS.find((reward) => reward.id === id);
}

export type StampFamily = "profile" | "method" | "place" | "home" | "learn" | "welcome";

/** The five families that count for a level. Welcome stamps add to the total, not to the families. */
export const STAMP_FAMILIES: readonly StampFamily[] = ["profile", "method", "place", "home", "learn"];

export type Level = "rumbo" | "travesia" | "origen";

export const LEVELS: readonly Level[] = ["rumbo", "travesia", "origen"];

/**
 * Schema 11: loading the prepaid balance asks for verification level 2 (identity checked with a
 * provider, or in person at a store with the physical cédula). Money only goes into accounts whose
 * owner is known.
 */
export const WALLET_MIN_VERIFICATION_LEVEL = 2;

/** The houses of Colombia (migration 0008): Bogotá and Medellín open, Cartagena listed but not launched. */
export type StoreId =
  | "zona-g"
  | "calle-93"
  | "calle-85"
  | "usaquen"
  | "calle-109"
  | "calle-122"
  | "specialized"
  | "adidas"
  | "calle-79"
  | "calle-140"
  | "salitre"
  | "ciudad-del-rio"
  | "laureles"
  | "manila"
  | "provenza"
  | "getsemani";

export type Store = {
  id: StoreId;
  nearby: boolean;
};

/**
 * Zona G is marked nearest only inside this demo.
 * There is no GPS. Calle 93 keeps the name already used in the program ledger.
 */
export const STORES: readonly Store[] = [
  { id: "zona-g", nearby: true },
  { id: "calle-93", nearby: false },
  { id: "calle-85", nearby: false },
  { id: "usaquen", nearby: false },
  { id: "calle-109", nearby: false },
  { id: "calle-122", nearby: false },
  { id: "specialized", nearby: false },
  { id: "adidas", nearby: false },
  { id: "calle-79", nearby: false },
  { id: "calle-140", nearby: false },
  { id: "salitre", nearby: false },
  { id: "ciudad-del-rio", nearby: false },
  { id: "laureles", nearby: false },
  { id: "manila", nearby: false },
  { id: "provenza", nearby: false },
  { id: "getsemani", nearby: false },
];

export const INITIAL_STORE: StoreId = "calle-93";

export function storeById(id: string): Store {
  return STORES.find((store) => store.id === id) ?? STORES[1] ?? STORES[0]!;
}

export function pointsForPrice(price: number): number {
  return Math.floor(price / PESOS_PER_POINT);
}

/** A bag of beans. */
export function isGrain(category: string): boolean {
  return category === "coffee";
}

/** What a piece earns at the register: one cereza per COP 1.000, double on beans. */
export function pointsFor(price: number, category: string): number {
  return pointsForPrice(price) * (isGrain(category) ? GRAIN_MULTIPLIER : 1);
}

export type TicketInput = {
  /** The printed total of the receipt in COP, tax included, tip excluded. */
  amountCop: number;
  /** The part of that total that is whole-bean bags. Defaults to 0. */
  grainAmountCop?: number;
  /** True when the ticket was paid with the prepaid balance. */
  paidWithBalance?: boolean;
};

export type TicketPoints = {
  /** One cereza per COP 1.000 of the whole ticket. */
  base: number;
  /** The extra cerezas the beans add on top of `base`. */
  grainBonus: number;
  /** The extra cerezas paying with the balance adds. */
  prepaidBonus: number;
  total: number;
};

/**
 * What a ticket total earns at the counter, where the cashier types one amount and not the lines.
 *
 * ROUNDING IS PER TICKET: `floor((amount − grain) / 1000) + 2 × floor(grain / 1000)`, then
 * doubled when paid with the balance. `pointsFor` rounds per item, so a ticket of several
 * items can earn up to (items − 1) cerezas more here than item by item; it never earns less.
 * Stamp bonuses are not part of this number.
 */
export function ticketPoints({ amountCop, grainAmountCop = 0, paidWithBalance = false }: TicketInput): TicketPoints {
  const amount = Math.max(0, Math.floor(amountCop));
  const grain = Math.min(amount, Math.max(0, Math.floor(grainAmountCop)));
  const plain = pointsForPrice(amount - grain);
  const beans = pointsForPrice(grain);
  const base = plain + beans;
  const grainBonus = beans * (GRAIN_MULTIPLIER - 1);
  const prepaidBonus = paidWithBalance ? (base + grainBonus) * (PREPAID_MULTIPLIER - 1) : 0;
  return { base, grainBonus, prepaidBonus, total: base + grainBonus + prepaidBonus };
}

/** The cerezas a ticket total earns. See `ticketPoints` for the rounding rule and the split. */
export function pointsForTicket(input: TicketInput): number {
  return ticketPoints(input).total;
}

/**
 * Points still needed to redeem a reward.
 * The gap is the reward cost minus the balance on screen.
 * A balance of 280 against the cappuccino (300) is 20, not a fixed number.
 */
export function pointsStillNeeded(balance: number, cost: number): number {
  return cost - balance;
}

const CUP_CATEGORIES = new Set([
  "filter",
  "espresso",
  "signature",
  "matcha",
  "cold-brew",
]);

export function isCup(category: string): boolean {
  return CUP_CATEGORIES.has(category);
}

/** The level the stamps have earned. */
export function levelFor(stamps: readonly { family: StampFamily }[]): Level {
  const families = new Set(stamps.map((stamp) => stamp.family).filter((family) => family !== "welcome"));
  const count = stamps.length;
  if (count >= STAMPS_FOR_ORIGEN && families.has("home") && families.has("learn")) return "origen";
  if (count >= STAMPS_FOR_TRAVESIA && families.size >= 2) return "travesia";
  return "rumbo";
}

/** The level the guest holds today: one step down after 90 days without a purchase. The stamps stay. */
export function levelHeld(
  stamps: readonly { family: StampFamily }[],
  lastPurchaseAt: string | undefined,
  now: Date,
): Level {
  const earned = levelFor(stamps);
  if (!lastPurchaseAt) return earned;
  const days = (now.getTime() - new Date(lastPurchaseAt).getTime()) / 86_400_000;
  if (days <= LEVEL_KEEP_DAYS) return earned;
  const index = LEVELS.indexOf(earned);
  return LEVELS[Math.max(0, index - 1)] ?? "rumbo";
}

/** How many stamps open the next level, or null at Origen. */
export function stampsForNextLevel(level: Level): number | null {
  if (level === "rumbo") return STAMPS_FOR_TRAVESIA;
  if (level === "travesia") return STAMPS_FOR_ORIGEN;
  return null;
}

/** Leal points into cerezas: what bought a cappuccino still buys one. 771 points are 255 cerezas. */
export function lealToPoints(lealPoints: number): number {
  return Math.ceil((Math.max(0, lealPoints) * CAPPUCCINO_POINTS) / LEAL_POINTS_PER_CAPPUCCINO);
}

/** The stamp a visit to a house leaves. The only stamp the counter grants on day one. */
export function placeStampKey(storeId: string): string {
  return `place:${storeId}`;
}

/** The two stamps a new member starts with. */
export function welcomeStampKey(index: number): string {
  return `welcome:${index + 1}`;
}

/**
 * Until when a stamp still counts as "already seen": the same first time earns again after this instant.
 * Computed in UTC so the server and every phone agree.
 */
export function stampFreshUntil(earnedAt: Date): Date {
  const again = new Date(earnedAt.getTime());
  again.setUTCMonth(again.getUTCMonth() + STAMP_MONTHS);
  return again;
}

/* ------------------------------------------------------------------ */
/* Counter and account rules of the pilot (program terms, version 1). */
/* ------------------------------------------------------------------ */

/** The smallest and the largest ticket a cashier can register. */
export const TICKET_MIN_COP = 1000;
export const TICKET_MAX_COP = 300_000;

/** How many purchases one member can have registered in one business day. */
export const MEMBER_DAILY_PURCHASES = 3;

/**
 * A receipt reference is the WHOLE Odoo order reference of the ticket, never its last digits:
 * `Orden 00367-033-0118` is session (up to 5 digits), login (up to 3) and sequence (up to 4).
 * Stored zero padded to 5-3-4: always `RECEIPT_DIGITS` digits.
 */
export const RECEIPT_SEGMENT_DIGITS = [5, 3, 4] as const;
export const RECEIPT_DIGITS = 12;
/**
 * Kept for the screens that still read them: a stored reference is exactly `RECEIPT_DIGITS`
 * digits now (rows written before rule version 3 may have 8 to 24, without padding).
 */
export const RECEIPT_MIN_DIGITS = RECEIPT_DIGITS;
export const RECEIPT_MAX_DIGITS = RECEIPT_DIGITS;

/**
 * The three segments as typed: `(\d{1,5})-(\d{1,3})-(\d{1,4})`, or the same with spaces instead of
 * hyphens, optionally after the word `Orden`. Anything else is not an order reference.
 */
const RECEIPT_PATTERN = /^(?:orden\s*)?(\d{1,5})(?:\s*-\s*|\s+)(\d{1,3})(?:\s*-\s*|\s+)(\d{1,4})$/i;

export type ReceiptParts = {
  /** The stored spelling: `003670330118`. */
  reference: string;
  /** The digits as typed, without padding (`36733118` for `367-33-118`): what a cedula check compares too. */
  typedDigits: string;
};

/** The reference and the digits as typed, or null when the input is not an Odoo order reference. */
export function parseReceiptRef(input: string): ReceiptParts | null {
  if (typeof input !== "string" || input.length > 64) return null;
  const match = RECEIPT_PATTERN.exec(input.trim());
  if (!match) return null;
  const segments = [match[1] ?? "", match[2] ?? "", match[3] ?? ""];
  const reference = segments.map((segment, index) => segment.padStart(RECEIPT_SEGMENT_DIGITS[index] ?? 0, "0")).join("");
  // an order reference that is all zeros is a placeholder, not a ticket
  if (/^0+$/.test(reference)) return null;
  return { reference, typedDigits: segments.join("") };
}

/**
 * The one spelling of a receipt reference: the 5-3-4 segments zero padded, `RECEIPT_DIGITS` digits.
 * `Orden 00367-033-0118`, `367-33-118` and `367 033 0118` all give `003670330118`. Null for anything
 * that is not an order reference (bare digits, a wrong segment length, a fragment), so a partial or
 * differently padded number can never be stored and dodge the "one receipt, one accrual" rule.
 */
export function normaliseReceiptRef(input: string): string | null {
  return parseReceiptRef(input)?.reference ?? null;
}

/**
 * Earning is free, and so is redeeming the basic rewards (21-Dec, Felipe: the basic level asks for
 * no document). Level 1 (the cedula seen at the counter) is asked only by the larger rewards
 * (`requiredLevelForReward`).
 */
export const REDEEM_MIN_VERIFICATION_LEVEL = 0;

/**
 * 21-Dec / 29-Dec: the sign-in code sent to a mobile by Twilio Verify: six digits, ten minutes
 * (Verify's own life for a code; the phone proof a sign-up carries lives as long), five tries
 * (Verify's own count; the server's throttle slows the guesses on top).
 */
export const LOGIN_CODE_LENGTH = 6;
export const LOGIN_CODE_MINUTES = 10;
export const LOGIN_CODE_ATTEMPTS = 5;

/**
 * 29-Dec: how often codes may be asked for, counted on the server (each one costs the house money,
 * and a shop's Wi-Fi puts many customers behind one address).
 */
/** The same number may ask again after this many seconds; the app shows the countdown. */
export const OTP_RESEND_SECONDS = 60;
export const OTP_PER_PHONE_PER_HOUR = 5;
export const OTP_PER_PHONE_PER_DAY = 10;
/** Per client network (/24 or /64): a whole store's Wi-Fi in an hour. */
export const OTP_PER_NETWORK_PER_HOUR = 40;
/** The house's own daily cap when `OTP_DAILY_LIMIT` is not set (Santiago, 29-Dec: 50 while the pilot is small). */
export const OTP_DAILY_LIMIT_DEFAULT = 50;
/** The country the selector starts on, and the only one when `OTP_ALLOWED_COUNTRIES` is not set. */
export const OTP_DEFAULT_COUNTRY = "CO";

/** A redemption waits this long at the counter before its cerezas go back. Never shown as a countdown. */
export const REDEMPTION_HOLD_MINUTES = 10;

/** A cashier can undo their own entry for this long; a lead, the same business day; an admin, any time. */
export const CASHIER_REVERSAL_MINUTES = 15;

/** The member's counter QR lives two minutes and is refreshed every minute. */
export const COUNTER_TOKEN_SECONDS = 120;
export const COUNTER_TOKEN_REFRESH_SECONDS = 60;

/** After resolving a member the counter has ten minutes to act on them. */
export const MEMBER_REF_MINUTES = 10;

/**
 * 29-Dec: changing the mobile (the door) needs a session opened, or re-confirmed with a code to
 * the current number, less than this many minutes ago. Longer than a code lives (10), so the
 * code to the new number can still be typed.
 */
export const PHONE_CHANGE_FRESH_MINUTES = 15;

/**
 * How many typed cedulas that matched nobody one staff member gets per rolling hour at the
 * counter (resolve, "cédula vista", reset code) before every typed cedula waits (`429
 * rate_limited`). Far above an hour of typing mistakes at a busy till, far below what walking
 * through a range of numbers needs. A cedula that matches is never counted, and a QR never waits.
 */
export const TYPED_CEDULA_MISSES_PER_HOUR = 20;

/**
 * Sign-ups refused because the cedula already has an account, per invite code per rolling hour,
 * before that invite answers `429 rate_limited` to every sign-up for the rest of the hour. Each
 * refusal is audited (`member.signup_refused`). A few are people who forgot they joined; many are
 * somebody asking "is this number a member?" through a shared code.
 */
export const SIGNUP_TAKEN_PER_INVITE_PER_HOUR = 5;

/** A staff setup code: handed over by an admin, single use, valid for two days, few attempts. */
export const SETUP_CODE_HOURS = 48;
export const SETUP_CODE_ATTEMPTS = 5;

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

/* ---------- what a form field can be: one reading for the server and the browser ---------- */

/** A cedula de ciudadanía, without separators or leading zeros. */
export const CEDULA_MIN_DIGITS = 6;
export const CEDULA_MAX_DIGITS = 10;

/** A member's name, spaces collapsed and trimmed. */
export const NAME_MIN_LENGTH = 2;
export const NAME_MAX_LENGTH = 80;

/**
 * Digits only, without separators or leading zeros, or null when it cannot be a cedula:
 * - 6 to 10 digits (cédula de ciudadanía; numeric documents only on Monday);
 * - a 10-digit number is a NUIP and those start with 1;
 * - not one digit repeated (`11111111`), which is what people type to skip a form.
 * The server hashes what this returns; the browser only uses it to save a round trip.
 */
export function normaliseCedula(input: string): string | null {
  if (typeof input !== "string" || input.length > 40) return null;
  const compact = input.replace(/[\s.,\-'’]/g, "");
  if (!/^\d+$/.test(compact)) return null;
  const digits = compact.replace(/^0+/, "");
  if (digits.length < CEDULA_MIN_DIGITS || digits.length > CEDULA_MAX_DIGITS) return null;
  if (digits.length === 10 && !digits.startsWith("1")) return null;
  if (/^(\d)\1+$/.test(digits)) return null;
  return digits;
}

/**
 * A phone or an email as the account keeps it, or null when it cannot be one. A Colombian mobile
 * typed without its prefix gets `+57`; an email is trimmed and lower-cased. (`kind` is the
 * contract's `ContactKind`, spelled out here because this file imports nothing.)
 */
export function normaliseContact(kind: "phone" | "email", input: string): string | null {
  if (kind === "phone") {
    let digits = input.trim().replace(/[\s\-.()]/g, "");
    if (/^3\d{9}$/.test(digits)) digits = `+57${digits}`;
    return /^\+[1-9]\d{7,14}$/.test(digits) ? digits : null;
  }
  const email = input.trim().toLowerCase();
  return email.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : null;
}

/** A redemption is open to this member only from this verification level. */
export function canRedeemAt(verificationLevel: number): boolean {
  return verificationLevel >= REDEEM_MIN_VERIFICATION_LEVEL;
}

/** Rewards that cost more than this wait for the cedula seen at the counter (level 1). */
export const LARGE_REDEMPTION_POINTS = 300;

/**
 * The verification level a reward asks for: none up to 300 cerezas (the basic level, with a phone
 * and a name; 21-Dec), 1 above (the cedula seen once at the counter). Level 2 (a provider) is for
 * the prepaid balance, not for a reward.
 */
export function requiredLevelForReward(reward: Reward): 0 | 1 | 2 {
  return reward.points > LARGE_REDEMPTION_POINTS ? 1 : 0;
}

/* ------------------------------------------------------------------ */
/* Redemption at the counter (program terms, version 2).              */
/* ------------------------------------------------------------------ */

/** After the member's QR is read for a redemption, the counter has this long to hand over one reward. */
export const PRESENCE_MINUTES = 3;

/** A search hit opens the scanner for this long. */
export const CANDIDATE_REF_MINUTES = 5;

/** Delivered redemptions per member per business day, app and counter together. A voided one still counts. Owner, 30-Nov-2026: one. */
export const MEMBER_DAILY_REDEMPTIONS = 1;

/** Voids one store lead may make in a business day. An admin has no cap. */
export const LEAD_VOIDS_PER_DAY = 5;

/**
 * Name and email search at the counter: at most this many rows, never a count beyond it. There is
 * no per-person cap on searches (owner, 30-Nov-2026): every search is audited with the ids it
 * returned, `counter_search` switches it off, and the generic per-IP limit applies as to any route.
 */
export const COUNTER_SEARCH_MAX_RESULTS = 5;

/** A search with results and no QR read of one of them within this long counts as "sin atender". */
export const SEARCH_FOLLOW_UP_MINUTES = 5;

/* ------------------------------------------------------------------ */
/* When the panel prints a number (thresholds, not programme rules).  */
/* ------------------------------------------------------------------ */

export const FIDELITY_RETURN_DAYS = 30;
export const FIDELITY_ENTRY_DAYS = 90;
export const ACTIVE_WINDOW_DAYS = 30;
export const ACTIVE_LONG_WINDOW_DAYS = 90;
export const RATIO_MIN_BASE = 20;
export const REDEMPTION_RATE_MIN_DAYS = 30;
export const COHORT_MIN_SIZE = 10;
export const DURATION_MIN_SAMPLE = 10;
export const TICKET_MIN_SAMPLE = 5;
export const FREQUENCY_MIN_MEMBERS = 10;
export const OBSERVED_VALUE_MIN_REDEMPTIONS = 30;
/** A group of fewer people than this is never shown on its own. */
export const SMALL_GROUP = 5;
export const PERCENT_MIN_RESPONDENTS = 30;
export const RECENCY_BAND_DAYS = { active: 30, atRisk: 60, dormant: 90 } as const;
export const MEMBER_EXPORT_MAX_ROWS = 5000;
export const MEMBER_EXPORTS_PER_HOUR = 10;
export const CONCENTRATION_SHARE = 0.8;
export const CONCENTRATION_MIN_PURCHASES = 5;
export const OPS_MANY_VOIDS = 3;
export const OPS_KEYBOARD_REDEMPTIONS = 3;
export const OPS_UNFOLLOWED_SEARCHES = 5;

/* ------------------------------------------------------------------ */
/* Orders from the menu (schema 4: the comandas of our own stores)    */
/* ------------------------------------------------------------------ */

/**
 * A signed-in member sends what they mean to ask for from the menu inside the app; the bar sees it
 * on `/comandas`. Payment stays at the till and an order never moves cerezas: the cashier registers
 * the purchase at `/barra` when it is paid. The server takes the names and prices the phone sends as
 * information (the till charges what Odoo says) and only checks their shape and these limits.
 */

/** Orders a member may have open (received, not yet delivered or cancelled) at once, across stores. */
export const ORDER_MAX_OPEN_PER_MEMBER = 3;
/** Orders a member may send in a rolling hour, whatever happened to them (`429 rate_limited`). */
export const ORDER_MAX_PER_MEMBER_PER_HOUR = 8;
/** Lines on one order. */
export const ORDER_MAX_LINES = 20;
/** Units of one line. */
export const ORDER_MAX_QUANTITY = 20;
/** The highest table number a QR or a guest can name. */
export const ORDER_MAX_TABLE = 999;
/** A short note on a line ("sin azúcar", "leche de avena"). */
export const ORDER_NOTE_MAX_LENGTH = 80;
/** «Pide y recoge» (`togo`): when the member will be at the counter, in minutes from sending. 10 is «as soon as possible». */
export const ORDER_PICKUP_MINUTES = [10, 20, 30, 45, 60] as const;
export type OrderPickupMinutes = (typeof ORDER_PICKUP_MINUTES)[number];
/** The name of a line as the menu shows it, and its size or blend. */
export const ORDER_ITEM_NAME_MAX_LENGTH = 80;
export const ORDER_ITEM_SIZE_MAX_LENGTH = 40;
/** An item id of the menu: lower case letters, digits and dashes. */
export const ORDER_ITEM_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** The menu price of one unit, informative: the till charges what Odoo says. */
export const ORDER_UNIT_PRICE_MAX_COP = 2_000_000;
/** A typed reason to cancel an order. */
export const ORDER_CANCEL_NOTE_MAX_LENGTH = 200;
/** A ticket wears «Nuevo» on the board for its first minute. */
export const ORDER_FRESH_SECONDS = 60;
/** The member's app shows a closed order this long after it closed. */
export const ORDER_RECENT_HOURS = 12;

/** Letters of the order code. No I or O: they read as one and zero across a bar. */
export const ORDER_CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
/** Numbers per letter: A-1 … A-99, then B-1. */
export const ORDER_CODE_PER_LETTER = 99;
/** The orders one store can take in one business day (24 letters of 99). */
export const ORDER_MAX_PER_STORE_PER_DAY = ORDER_CODE_LETTERS.length * ORDER_CODE_PER_LETTER;

/**
 * The short, human code of the n-th order of a store's business day (n from 1): «A-1» … «A-99»,
 * «B-1» … Unique per store per business day; the bar calls it out and prints it big.
 */
export function orderCode(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > ORDER_MAX_PER_STORE_PER_DAY) {
    throw new RangeError(`order sequence out of range: ${sequence}`);
  }
  const letter = ORDER_CODE_LETTERS[Math.floor((sequence - 1) / ORDER_CODE_PER_LETTER)]!;
  return `${letter}-${((sequence - 1) % ORDER_CODE_PER_LETTER) + 1}`;
}

/** What a list of lines adds up to at menu price (informative). */
export function orderTotalCop(lines: readonly { quantity: number; unitPriceCop: number }[]): number {
  return lines.reduce((sum, line) => sum + line.quantity * line.unitPriceCop, 0);
}

/**
 * The address of the bar's Epson as somebody typed it: no scheme, no path, at most 80 characters.
 * `validPrinterIp` says whether what is left is four numbers or a name on the network, with an
 * optional port. The board and the server read it the same way.
 */
export function cleanPrinterIp(text: string): string {
  return text.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").slice(0, 80);
}

export function validPrinterIp(ip: string): boolean {
  return /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:\d{2,5})?$/.test(ip);
}

/* ---------- «¿Cómo estuvo?»: feedback after a visit (schema 6) ---------- */

/** Stars of a rating: 1 to 5. */
export const FEEDBACK_RATING_MIN = 1;
export const FEEDBACK_RATING_MAX = 5;
/** The optional comment, at most this many characters. */
export const FEEDBACK_COMMENT_MAX_LENGTH = 280;
/** A delivered order or a registered purchase can be rated for this long afterwards. */
export const FEEDBACK_WINDOW_HOURS = 24;
/** A rating this low or lower raises an alert for the store's leads and the admin, with or without a comment. */
export const FEEDBACK_ALERT_MAX_RATING = 2;

/** The topics a comment can be about (the model chooses among these and nothing else). */
export const FEEDBACK_TOPICS = [
  "servicio",
  "tiempo_de_espera",
  "temperatura",
  "sabor",
  "preparacion",
  "precio",
  "limpieza",
  "ambiente",
  "app",
  "otro",
] as const;
export type FeedbackTopic = (typeof FEEDBACK_TOPICS)[number];

/** A comment as it is kept: one line of text, trimmed, at most `FEEDBACK_COMMENT_MAX_LENGTH`; empty is none. */
export function cleanFeedbackComment(text: string | null | undefined): string | null {
  const clean = (text ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, FEEDBACK_COMMENT_MAX_LENGTH) : null;
}

/* ---------- the AI layer (schema 6) ---------- */

/** An AI profile older than this is not used: Home falls back to the rules. */
export const AI_PROFILE_FRESH_DAYS = 7;
/** At most this many AI picks on Home. */
export const AI_PICKS_MAX = 8;
/** An AI pick's reason, in Spanish, at most this many characters. */
export const AI_REASON_MAX_LENGTH = 60;
/** The one-line taste summary of an AI profile. */
export const AI_SUMMARY_MAX_LENGTH = 140;
/** The summary of one comment's analysis. */
export const AI_FEEDBACK_SUMMARY_MAX_LENGTH = 120;

/** The segments an AI profile may tag a member with (and nothing else). */
export const AI_SEGMENTS = [
  "morning_regular",
  "afternoon_regular",
  "evening_regular",
  "espresso_lover",
  "milk_drinks",
  "filter_curious",
  "cold_drinks",
  "no_coffee",
  "sweet_tooth",
  "savoury_breakfast",
  "light_eater",
  "home_brewer",
  "explorer",
  "creature_of_habit",
  "new_member",
  "at_risk",
] as const;
export type AiSegment = (typeof AI_SEGMENTS)[number];

/* ------------------------------------------------------------------ */
/* Tarjetas: Café, Plata, Oro y Negra (schema 7)                      */
/* ------------------------------------------------------------------ */

/**
 * The card a member holds, earned by how often they come AND how much they spend at Libertario in
 * a rolling window (owner, 30-Nov-2026: "mucho más difíciles"). They replace Rumbo, Travesía and
 * Origen as the level the product shows; the stamps stay as a collection and no longer decide it.
 *
 * - A «visita» is a distinct business date (Bogotá) with at least one posted, not reversed, purchase.
 * - Spend is the sum of posted purchase amounts in COP. Both are counted over the last
 *   `windowDays` business dates, today included.
 * - Every condition of a card is required (visits AND spend AND stores).
 * - Up: at once, when an evaluation finds the member qualifies for a higher card (a purchase, the
 *   daily run). Down: one card at a time, only after `graceDays` below the card held; a reversal
 *   or a quiet month can start the grace, never drop a card on the spot.
 * - The card's multiplier is applied to the cerezas of the ticket of every purchase registered
 *   while it is held (the card shown at the till), floor, as its own ledger row.
 *
 * Every number here is the seeded default of migration 0007: the admin changes them from the panel
 * (a new version of `tier_configs`); the server always reads the version in force.
 */
export type Tier = "cafe" | "plata" | "oro" | "negra";

export const TIERS: readonly Tier[] = ["cafe", "plata", "oro", "negra"];

export const TIER_WINDOW_DAYS = 90;
export const TIER_GRACE_DAYS = 30;
/** Months of the «Tu tarjeta» chart, the current one included. */
export const TIER_SERIES_MONTHS = 6;
/** «Cerca de subir» in the panel: every condition of the next card at this share or more. */
export const TIER_NEAR_SHARE = 0.8;

/** What the admin may set. A multiplier is in permille: 1100 is ×1,10. */
export const TIER_WINDOW_DAYS_MIN = 28;
export const TIER_WINDOW_DAYS_MAX = 365;
export const TIER_GRACE_DAYS_MIN = 0;
export const TIER_GRACE_DAYS_MAX = 120;
export const TIER_MULTIPLIER_MIN_PERMILLE = 1000;
export const TIER_MULTIPLIER_MAX_PERMILLE = 3000;
export const TIER_VISITS_MAX = 366;
export const TIER_SPEND_MAX_COP = 100_000_000;
export const TIER_STORES_MAX = 20;
export const TIER_PERKS_MAX = 10;
export const TIER_PERK_TITLE_MAX = 80;
export const TIER_PERK_BODY_MAX = 200;
export const TIER_NOTE_MAX = 280;

/** The pictogram of a perk: coffee, coworking, meeting room, surprise (a secret), gift, event. */
export const TIER_PERK_ICONS = ["coffee", "coworking", "meeting", "surprise", "gift", "event"] as const;
export type TierPerkIcon = (typeof TIER_PERK_ICONS)[number];

/**
 * A benefit of a card, in words. Informational for now: only the multiplier is applied by the
 * server. A `secret` perk is sent to a member only once they hold that card or a higher one.
 */
export type TierPerk = { icon: TierPerkIcon; title: string; body: string; secret: boolean };

export type TierLevelRule = {
  tier: Tier;
  /** Café is where everyone starts: its thresholds are 0. */
  minVisits: number;
  minSpendCop: number;
  minStores: number;
  multiplierPermille: number;
  perks: TierPerk[];
};

export type TierRules = {
  windowDays: number;
  graceDays: number;
  /** One per tier, in `TIERS` order. */
  levels: TierLevelRule[];
};

/** The defaults of migration 0007 (a proposal the owner reviews; the admin edits them). */
export const DEFAULT_TIER_RULES: TierRules = {
  windowDays: TIER_WINDOW_DAYS,
  graceDays: TIER_GRACE_DAYS,
  levels: [
    { tier: "cafe", minVisits: 0, minSpendCop: 0, minStores: 0, multiplierPermille: 1000, perks: [] },
    {
      tier: "plata",
      minVisits: 12,
      minSpendCop: 600_000,
      minStores: 1,
      multiplierPermille: 1100,
      perks: [
        { icon: "gift", title: "Bebida de cumpleaños", body: "La bebida que quieras, por nuestra cuenta, la semana de tu cumpleaños.", secret: false },
        { icon: "coffee", title: "Prioridad en lanzamientos", body: "Pruebas los cafés nuevos antes que nadie.", secret: false },
        { icon: "coworking", title: "Pase de coworking", body: "2 jornadas al mes con refill de café filtrado.", secret: false },
        { icon: "surprise", title: "Tu bebida de la casa, a tu nombre", body: "Propuesta: la barra la prepara como te gusta y la llama por tu nombre.", secret: true },
      ],
    },
    {
      tier: "oro",
      minVisits: 24,
      minSpendCop: 1_500_000,
      minStores: 1,
      multiplierPermille: 1250,
      perks: [
        { icon: "coffee", title: "Una cortesía al mes", body: "Un café de la carta por nuestra cuenta, cada mes.", secret: false },
        { icon: "event", title: "Invitación a catas", body: "Te reservamos un lugar en las catas de la casa.", secret: false },
        { icon: "coworking", title: "Coworking en horario valle", body: "Cuando quieras, con refill de café.", secret: false },
        { icon: "meeting", title: "Sala de reuniones", body: "2 horas al mes.", secret: false },
        { icon: "surprise", title: "Una cata privada", body: "Propuesta: una cata privada para ti y un invitado.", secret: true },
      ],
    },
    {
      tier: "negra",
      minVisits: 45,
      minSpendCop: 3_500_000,
      minStores: 2,
      multiplierPermille: 1500,
      perks: [
        { icon: "coffee", title: "Cortesía cada dos semanas", body: "Un café de la carta por nuestra cuenta, cada quince días.", secret: false },
        { icon: "coffee", title: "Café de lote numerado", body: "Acceso a los lotes pequeños y numerados de la casa.", secret: false },
        { icon: "event", title: "Experiencias en finca y detrás de la barra", body: "Conoce el origen y prepara con el equipo.", secret: false },
        { icon: "coworking", title: "Tu oficina en la casa", body: "Coworking sin límite con refill de café.", secret: false },
        { icon: "meeting", title: "Sala de reuniones especial", body: "4 horas al mes, con un invitado.", secret: false },
        { icon: "surprise", title: "Un día en la finca", body: "Propuesta: un día en la finca con el equipo de origen.", secret: true },
      ],
    },
  ],
};

/** What the window holds for one member. */
export type TierActivity = { visits: number; spendCop: number; stores: number };

export function tierRank(tier: Tier): number {
  return TIERS.indexOf(tier);
}

/** The card above, or null at Negra. */
export function nextTier(tier: Tier): Tier | null {
  return TIERS[tierRank(tier) + 1] ?? null;
}

/** The card below, or null at Café. */
export function previousTier(tier: Tier): Tier | null {
  const index = tierRank(tier);
  return index > 0 ? (TIERS[index - 1] ?? null) : null;
}

export function tierRule(rules: TierRules, tier: Tier): TierLevelRule {
  const rule = rules.levels.find((level) => level.tier === tier);
  if (!rule) throw new Error(`tier rules without ${tier}`);
  return rule;
}

/** Every condition at once: visits AND spend AND stores. */
export function qualifiesFor(activity: TierActivity, rule: Pick<TierLevelRule, "minVisits" | "minSpendCop" | "minStores">): boolean {
  return activity.visits >= rule.minVisits && activity.spendCop >= rule.minSpendCop && activity.stores >= rule.minStores;
}

/** The highest card the window qualifies for. Café always. */
export function qualifiedTier(activity: TierActivity, rules: TierRules): Tier {
  let best: Tier = "cafe";
  for (const tier of TIERS) if (qualifiesFor(activity, tierRule(rules, tier))) best = tier;
  return best;
}

/**
 * The share of a card's conditions the window already holds: the smallest of visits, spend and
 * stores against what the card asks (each capped at 1). 1 means it qualifies.
 */
export function tierCloseness(activity: TierActivity, rule: Pick<TierLevelRule, "minVisits" | "minSpendCop" | "minStores">): number {
  const share = (have: number, need: number) => (need <= 0 ? 1 : Math.min(1, Math.max(0, have) / need));
  return Math.min(share(activity.visits, rule.minVisits), share(activity.spendCop, rule.minSpendCop), share(activity.stores, rule.minStores));
}

/** The extra cerezas a card adds to a ticket: floor(cerezas × (multiplier − 1)). Never negative. */
export function tierBonus(ticketCerezas: number, multiplierPermille: number): number {
  const base = Math.max(0, Math.floor(ticketCerezas));
  const extra = Math.max(0, Math.floor(multiplierPermille) - 1000);
  return Math.floor((base * extra) / 1000);
}

/** `YYYY-MM-DD` plus whole days, on the calendar (no time zone involved). */
export function addDaysToIsoDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const at = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) + days * 86_400_000);
  return at.toISOString().slice(0, 10);
}

/** The first business date of the window that ends today. */
export function tierWindowStart(today: string, windowDays: number): string {
  return addDaysToIsoDate(today, -(Math.max(1, windowDays) - 1));
}

export type TierState = {
  tier: Tier;
  /** The last business date the card is kept while below it; null when the member qualifies. */
  graceUntil: string | null;
};

export type TierChange = "up" | "down" | "grace_started" | "grace_cleared";

export type TierStep = TierState & { change: TierChange | null };

/**
 * One evaluation. `qualified` is what the window holds today; `today` is the business date.
 * - Up at once to the card qualified for (several steps if the window allows it); grace cleared.
 * - Qualifying for the card held again clears the grace.
 * - Below it: the grace starts (the card is kept until `today + graceDays`); once that date has
 *   passed, one step down, and a new grace if the member is still below the lower card.
 *   `allowDown: false` (never used by the server today) only lets the grace start.
 */
export function stepTier(state: TierState, qualified: Tier, today: string, rules: Pick<TierRules, "graceDays">, options: { allowDown?: boolean } = {}): TierStep {
  const held = tierRank(state.tier);
  const now = tierRank(qualified);
  if (now > held) return { tier: qualified, graceUntil: null, change: "up" };
  if (now === held) return state.graceUntil === null ? { ...state, change: null } : { tier: state.tier, graceUntil: null, change: "grace_cleared" };
  if (state.graceUntil === null) return { tier: state.tier, graceUntil: addDaysToIsoDate(today, rules.graceDays), change: "grace_started" };
  if (today > state.graceUntil && options.allowDown !== false) {
    const lower = previousTier(state.tier) ?? "cafe";
    const graceUntil = now < tierRank(lower) ? addDaysToIsoDate(today, rules.graceDays) : null;
    return { tier: lower, graceUntil, change: "down" };
  }
  return { ...state, change: null };
}

export type TierRulesIssue = { path: string; issue: "invalid" | "out_of_range" | "not_increasing" | "too_long" | "required" };

/**
 * What is wrong with a set of rules the admin wants to save, if anything:
 * thresholds strictly increasing from Plata to Negra (visits and spend; stores never fewer),
 * multipliers from ×1 and never lower than the card below, Café at zero, bounded perks.
 * Paths: `windowDays`, `levels.<tier>.minVisits`, `levels.<tier>.perks.<n>.title`…
 */
export function checkTierRules(rules: TierRules): TierRulesIssue[] {
  const issues: TierRulesIssue[] = [];
  const int = (value: unknown, min: number, max: number) => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
  if (!int(rules.windowDays, TIER_WINDOW_DAYS_MIN, TIER_WINDOW_DAYS_MAX)) issues.push({ path: "windowDays", issue: "out_of_range" });
  if (!int(rules.graceDays, TIER_GRACE_DAYS_MIN, TIER_GRACE_DAYS_MAX)) issues.push({ path: "graceDays", issue: "out_of_range" });
  if (!Array.isArray(rules.levels) || rules.levels.length !== TIERS.length || rules.levels.some((level, index) => level.tier !== TIERS[index])) {
    issues.push({ path: "levels", issue: "invalid" });
    return issues;
  }
  let previous: TierLevelRule | null = null;
  for (const level of rules.levels) {
    const at = `levels.${level.tier}`;
    const first = level.tier === "cafe";
    if (!int(level.minVisits, 0, TIER_VISITS_MAX)) issues.push({ path: `${at}.minVisits`, issue: "out_of_range" });
    else if (first && level.minVisits !== 0) issues.push({ path: `${at}.minVisits`, issue: "invalid" });
    else if (previous && level.minVisits <= previous.minVisits) issues.push({ path: `${at}.minVisits`, issue: "not_increasing" });
    if (!int(level.minSpendCop, 0, TIER_SPEND_MAX_COP)) issues.push({ path: `${at}.minSpendCop`, issue: "out_of_range" });
    else if (first && level.minSpendCop !== 0) issues.push({ path: `${at}.minSpendCop`, issue: "invalid" });
    else if (previous && level.minSpendCop <= previous.minSpendCop) issues.push({ path: `${at}.minSpendCop`, issue: "not_increasing" });
    if (!int(level.minStores, 0, TIER_STORES_MAX)) issues.push({ path: `${at}.minStores`, issue: "out_of_range" });
    else if (first && level.minStores !== 0) issues.push({ path: `${at}.minStores`, issue: "invalid" });
    else if (previous && level.minStores < previous.minStores) issues.push({ path: `${at}.minStores`, issue: "not_increasing" });
    if (!int(level.multiplierPermille, TIER_MULTIPLIER_MIN_PERMILLE, TIER_MULTIPLIER_MAX_PERMILLE)) issues.push({ path: `${at}.multiplierPermille`, issue: "out_of_range" });
    else if (first && level.multiplierPermille !== 1000) issues.push({ path: `${at}.multiplierPermille`, issue: "invalid" });
    else if (previous && level.multiplierPermille < previous.multiplierPermille) issues.push({ path: `${at}.multiplierPermille`, issue: "not_increasing" });
    if (!Array.isArray(level.perks) || level.perks.length > TIER_PERKS_MAX) issues.push({ path: `${at}.perks`, issue: "out_of_range" });
    else {
      level.perks.forEach((perk, index) => {
        const p = `${at}.perks.${index}`;
        if (!(TIER_PERK_ICONS as readonly string[]).includes(perk.icon)) issues.push({ path: `${p}.icon`, issue: "invalid" });
        const title = typeof perk.title === "string" ? perk.title.trim() : "";
        if (!title) issues.push({ path: `${p}.title`, issue: "required" });
        else if (title.length > TIER_PERK_TITLE_MAX) issues.push({ path: `${p}.title`, issue: "too_long" });
        if (typeof perk.body !== "string") issues.push({ path: `${p}.body`, issue: "invalid" });
        else if (perk.body.trim().length > TIER_PERK_BODY_MAX) issues.push({ path: `${p}.body`, issue: "too_long" });
        if (typeof perk.secret !== "boolean") issues.push({ path: `${p}.secret`, issue: "invalid" });
      });
    }
    previous = level;
  }
  return issues;
}

/**
 * Campaigns stored before schema 7 name an audience by the old levels. Read as cards:
 * Rumbo is Café, Travesía is Plata, Origen is Oro and Negra.
 */
export const LEVEL_TIERS: Readonly<Record<Level, readonly Tier[]>> = {
  rumbo: ["cafe"],
  travesia: ["plata"],
  origen: ["oro", "negra"],
};

/* ---------- the wallet (schema 9): timings of a top-up. The amounts are WALLET_LIMITS in the contract. ---------- */

/**
 * A top-up still `created` or `pending` this long after it started is given up on (`expired`) the
 * next time anyone reads it, after asking the provider once more. A late APPROVED from the provider
 * still credits it: the money moved.
 */
export const TOPUP_PENDING_EXPIRY_MINUTES = 60;
/** Reading a pending top-up asks the provider at most this often (the app polls it). */
export const TOPUP_POLL_MIN_SECONDS = 5;
/** How long the server keeps the provider's list of PSE banks. */
export const PSE_BANKS_CACHE_MINUTES = 5;

/* ---------- identity verification (schema 11): verification level 2 ---------- */

/**
 * The version of the biometric consent text (`copy.identity.consentText`). A change of that text is
 * a new version here: `identity.start` refuses an older one (`422 consent_required`) and the app
 * shows the new text again. Recorded in the `consents` row (`text_version`) and on the session.
 */
export const IDENTITY_CONSENT_VERSION = "biometria-2026-12-01";
/** Identity checks a member may start per Bogotá day: each one costs money at the provider. A start the provider refused (nothing created there) does not count. */
export const IDENTITY_ATTEMPTS_PER_DAY = 3;
/**
 * A session still open this long after it started is given up on (`expired`) the next time anyone
 * reads it, after asking the provider once more. A later decision from the provider still settles it.
 */
export const IDENTITY_SESSION_EXPIRY_MINUTES = 60;
/** Reading an open session asks the provider at most this often (the app polls it every 4 s). */
export const IDENTITY_POLL_MIN_SECONDS = 5;

/* ---------- «Reservas» (schema 17): a table held from the app ---------- */

/** A table for one to this many. */
export const BOOKING_MAX_PEOPLE = 12;
/** The house holds the table this long after the booking. */
export const BOOKING_HOLD_MINUTES = 90;
/** One table at a time per member. */
export const BOOKING_MAX_OPEN_PER_MEMBER = 1;
/** `GET /me/bookings` shows what closed in the last hours, besides the open one. */
export const BOOKING_RECENT_HOURS = 12;

/* ---------- «Califica nuestros productos» (schema 17) ---------- */

/** A member rates at most this many products a day. */
export const PRODUCT_RATING_MAX_PER_DAY = 30;

/* ---------- an order paid from the phone (schema 18) ---------- */

/** A card payment the provider has not decided after this long is `failed`; the till charges as always. */
export const ORDER_PAYMENT_PENDING_EXPIRY_MINUTES = 30;
