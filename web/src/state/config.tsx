import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { ConfigResponse, OtpConfig, PolicyView, StoreView } from "@/src/contract/api";
import { FLAG_DEFAULTS, FLAG_KEYS, type FlagKey, type Flags } from "@/src/contract/flags";
import { LOGIN_CODE_MINUTES, OTP_DEFAULT_COUNTRY, OTP_RESEND_SECONDS } from "@/src/data/rules";

import { createApi, uuidFromBytes, type Api, type ApiClock } from "../core/api";
import { CLIENT_VERSION, isOutdated } from "../core/client-version";

/* ------------------------------------------------------------------ */
/* The client the app uses                                             */
/* ------------------------------------------------------------------ */

const browserClock: ApiClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

/** `crypto.randomUUID` only exists on https and on localhost; a phone on the local network gets the long way. */
function newKey(): string {
  const source = globalThis.crypto;
  if (typeof source.randomUUID === "function") return source.randomUUID();
  return uuidFromBytes(source.getRandomValues(new Uint8Array(16)));
}

/**
 * The API client bound to this browser: same origin, the session cookie, this build's number.
 * `import { api } from "../state/config"` and `await api.call("me.get")`.
 */
export const api: Api = /* @__PURE__ */ createApi({
  fetch: (input, init) => fetch(input, init),
  clock: browserClock,
  newKey,
  clientVersion: CLIENT_VERSION,
});

/* ------------------------------------------------------------------ */
/* What the server said before there is a session                      */
/* ------------------------------------------------------------------ */

/**
 * - `loading`: the first answer has not arrived; the values are the house defaults.
 * - `ready`: the values are the server's.
 * - `fallback`: the server could not be reached; the values are the house defaults and the app keeps asking.
 * - `off`: the menu-only build. There is no server and every switch is off.
 */
export type ConfigStatus = "loading" | "ready" | "fallback" | "off";

export type ConfigValues = {
  status: ConfigStatus;
  flags: Flags;
  /** The kill switch is on: nothing can be changed for now. Reads still work. */
  maintenance: boolean;
  /** This build is older than the server accepts. The app shows one notice and updates itself. */
  outdated: boolean;
  minClientVersion: number;
  /** The policy a sign-up accepts. Null until the server says which. */
  policy: PolicyView | null;
  /** Active stores in display order. Empty until the server answers. */
  stores: StoreView[];
  /** Schema 18: an order can be paid with a card from the phone (`payments` flag on and a provider on the server). */
  cardPayments: boolean;
  signup: { open: boolean; inviteRequired: boolean };
  /** 29-Dec: the door. Which countries a code can go to, how long before asking again, and whether the house can send at all. */
  otp: OtpConfig;
};

/** Before the server answers, and when it cannot be reached: Colombia alone, and no sender until it says so. */
export const DEFAULT_OTP: OtpConfig = {
  countries: [{ code: OTP_DEFAULT_COUNTRY, dial: "57" }],
  defaultCountry: OTP_DEFAULT_COUNTRY,
  resendSeconds: OTP_RESEND_SECONDS,
  codeMinutes: LOGIN_CODE_MINUTES,
  turnstileSiteKey: null,
  available: false,
  emailDoor: false,
};

/** The server's `otp` block, with the house defaults for anything an older server leaves out. */
function otpFrom(otp: Partial<OtpConfig> | undefined): OtpConfig {
  const countries = Array.isArray(otp?.countries) && otp.countries.length > 0 ? otp.countries : DEFAULT_OTP.countries;
  const defaultCountry = countries.some((country) => country.code === otp?.defaultCountry) ? (otp?.defaultCountry as string) : (countries[0]?.code ?? OTP_DEFAULT_COUNTRY);
  return {
    countries,
    defaultCountry,
    resendSeconds: typeof otp?.resendSeconds === "number" && otp.resendSeconds >= 0 ? otp.resendSeconds : DEFAULT_OTP.resendSeconds,
    codeMinutes: typeof otp?.codeMinutes === "number" && otp.codeMinutes > 0 ? otp.codeMinutes : DEFAULT_OTP.codeMinutes,
    turnstileSiteKey: typeof otp?.turnstileSiteKey === "string" && otp.turnstileSiteKey !== "" ? otp.turnstileSiteKey : null,
    available: otp?.available === true,
    emailDoor: otp?.emailDoor === true,
  };
}

export type Config = ConfigValues & {
  /** Asks the server again. Used by the "try again" of the notices; never needed by a normal screen. */
  refresh: () => Promise<void>;
  /** Brings the new version in: updates the installed app and reloads the page. */
  updateApp: () => void;
};

const ALL_OFF = /* @__PURE__ */ Object.fromEntries(FLAG_KEYS.map((key) => [key, false])) as Flags;

/** The house defaults, for the first paint and for when the server cannot be reached. */
export function defaultConfig(status: "loading" | "fallback"): ConfigValues {
  return {
    status,
    flags: { ...FLAG_DEFAULTS },
    maintenance: FLAG_DEFAULTS.maintenance,
    outdated: false,
    minClientVersion: 0,
    policy: null,
    stores: [],
    cardPayments: false,
    signup: { open: FLAG_DEFAULTS.signup_open, inviteRequired: FLAG_DEFAULTS.invite_required },
    otp: DEFAULT_OTP,
  };
}

