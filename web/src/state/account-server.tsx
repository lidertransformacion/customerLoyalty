import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import {
  ROUTES,
  type CampaignEventType,
  type HomeDocument,
  type LedgerEntryView,
  type MemberExport,
  type MemberView,
  type OptionalConsentPurpose,
  type SetProfileDetailsRequest,
} from "@/src/contract/api";
import type { RewardId, StoreId } from "@/src/data/rules";

import {
  accountFrom,
  clockTime,
  DRAFT_KEY,
  effectFromChange,
  EMPTY_DEMO,
  EMPTY_DRAFT,
  firstNameOf,
  isDraft,
  memberChanged,
  reduceDraft,
  systemClock,
  type Action,
  type Demo,
  type Draft,
  type Effect,
} from "../core/account";
import { errorText, type ApiFailure } from "../core/api";
import { counterReceipts, receiptKey, type CounterReceipt } from "../core/counter-news";
import { isDemoAction, reduceDemo } from "../core/demo";
import {
  batchFate,
  campaignEvent,
  dropUsage,
  EMPTY_QUEUE,
  enqueueCampaign,
  enqueueUsage,
  FLUSH_AFTER_MS,
  mayCapture,
  putBack,
  queueSize,
  SEND_AT,
  takeBatch,
  usageEvent,
  type EventQueue,
  type UsageInput,
} from "../core/events";
import { signupRequest, type PhoneProof, type SignupForm } from "../core/forms";
import { haptics } from "../core/haptics";
import { acknowledgeRetirement, retireDemo, type SyncStore } from "../core/legacy";
import { afterPoll, FIRST_POLL_MS, POLL_START, pollDelay, shouldPoll, type PollMode, type PollOutcome } from "../core/polling";
import { readJson, writeJson } from "../core/storage";
import { useLocale } from "../i18n";
import { AccountContext, type AccountApi, type AccountStatus, type CodeTarget, type Flash, type Outcome } from "./account-context";
import { api, useConfig } from "./config";

/**
 * The account, as a view of the server.
 *
 * The session is an HttpOnly cookie the page never sees, so the only way to know who is signed in
 * is to ask (`GET /me/home`). Everything the screens draw comes from that answer; nothing that
 * counts (cerezas, stamps, level, rewards) is computed or kept on the phone. What the phone keeps
 * for itself is the order being put together and one word saying "this phone has signed in
 * before", so that a session that ended leads to "sign in" and not to the landing.
 *
 * A cedula or a password passes through here on its way to the server and is never stored,
 * logged or put in a URL.
 */

/** "1" while this phone has held a session. No personal data. */
const SESSION_HINT_KEY = "libertario-session-v1";

/**
 * The id of the newest ledger row this phone has shown, while a session is open. A decimal row
 * number, nothing personal; it lets the app ask for what happened while it was closed (a reward
 * spent at the till opens its receipt the next time the app opens). Removed when the session ends.
 */
const LEDGER_SEEN_KEY = "libertario-ledger-seen-v1";

function isLedgerId(value: string | null): value is string {
  return value !== null && /^\d{1,20}$/.test(value);
}

/** How often the app asks again while the server cannot be reached. */
const RETRY_UNREACHABLE_MS = 20_000;

const DEV = import.meta.env.DEV;

const browserStore: SyncStore = {
  getItem(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* private mode or quota: the session still works */
    }
  },
  removeItem(key) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* nothing to do */
    }
  },
};

type Older = { entries: LedgerEntryView[]; cursor: string | null };

/** A refusal that leaves no doubt: the same request sent again would get the same answer. */
function isDefinite(error: ApiFailure): boolean {
  return error.code !== "network" && error.code !== "timeout" && error.code !== "unavailable" && error.code !== "bad_response";
}


/** The body fields that name where a code goes: the mobile with its country, or the email. */
function codeAddress(target: CodeTarget): { phone: string; country: string } | { email: string } {
  return target.kind === "phone" ? { phone: target.phone.trim(), country: target.country } : { email: target.email.trim() };
}

