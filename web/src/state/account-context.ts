import { createContext, useContext } from "react";

import type { CampaignEventType, LoginCodeResponse, LoginWithCodeResponse, MemberExport, OptionalConsentPurpose, SetProfileDetailsRequest, TasteAnswerInput } from "@/src/contract/api";
import type { RewardId } from "@/src/data/rules";

import type { Account, Action } from "../core/account";
import type { ApiFailure } from "../core/api";
import type { CounterReceipt } from "../core/counter-news";
import type { UsageInput } from "../core/events";
import type { PhoneProof, SignupForm } from "../core/forms";

/** Where a door's code goes: a mobile with the country of its selector, or an email the account verified. */
export type CodeTarget = { kind: "phone"; phone: string; country: string } | { kind: "email"; email: string };

/**
 * What the screens can read and ask of the account. Types and the context only, so the menu-only
 * build can hold it without carrying the server-backed provider (`account-server.tsx`).
 */

export type Flash = { kind: "cup" | "level"; id: number } | null;

/**
 * - `loading`: the app has not heard yet whether this phone has a session.
 * - `guest`: nobody is signed in.
 * - `member`: signed in, and `account` is what the server says.
 * - `unreachable`: the server could not be asked. The app keeps trying.
 */
export type AccountStatus = "loading" | "guest" | "member" | "unreachable";

export type Outcome<T = void> = { ok: true; data: T } | { ok: false; error: ApiFailure };

export type AccountApi = {
  /** The first answer about the session arrived (or there is no server to ask, in the menu-only build). */
  ready: boolean;
  status: AccountStatus;
  account: Account | null;
  /** This phone has held a session before: a session that ended leads to "sign in", not to the landing. */
  hadSession: boolean;
  note: string | null;
  flash: Flash;
  celebration: number;
  dismissNote: () => void;
  /** A note from a screen: something the server refused, something that was saved. */
  say: (note: string, tone?: "plain" | "warn" | "celebrate") => void;
  /** What needs no answer: the order kept on this phone, the member's own house. */
  dispatch: (action: Action) => void;

  /** 29-Dec: the form and the proof that the mobile just received a code (`signInWithCode` answered `new_phone`). */
  signUp: (form: SignupForm, proof: PhoneProof) => Promise<Outcome>;
  /**
   * 21-Dec / 29-Dec: a six-digit code to a mobile, through Twilio Verify, or (29-Dec, second door)
   * to an email the account already verified. The same answer whether or not the address has an
   * account. `country` is the selector's (ISO 3166-1 alpha-2), for a number typed without `+`;
   * `turnstileToken` goes along while the house asks for the human check.
   */
  requestCode: (target: CodeTarget, options?: { turnstileToken?: string }) => Promise<Outcome<LoginCodeResponse>>;
  /**
   * The address and the code it received. `signed_in` opens the account on this phone; `new_phone`
   * means the number has no account yet and carries the proof the sign-up needs; `unknown_email`
   * means no account verified that email (an account is only ever created with a mobile). No session otherwise.
   */
  signInWithCode: (target: CodeTarget, code: string) => Promise<Outcome<LoginWithCodeResponse>>;
  /** True when the session was closed. False when the server could not be told (no network). */
  signOut: () => Promise<boolean>;
  /** Asks the server again for everything Home draws. */
  refresh: () => Promise<void>;

  /** Holds a reward at the counter. The outcome is said as a note; true when it is held. */
  redeem: (rewardId: RewardId) => Promise<boolean>;
  /** Gives the held reward up and the cerezas back. */
  cancelRedemption: () => Promise<boolean>;

  setConsent: (purpose: OptionalConsentPurpose, granted: boolean) => Promise<boolean>;
  /** 29-Dec: a code to a NEW mobile for this account (the signed-in member changing phones). */
  requestPhoneCode: (phone: string, options: { country: string }) => Promise<Outcome<LoginCodeResponse>>;
  /** 29-Dec: a code to a NEW email for this account; once typed back the email is verified and opens the door too. */
  requestEmailCode: (email: string) => Promise<Outcome<LoginCodeResponse>>;
  /** 29-Dec: a code to the mobile already on file, and the code typed: an old session proves itself before changing a contact. */
  requestReauthCode: () => Promise<Outcome<LoginCodeResponse>>;
  reauth: (code: string) => Promise<Outcome>;
  /** An email (as `requestEmailCode` gave it back) or a phone (E.164, as `requestPhoneCode` gave it back), each with the code it received. */
  addContact: (contact: { kind: "email"; value: string; code: string } | { kind: "phone"; value: string; code: string }) => Promise<Outcome>;
  removeContact: (id: string) => Promise<boolean>;
  exportData: () => Promise<Outcome<MemberExport>>;
  /**
   * Saves, declines or erases the optional gender and birth year. The outcome is said as a note;
   * true when the server took it. The values are never tracked, stored on the phone or logged.
   */
  setProfileDetails: (request: SetProfileDetailsRequest) => Promise<boolean>;
  /**
   * «Déjanos conocerte»: replaces the taste answers (`[]` erases them) and asks Home again, so its
   * picks follow at once. True when the server took them. `quiet` leaves the note to the screen.
   * The answers are never tracked, stored on the phone or logged.
   */
  setTasteAnswers: (answers: TasteAnswerInput[], options?: { quiet?: boolean }) => Promise<boolean>;
  /** Fetches the next page of older movements. */
  loadOlderMovements: () => Promise<void>;

  /**
   * The code is on screen: ask the server often for news until the returned function is called.
   * Stops by itself while the page is hidden.
   */
  watchCounter: () => () => void;
  /**
   * Grows each time a cashier spends cerezas at the till from the code: that code is used, so the
   * code on screen is dropped and a new one asked for at once.
   */
  codeSpent: number;
  /** The receipt to open now: a reward spent at the till, or one a lead undid. Once per redemption. */
  receipt: CounterReceipt | null;
  /** "Listo": the next receipt, if any, opens after it. */
  closeReceipt: () => void;

  /** A usage event. Dropped unless the member gave the personalisation consent and capture is on. */
  track: (event: UsageInput) => void;
  /** A message of the house was shown, tapped or closed. */
  trackCampaign: (type: CampaignEventType, campaignId: string) => void;

  /** The account was created a moment ago: Home offers, once, to leave a phone or an email. */
  justJoined: boolean;
  clearJoined: () => void;
  /** This phone carried an account of the trial version: it was removed and the person is told once. */
  retiredDemo: boolean;
  acknowledgeRetiredDemo: () => void;
};