/** The answer of `GET /api/v1/config` as the app keeps it. A flag the server did not send keeps the house default. */
export function configFromResponse(response: ConfigResponse, clientVersion: number): ConfigValues {
  const flags: Flags = { ...FLAG_DEFAULTS, ...response.flags };
  return {
    status: "ready",
    flags,
    maintenance: response.maintenance === true || flags.maintenance,
    outdated: isOutdated(clientVersion, response.minClientVersion),
    minClientVersion: response.minClientVersion,
    policy: response.policy ?? null,
    stores: Array.isArray(response.stores) ? response.stores : [],
    cardPayments: response.cardPayments === true,
    signup: {
      open: response.signup?.open ?? flags.signup_open,
      inviteRequired: response.signup?.inviteRequired ?? flags.invite_required,
    },
    otp: otpFrom(response.otp),
  };
}

const OFF: Config = {
  status: "off",
  flags: ALL_OFF,
  maintenance: false,
  outdated: false,
  minClientVersion: 0,
  policy: null,
  stores: [],
  cardPayments: false,
  signup: { open: false, inviteRequired: false },
  otp: DEFAULT_OTP,
  refresh: async () => {},
  updateApp: () => {},
};

const ConfigContext = /* @__PURE__ */ createContext<Config>(OFF);

/** How often the app asks again while it has no answer, and while the house is in maintenance. */
const RETRY_UNREACHABLE_MS = 20_000;
const RETRY_MAINTENANCE_MS = 60_000;

type Props = {
  children: ReactNode;
  /** Another client, for a test. */
  client?: Api;
  /**
   * How this page gets a new version: `main.tsx` passes the service worker's update.
   * `reload: false` only looks for it (the worker reloads the page by itself if it finds one);
   * `reload: true` is the guest pressing the button.
   */
  onUpdate?: (reload: boolean) => void;
};

/**
 * Asks `GET /api/v1/config` once when the app opens. Mounted only in the `full` build
 * (`app.tsx`); without it `useConfig()` answers `off`.
 */
export function ConfigProvider({ children, client = api, onUpdate }: Props) {
  const [values, setValues] = useState<ConfigValues>(() => defaultConfig("loading"));
  const started = useRef(false);
  const loading = useRef<Promise<void> | null>(null);
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;

  const refresh = useCallback((): Promise<void> => {
    if (loading.current) return loading.current;
    const run = client
      .call("config.get")
      .then((result) => {
        if (result.ok) {
          const next = configFromResponse(result.data, client.clientVersion);
          // an answer that says "new enough" does not undo a 426 heard a moment ago
          setValues((previous) => ({ ...next, outdated: next.outdated || previous.outdated }));
          return;
        }
        // what was already known stays; only an app that never heard from the server falls back
        setValues((previous) => (previous.status === "ready" ? previous : { ...previous, status: "fallback" }));
      })
      .finally(() => {
        loading.current = null;
      });
    loading.current = run;
    return run;
  }, [client]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void refresh();
  }, [refresh]);

  // Any call, from any screen, can be the first to learn that the build is old or that the switch was thrown.
  useEffect(
    () =>
      client.onFailure(({ error }) => {
        if (error.code === "client_outdated") {
          setValues((previous) => ({
            ...previous,
            outdated: true,
            minClientVersion: error.details.minClientVersion ?? previous.minClientVersion,
          }));
        } else if (error.code === "maintenance") {
          setValues((previous) => (previous.maintenance ? previous : { ...previous, maintenance: true, flags: { ...previous.flags, maintenance: true } }));
        }
      }),
    [client],
  );

  // Without an answer, or in maintenance, keep asking quietly: on a timer, when the signal returns, when the app comes back to the front.
  const waiting = values.status === "fallback" || values.maintenance;
  const everyMs = values.maintenance ? RETRY_MAINTENANCE_MS : RETRY_UNREACHABLE_MS;
  useEffect(() => {
    if (!waiting) return;
    const ask = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const timer = window.setInterval(ask, everyMs);
    window.addEventListener("online", ask);
    document.addEventListener("visibilitychange", ask);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", ask);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [waiting, everyMs, refresh]);

  // An old build looks for the new one by itself, once.
  useEffect(() => {
    if (values.outdated) onUpdateRef.current?.(false);
  }, [values.outdated]);

  const updateApp = useCallback(() => {
    if (onUpdateRef.current) onUpdateRef.current(true);
    else window.location.reload();
  }, []);

  const value = useMemo<Config>(() => ({ ...values, refresh, updateApp }), [values, refresh, updateApp]);

  return <ConfigContext.Provider value={value}>{children}</ConfigContext.Provider>;
}

/** Flags, maintenance, the policy, the stores and whether this build is too old. */
export function useConfig(): Config {
  return useContext(ConfigContext);
}

/** One switch. The server is the authority: this only decides what to show. */
export function useFlag(key: FlagKey): boolean {
  return useContext(ConfigContext).flags[key];
}