export function ServerAccountProvider({ children }: { children: ReactNode }) {
  const { copy, lang, market, date } = useLocale();
  const config = useConfig();
  const navigate = useNavigate();
  const location = useLocation();

  const copyRef = useRef(copy);
  copyRef.current = copy;
  const configRef = useRef(config);
  configRef.current = config;
  const locationRef = useRef(location);
  locationRef.current = location;
  const formatRef = useRef({ locale: market.locale, date });
  formatRef.current = { locale: market.locale, date };

  const [status, setStatusState] = useState<AccountStatus>("loading");
  const statusRef = useRef<AccountStatus>("loading");
  const [home, setHomeState] = useState<HomeDocument | null>(null);
  const homeRef = useRef<HomeDocument | null>(null);
  /** The last answer of `GET /me`: what the next one is compared with. */
  const baselineRef = useRef<MemberView | null>(null);
  const [older, setOlder] = useState<Older | null>(null);
  const olderRef = useRef<Older | null>(null);
  olderRef.current = older;
  const [draft, setDraftState] = useState<Draft>(() => readJson(DRAFT_KEY, isDraft) ?? EMPTY_DRAFT);
  const draftRef = useRef(draft);
  const [demo, setDemoState] = useState<Demo>(EMPTY_DEMO);
  const demoRef = useRef(demo);
  const [note, setNote] = useState<string | null>(null);
  const [flash, setFlash] = useState<Flash>(null);
  const [celebration, setCelebration] = useState(0);
  const [hadSession, setHadSession] = useState(() => browserStore.getItem(SESSION_HINT_KEY) !== null);
  const [justJoined, setJustJoined] = useState(false);
  const [retiredDemo, setRetiredDemo] = useState(false);
  const [watchers, setWatchers] = useState(0);
  const [receipts, setReceipts] = useState<CounterReceipt[]>([]);
  const [codeSpent, setCodeSpent] = useState(0);
  /** Receipts already opened while this page lives: each redemption is told once. */
  const seenReceipts = useRef<Set<string>>(new Set());

  const flashTimer = useRef<number | null>(null);
  const leavingRef = useRef(false);
  const redeemKeys = useRef<Partial<Record<RewardId, string>>>({});
  const queueRef = useRef<EventQueue>(EMPTY_QUEUE);
  const flushTimer = useRef<number | null>(null);
  const sendingRef = useRef(false);
  const captureRef = useRef(false);
  const openedRef = useRef(false);
  const localeSentRef = useRef<string | null>(null);

  /* ---------- small setters that keep the refs in step ---------- */

  const setStatus = useCallback((next: AccountStatus) => {
    statusRef.current = next;
    setStatusState(next);
  }, []);

  const putHome = useCallback((next: HomeDocument) => {
    homeRef.current = next;
    setHomeState(next);
    if (isLedgerId(next.member.lastLedgerId)) browserStore.setItem(LEDGER_SEEN_KEY, next.member.lastLedgerId);
  }, []);

  /** A fresh member view from a call that returns one: contacts, consents, the house chosen. */
  const putMember = useCallback((member: MemberView) => {
    const held = homeRef.current;
    if (!held) return;
    const next = { ...held, member };
    homeRef.current = next;
    setHomeState(next);
  }, []);

  const setDraft = useCallback((next: Draft) => {
    draftRef.current = next;
    setDraftState(next);
    writeJson(DRAFT_KEY, next);
  }, []);

  const setDemo = useCallback((next: Demo) => {
    demoRef.current = next;
    setDemoState(next);
  }, []);

  /* ---------- what the interface does after a change ---------- */

  const run = useCallback((effect: Effect) => {
    if (effect.note !== undefined) setNote(effect.note);
    if (effect.roast) {
      const id = Date.now();
      setFlash({ kind: effect.roast, id });
      if (flashTimer.current) window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(
        () => setFlash((current) => (current?.id === id ? null : current)),
        effect.roast === "level" ? 2600 : 1700,
      );
    }
    if (effect.celebrate) {
      setCelebration((n) => n + 1);
      haptics.success();
    } else if (effect.warn) {
      haptics.warn();
    }
  }, []);

  const say = useCallback<AccountApi["say"]>(
    (text, tone = "plain") => run({ note: text, ...(tone === "warn" ? { warn: true } : tone === "celebrate" ? { celebrate: true } : {}) }),
    [run],
  );

  const dismissNote = useCallback(() => setNote(null), []);

  /**
   * Rewards the phone did not ask for, from a fresh Home: each opens its receipt, once. A reward
   * spent at the till used the code on screen, so a new one is asked for at once (`codeSpent`).
   */
  const takeReceipts = useCallback((news: HomeDocument["news"], waitingId: string | null) => {
    const fresh = counterReceipts(news, waitingId, seenReceipts.current);
    if (fresh.length === 0) return;
    for (const receipt of fresh) seenReceipts.current.add(receiptKey(receipt));
    setReceipts((queue) => [...queue, ...fresh]);
    if (fresh.some((receipt) => receipt.kind === "redeemed")) {
      setCodeSpent((n) => n + 1);
      haptics.success();
    }
  }, []);

  const closeReceipt = useCallback(() => setReceipts((queue) => queue.slice(1)), []);

  /* ---------- the session ---------- */

  const forget = useCallback(() => {
    homeRef.current = null;
    baselineRef.current = null;
    setHomeState(null);
    setOlder(null);
    setJustJoined(false);
    queueRef.current = EMPTY_QUEUE;
    redeemKeys.current = {};
    openedRef.current = false;
    localeSentRef.current = null;
    seenReceipts.current = new Set();
    setReceipts([]);
    browserStore.removeItem(LEDGER_SEEN_KEY);
  }, []);

  const rememberSession = useCallback(() => {
    browserStore.setItem(SESSION_HINT_KEY, "1");
    setHadSession(true);
  }, []);

  /** Asks who is signed in and what Home draws. Used when the app opens and whenever it has to start over. */
  const load = useCallback(async (): Promise<AccountStatus> => {
    const seen = browserStore.getItem(LEDGER_SEEN_KEY);
    const result = await api.call("me.home");
    if (result.ok) {
      baselineRef.current = result.data.member;
      putHome(result.data);
      rememberSession();
      setStatus("member");
      // the ledger moved while the app was closed: ask what happened, for the receipts of the till
      if (isLedgerId(seen) && isLedgerId(result.data.member.lastLedgerId) && seen !== result.data.member.lastLedgerId) {
        const since = await api.call("me.home", { query: { since: seen } });
        if (since.ok && statusRef.current === "member" && homeRef.current?.member.id === since.data.member.id) {
          baselineRef.current = since.data.member;
          putHome(since.data);
          takeReceipts(since.data.news, null);
        }
      }
      return "member";
    }
    if (result.error.code === "unauthenticated") {
      forget();
      setStatus("guest");
      return "guest";
    }
    // no answer: what is on screen stays; an app that never heard from the server says so and keeps asking
    if (statusRef.current !== "member") setStatus("unreachable");
    return statusRef.current;
  }, [forget, putHome, rememberSession, setStatus, takeReceipts]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // the trial version's account leaves this phone before anything else happens
    setRetiredDemo(retireDemo(browserStore));
    void load();
  }, [load]);

  useEffect(() => {
    if (status !== "unreachable") return;
    const ask = () => {
      if (document.visibilityState === "visible") void load();
    };
    const timer = window.setInterval(ask, RETRY_UNREACHABLE_MS);
    window.addEventListener("online", ask);
    document.addEventListener("visibilitychange", ask);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", ask);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [status, load]);

  // Any call, from any screen, can be the one that learns the session ended: back to "sign in", keeping where the person was going.
  useEffect(
    () =>
      api.onFailure(({ route, error }) => {
        if (error.code !== "unauthenticated" || ROUTES[route].access !== "member") return;
        if (statusRef.current !== "member" || leavingRef.current) return;
        forget();
        setStatus("guest");
        setNote(copyRef.current.errors.sessionEnded);
        const at = locationRef.current;
        if (at.pathname !== "/login") navigate("/login", { replace: true, state: { from: `${at.pathname}${at.search}` } });
      }),
    [forget, navigate, setStatus],
  );

  /** After signing up, signing in or a reset: the session exists, now fetch what Home draws. */
  const enter = useCallback(
    async (effect: Effect, joined: boolean): Promise<void> => {
      leavingRef.current = false;
      rememberSession();
      const reached = await load();
      if (reached !== "member") return;
      setJustJoined(joined);
      run(effect);
    },
    [load, rememberSession, run],
  );

  const signUp = useCallback<AccountApi["signUp"]>(
    async (form: SignupForm, proof: PhoneProof) => {
      const current = configRef.current;
      if (!current.policy) {
        // the policy the member accepts has to be the one the server holds: without it nothing is sent
        void current.refresh();
        return { ok: false, error: { code: "unavailable", status: 0, fields: {}, retryAfter: null, details: {}, requestId: null } };
      }
      const result = await api.call("auth.signup", {
        body: signupRequest(form, proof, { policyVersion: current.policy.version, inviteRequired: current.signup.inviteRequired, locale: lang }),
      });
      if (!result.ok) {
        if (result.error.code === "policy_outdated") void current.refresh();
        return result;
      }
      acknowledgeRetirement(browserStore);
      setRetiredDemo(false);
      await enter({ note: copyRef.current.signup.welcomeNote, celebrate: true }, true);
      return { ok: true, data: undefined };
    },
    [enter, lang],
  );

  const requestCode = useCallback<AccountApi["requestCode"]>(
    async (target, options) =>
      api.call("auth.codeRequest", { body: { ...codeAddress(target), locale: lang, ...(options?.turnstileToken ? { turnstileToken: options.turnstileToken } : {}) } }),
    [lang],
  );

  const signInWithCode = useCallback<AccountApi["signInWithCode"]>(
    async (target, code) => {
      const result = await api.call("auth.codeLogin", { body: { ...codeAddress(target), code: code.replace(/\s+/g, "") } });
      if (!result.ok) return result;
      // only an approved code with an account behind it opens anything; `new_phone` is the sign-up's to take further
      if (result.data.outcome === "signed_in") await enter({ note: copyRef.current.auth.welcomeBack(firstNameOf(result.data.member.name)) }, false);
      return result;
    },
    [enter],
  );

  /* ---------- usage events ---------- */

  const flush = useCallback(async (): Promise<void> => {
    if (sendingRef.current) return;
    if (statusRef.current !== "member") {
      queueRef.current = EMPTY_QUEUE;
      return;
    }
    const { batch, rest } = takeBatch(queueRef.current);
    if (batch.length === 0) return;
    queueRef.current = rest;
    sendingRef.current = true;
    const result = await api.call("events.ingest", { body: { events: batch } });
    sendingRef.current = false;
    const fate = batchFate(result.ok ? { ok: true } : { ok: false, code: result.error.code });
    if (fate === "retry") queueRef.current = putBack(queueRef.current, batch, captureRef.current);
  }, []);

  const scheduleFlush = useCallback(() => {
    if (queueSize(queueRef.current) === 0) return;
    const soon = queueSize(queueRef.current) >= SEND_AT;
    if (flushTimer.current !== null) {
      if (!soon) return;
      window.clearTimeout(flushTimer.current);
    }
    flushTimer.current = window.setTimeout(
      () => {
        flushTimer.current = null;
        void flush().then(scheduleFlush);
      },
      soon ? 0 : FLUSH_AFTER_MS,
    );
  }, [flush]);

  const track = useCallback<AccountApi["track"]>(
    (input: UsageInput) => {
      if (statusRef.current !== "member" || !captureRef.current) return;
      queueRef.current = enqueueUsage(queueRef.current, usageEvent(input, api.newKey(), new Date().toISOString()), true);
      scheduleFlush();
    },
    [scheduleFlush],
  );

  const trackCampaign = useCallback<AccountApi["trackCampaign"]>(
    (type: CampaignEventType, campaignId: string) => {
      if (statusRef.current !== "member") return;
      queueRef.current = enqueueCampaign(queueRef.current, campaignEvent(type, campaignId, api.newKey(), new Date().toISOString()));
      scheduleFlush();
    },
    [scheduleFlush],
  );

  // What is waiting leaves when the app goes to the background: the page may not come back.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      if (flushTimer.current !== null) window.clearTimeout(flushTimer.current);
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    };
  }, [flush]);

  const captureAllowed = mayCapture(config.flags.events_capture, home?.member.consents.personalisation.granted ?? false);
  useEffect(() => {
    captureRef.current = captureAllowed;
    if (!captureAllowed) queueRef.current = dropUsage(queueRef.current);
    else if (status === "member" && !openedRef.current) {
      openedRef.current = true;
      track({ type: "app_open", surface: locationRef.current.pathname });
    }
  }, [captureAllowed, status, track]);

  /* ---------- leaving ---------- */

  const signOut = useCallback<AccountApi["signOut"]>(async () => {
    leavingRef.current = true;
    await flush();
    const result = await api.call("auth.logout");
    if (!result.ok && !isDefinite(result.error)) {
      // the server never heard: the session is still open, and saying otherwise would be a lie
      leavingRef.current = false;
      run({ note: errorText(copyRef.current.errors, result.error), warn: true });
      return false;
    }
    forget();
    browserStore.removeItem(SESSION_HINT_KEY);
    setHadSession(false);
    // the order being put together belongs to whoever was signed in
    setDraft(EMPTY_DRAFT);
    setDemo(EMPTY_DEMO);
    setStatus("guest");
    run({ note: copyRef.current.auth.signedOut });
    return true;
  }, [flush, forget, run, setDemo, setDraft, setStatus]);

  /* ---------- reading again ---------- */

  /** Home again, without news: after something this phone did itself. */
  const reload = useCallback(async (): Promise<boolean> => {
    const result = await api.call("me.home");
    if (!result.ok) return false;
    if (statusRef.current !== "member") return false;
    putHome(result.data);
    return true;
  }, [putHome]);

  const refresh = useCallback<AccountApi["refresh"]>(async () => {
    if (statusRef.current === "member") await reload();
    else await load();
  }, [load, reload]);

  /**
   * "Anything new?" One cheap `GET /me`; when it differs from the last one, Home is asked again
   * with the ledger row the phone last saw, and what the server calls news is poured and celebrated.
   */
  const check = useCallback(async (): Promise<PollOutcome | "stopped"> => {
    const result = await api.call("me.get");
    if (!result.ok) return result.error.code === "unauthenticated" ? "stopped" : "failed";
    const held = homeRef.current;
    if (!held || statusRef.current !== "member") return "stopped";
    const fresh = result.data.member;
    if (!memberChanged(baselineRef.current ?? held.member, fresh)) return "same";

    const since = held.member.lastLedgerId;
    const moved = since !== null && fresh.lastLedgerId !== since;
    const next = await api.call("me.home", { query: moved ? { since } : {} });
    if (!next.ok) return next.error.code === "unauthenticated" ? "stopped" : "failed";
    const before = homeRef.current;
    if (!before || statusRef.current !== "member") return "stopped";
    baselineRef.current = fresh;
    putHome(next.data);
    run(effectFromChange(before, next.data, copyRef.current));
    takeReceipts(next.data.news, before.activeRedemption?.id ?? null);
    return "changed";
  }, [putHome, run, takeReceipts]);

  const mode: PollMode | null = status === "member" ? (watchers > 0 || home?.activeRedemption ? "counter" : "idle") : null;
  useEffect(() => {
    if (!mode) return;
    let stopped = false;
    let running = false;
    let timer: number | null = null;
    let state = POLL_START;

    const plan = (ms: number) => {
      if (stopped) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => void tick(), ms);
    };
    const tick = async () => {
      timer = null;
      if (stopped || running) return;
      // hidden: nothing is asked until the page is back in front (`wake`)
      if (!shouldPoll(document.visibilityState, statusRef.current === "member")) return;
      running = true;
      const outcome = await check();
      running = false;
      if (stopped || outcome === "stopped") return;
      state = afterPoll(state, outcome);
      plan(pollDelay(mode, state));
    };
    const wake = () => {
      if (document.visibilityState !== "visible") {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        return;
      }
      state = POLL_START;
      plan(FIRST_POLL_MS);
    };

    plan(mode === "counter" ? FIRST_POLL_MS : pollDelay("idle", POLL_START));
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    };
  }, [mode, check]);

  const watchCounter = useCallback<AccountApi["watchCounter"]>(() => {
    setWatchers((n) => n + 1);
    track({ type: "counter_open", surface: "counter" });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      setWatchers((n) => Math.max(0, n - 1));
    };
  }, [track]);

  /* ---------- rewards ---------- */

  const redeem = useCallback<AccountApi["redeem"]>(
    async (rewardId: RewardId) => {
      const text = copyRef.current;
      const name = text.rewards[rewardId].name;
      // one key per try of this reward: a retry after a lost answer cannot hold it twice
      const key = redeemKeys.current[rewardId] ?? api.newKey();
      redeemKeys.current[rewardId] = key;
      const result = await api.call("me.createRedemption", { body: { rewardId }, idempotencyKey: key });
      if (result.ok || isDefinite(result.error)) delete redeemKeys.current[rewardId];

      if (result.ok) {
        await reload();
        run({ note: text.redeem.held(name, clockTime(result.data.redemption.expiresAt, formatRef.current.locale)), celebrate: true });
        return true;
      }

      const error = result.error;
      let said = errorText(text.errors, error);
      if (error.code === "insufficient_cerezas" && typeof error.details.missing === "number") {
        said = text.notes.cannotRedeem(error.details.missing, name);
      } else if (error.code === "verification_required") {
        said = error.details.requiredLevel === 2 ? text.redeem.later : text.redeem.needsId;
      } else if (error.code === "redemptions_frozen") {
        const until = error.details.until;
        said = until ? text.redeem.frozenUntil(`${formatRef.current.date(until)}, ${clockTime(until, formatRef.current.locale)}`) : text.redeem.frozen;
      } else if (error.code === "feature_off") {
        said = text.redeem.off;
      }
      run({ note: said, warn: true });
      // what the phone showed was out of date, or the server would not have refused
      if (isDefinite(error) && error.code !== "unauthenticated") await reload();
      return false;
    },
    [reload, run],
  );

  const cancelRedemption = useCallback<AccountApi["cancelRedemption"]>(async () => {
    const held = homeRef.current?.activeRedemption;
    if (!held) return false;
    const text = copyRef.current;
    const result = await api.call("me.cancelRedemption", { params: { id: held.id } });
    if (result.ok) {
      await reload();
      run({ note: text.redeem.cancelled(held.cost) });
      return true;
    }
    run({ note: errorText(text.errors, result.error), warn: true });
    if (isDefinite(result.error) && result.error.code !== "unauthenticated") await reload();
    return false;
  }, [reload, run]);

  /* ---------- the member's own settings ---------- */

  const setConsent = useCallback<AccountApi["setConsent"]>(
    async (purpose: OptionalConsentPurpose, granted: boolean) => {
      const result = await api.call("me.setConsent", { params: { purpose }, body: { granted } });
      if (!result.ok) {
        run({ note: errorText(copyRef.current.errors, result.error), warn: true });
        return false;
      }
      putMember(result.data.member);
      // withdrawing it erased the taste answers on the server: Home's picks go with them
      if (purpose === "personalisation") await reload();
      run({ note: copyRef.current.notes.permissionSaved });
      return true;
    },
    [putMember, reload, run],
  );

  const requestPhoneCode = useCallback<AccountApi["requestPhoneCode"]>(
    async (phone, { country }) => api.call("me.phoneCodeRequest", { body: { phone: phone.trim(), country, locale: lang } }),
    [lang],
  );

  const requestEmailCode = useCallback<AccountApi["requestEmailCode"]>(async (email) => api.call("me.emailCodeRequest", { body: { email: email.trim(), locale: lang } }), [lang]);

  const requestReauthCode = useCallback<AccountApi["requestReauthCode"]>(async () => api.call("me.reauthCodeRequest", { body: { locale: lang } }), [lang]);

  const reauth = useCallback<AccountApi["reauth"]>(async (code) => {
    const result = await api.call("me.reauth", { body: { code: code.replace(/\s+/g, "") } });
    return result.ok ? { ok: true, data: undefined } : result;
  }, []);

  const addContact = useCallback<AccountApi["addContact"]>(
    async (contact) => {
      const result = await api.call("me.addContact", { body: { kind: contact.kind, value: contact.value.trim(), code: contact.code.replace(/\s+/g, "") } });
      if (!result.ok) return result;
      putMember(result.data.member);
      return { ok: true, data: undefined };
    },
    [putMember],
  );

  const removeContact = useCallback<AccountApi["removeContact"]>(
    async (id: string) => {
      const result = await api.call("me.removeContact", { params: { id } });
      if (!result.ok) {
        run({ note: errorText(copyRef.current.errors, result.error), warn: true });
        return false;
      }
      const fresh = await api.call("me.get");
      if (fresh.ok) putMember(fresh.data.member);
      run({ note: copyRef.current.recovery.removed });
      return true;
    },
    [putMember, run],
  );

  const exportData = useCallback(async (): Promise<Outcome<MemberExport>> => api.call("me.export"), []);

  const setProfileDetails = useCallback<AccountApi["setProfileDetails"]>(
    async (request: SetProfileDetailsRequest) => {
      const text = copyRef.current;
      const result = await api.call("me.setProfileDetails", { body: request });
      if (!result.ok) {
        // the published policy changed: the next sheet asks for the box again under the new one
        if (result.error.code === "policy_outdated") void configRef.current.refresh();
        run({ note: errorText(text.errors, result.error), warn: true });
        return false;
      }
      baselineRef.current = result.data.member;
      putMember(result.data.member);
      run({ note: request.action === "save" ? text.profileDetails.saved : request.action === "erase" ? text.profileDetails.erased : text.profileDetails.declined });
      return true;
    },
    [putMember, run],
  );

  const setTasteAnswers = useCallback<AccountApi["setTasteAnswers"]>(
    async (answers, options) => {
      const text = copyRef.current;
      const result = await api.call("me.setTasteAnswers", { body: { answers } });
      if (!result.ok) {
        if (!options?.quiet) run({ note: errorText(text.errors, result.error), warn: true });
        return false;
      }
      // Home again: the picks are ranked from what was just saved
      await reload();
      if (!options?.quiet) run({ note: answers.length > 0 ? text.taste.saved : text.taste.erased });
      return true;
    },
    [reload, run],
  );

  const loadOlderMovements = useCallback<AccountApi["loadOlderMovements"]>(async () => {
    const held = homeRef.current;
    if (!held) return;
    const cursor = olderRef.current ? olderRef.current.cursor : held.ledgerCursor;
    if (!cursor) return;
    const result = await api.call("me.ledger", { query: { cursor } });
    if (!result.ok) {
      run({ note: errorText(copyRef.current.errors, result.error), warn: true });
      return;
    }
    setOlder((previous) => ({ entries: [...(previous?.entries ?? []), ...result.data.items], cursor: result.data.nextCursor }));
  }, [run]);

  /** The member's own house. Shown at once; taken back if the server says no. */
  const chooseStore = useCallback(
    async (storeId: StoreId) => {
      const held = homeRef.current;
      if (!held || held.member.homeStoreId === storeId) return;
      const before = held.member;
      putMember({ ...before, homeStoreId: storeId });
      const result = await api.call("me.update", { body: { homeStoreId: storeId } });
      if (result.ok) {
        baselineRef.current = result.data.member;
        putMember(result.data.member);
        run({ note: copyRef.current.notes.homeStoreSaved(copyRef.current.stores.names[storeId]) });
        return;
      }
      if (homeRef.current) putMember({ ...homeRef.current.member, homeStoreId: before.homeStoreId });
      run({ note: errorText(copyRef.current.errors, result.error), warn: true });
    },
    [putMember, run],
  );

  // The language the app is read in is the one the house writes to this member in.
  const memberLocale = home?.member.locale ?? null;
  useEffect(() => {
    if (status !== "member" || memberLocale === null || memberLocale === lang || localeSentRef.current === lang) return;
    localeSentRef.current = lang;
    void api.call("me.update", { body: { locale: lang } }).then((result) => {
      if (result.ok) putMember(result.data.member);
    });
  }, [status, memberLocale, lang, putMember]);

  /* ---------- what needs no answer ---------- */

  const dispatch = useCallback<AccountApi["dispatch"]>(
    (action: Action) => {
      const held = homeRef.current;
      if (!held) return;
      if (action.type === "chooseStore") {
        haptics.tap();
        void chooseStore(action.storeId);
        return;
      }
      if (isDemoAction(action)) {
        // the simulated flows of the trial version: a development build only, and never a cereza
        if (!DEV) return;
        const result = reduceDemo(demoRef.current, draftRef.current, held.member.homeStoreId ?? "calle-93", action, systemClock, copyRef.current);
        setDemo(result.demo);
        if (result.draft !== draftRef.current) setDraft(result.draft);
        run(result.effect);
        return;
      }
      setDraft(reduceDraft(draftRef.current, action));
      haptics.tap();
      if (action.type === "addToTable") track({ type: "add_to_order", itemId: action.itemId, surface: locationRef.current.pathname });
    },
    [chooseStore, run, setDemo, setDraft, track],
  );

  const clearJoined = useCallback(() => setJustJoined(false), []);
  const acknowledgeRetiredDemo = useCallback(() => {
    acknowledgeRetirement(browserStore);
    setRetiredDemo(false);
  }, []);

  const account = useMemo(
    () => (home ? accountFrom(home, { draft, ...(DEV ? { demo } : {}), ...(older ? { older } : {}) }, copy) : null),
    [home, draft, demo, older, copy],
  );

  const value = useMemo<AccountApi>(
    () => ({
      ready: status !== "loading",
      status,
      account,
      hadSession,
      note,
      flash,
      celebration,
      dismissNote,
      say,
      dispatch,
      signUp,
      requestCode,
      signInWithCode,
      signOut,
      refresh,
      redeem,
      cancelRedemption,
      setConsent,
      requestPhoneCode,
      requestEmailCode,
      requestReauthCode,
      reauth,
      addContact,
      removeContact,
      exportData,
      setProfileDetails,
      setTasteAnswers,
      loadOlderMovements,
      watchCounter,
      codeSpent,
      receipt: receipts[0] ?? null,
      closeReceipt,
      track,
      trackCampaign,
      justJoined,
      clearJoined,
      retiredDemo,
      acknowledgeRetiredDemo,
    }),
    [
      status,
      account,
      hadSession,
      note,
      flash,
      celebration,
      dismissNote,
      say,
      dispatch,
      signUp,
      requestCode,
      signInWithCode,
      signOut,
      refresh,
      redeem,
      cancelRedemption,
      setConsent,
      requestPhoneCode,
      requestEmailCode,
      requestReauthCode,
      reauth,
      addContact,
      removeContact,
      exportData,
      setProfileDetails,
      setTasteAnswers,
      loadOlderMovements,
      watchCounter,
      codeSpent,
      receipts,
      closeReceipt,
      track,
      trackCampaign,
      justJoined,
      clearJoined,
      retiredDemo,
      acknowledgeRetiredDemo,
    ],
  );

  return <AccountContext.Provider value={value}>{children}</AccountContext.Provider>;
}