export const AccountContext = /* @__PURE__ */ createContext<AccountApi | null>(null);

function clientFailure(): Outcome<never> {
  return { ok: false, error: { code: "unknown", status: 0, fields: {}, retryAfter: null, details: {}, requestId: null } };
}

const nothing = () => {};

/** The menu-only build: no server, no account, and nothing to ask. */
export const NO_ACCOUNT: AccountApi = {
  ready: true,
  status: "guest",
  account: null,
  hadSession: false,
  note: null,
  flash: null,
  celebration: 0,
  dismissNote: nothing,
  say: nothing,
  dispatch: nothing,
  signUp: async () => clientFailure(),
  requestCode: async () => clientFailure(),
  signInWithCode: async () => clientFailure(),
  signOut: async () => false,
  refresh: async () => {},
  redeem: async () => false,
  cancelRedemption: async () => false,
  setConsent: async () => false,
  requestPhoneCode: async () => clientFailure(),
  requestReauthCode: async () => clientFailure(),
  requestEmailCode: async () => clientFailure(),
  reauth: async () => clientFailure(),
  addContact: async () => clientFailure(),
  removeContact: async () => false,
  exportData: async () => clientFailure(),
  setProfileDetails: async () => false,
  setTasteAnswers: async () => false,
  loadOlderMovements: async () => {},
  watchCounter: () => nothing,
  codeSpent: 0,
  receipt: null,
  closeReceipt: nothing,
  track: nothing,
  trackCampaign: nothing,
  justJoined: false,
  clearJoined: nothing,
  retiredDemo: false,
  acknowledgeRetiredDemo: nothing,
};

export function useAccount(): AccountApi {
  const value = useContext(AccountContext);
  if (!value) throw new Error("Account provider is missing.");
  return value;
}
