import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { LoginCodeResponse, OtpConfig } from "@/src/contract/api";
import { LOGIN_CODE_LENGTH } from "@/src/data/rules";

import { errorText, type ApiFailure } from "../core/api";
import { cleanCode, cleanPhone, codeProblem, phoneProblem } from "../core/forms";
import { haptics } from "../core/haptics";
import { useCopy, useLocale, type Copy } from "../i18n";
import type { Outcome } from "../state/account-context";
import { useConfig } from "../state/config";
import { Field } from "../ui/field";
import { Press } from "../ui/press";
import { Turnstile } from "../ui/turnstile";

/*
 * The two steps every door shares (29-Dec): the mobile, with the country it belongs to, and the
 * six digits Twilio Verify sent to it. Used by `/login`, by the first step of `/signup` and by
 * the sheet that puts a new mobile on an account. The hook holds the state and talks to the
 * server through the two functions it is given; `PhoneCodeFields` draws it.
 */

export type PhoneCodeErrors = { phone?: string; code?: string; form?: string };

export type PhoneCode<T> = {
  /** The number, or the code once one was sent. */
  step: "phone" | "code";
  country: string;
  setCountry: (code: string) => void;
  phone: string;
  setPhone: (value: string) => void;
  code: string;
  setCode: (value: string) => void;
  /** What the server said when it sent the code: where it went (masked) and when the same number may ask again. */
  sent: LoginCodeResponse | null;
  /** Seconds left before "send another" works. Zero when it does. */
  secondsToResend: number;
  busy: "sending" | "checking" | null;
  errors: PhoneCodeErrors;
  /** The human check (Cloudflare Turnstile): on while the house asks for it on this door. */
  turnstile: { siteKey: string; token: string | null; resetKey: number; setToken: (token: string | null) => void } | null;
  /** Asks for a code. True when one left. */
  askCode: () => Promise<boolean>;
  /** Sends the code typed. The server's answer, or null when it refused (the reason is in `errors`). */
  check: () => Promise<T | null>;
  /** Back to the number, forgetting the code sent. */
  changePhone: () => void;
  /** Whatever the step needs: a code, or the check. */
  submit: () => Promise<T | null>;
};

type Options<T> = {
  request: (phone: string, country: string, turnstileToken: string | undefined) => Promise<Outcome<LoginCodeResponse>>;
  verify: (phone: string, code: string, country: string) => Promise<Outcome<T>>;
  /** Whether this door asks for the human check while the house turns it on (`/me/contacts/phone/code` never does). */
  humanCheck: boolean;
};

/** The sentence a refused request for a code earns, and the field it lands on. */
function requestFailure(copy: Copy, error: ApiFailure): PhoneCodeErrors {
  if (error.code === "validation_failed" && error.fields.phone) return { phone: copy.auth.fields.phone };
  if (error.code === "otp_country_not_allowed") return { phone: copy.errors.otpCountryNotAllowed };
  if (error.code === "otp_number_blocked") return { phone: copy.errors.otpNumberBlocked };
  if (error.code === "rate_limited" && error.details.otpLimit === "resend" && error.retryAfter) return { form: copy.auth.resendIn(error.retryAfter) };
  return { form: errorText(copy.errors, error) };
}

/** The sentence a refused code earns, and the field it lands on. */
function checkFailure(copy: Copy, error: ApiFailure): PhoneCodeErrors {
  if (error.code === "login_code_invalid") return { code: copy.errors.loginCodeInvalid };
  if (error.code === "validation_failed" && error.fields.code) return { code: copy.auth.fields.loginCode };
  if (error.code === "validation_failed" && error.fields.phone) return { phone: copy.auth.fields.phone };
  return { form: errorText(copy.errors, error) };
}

export function usePhoneCode<T>({ request, verify, humanCheck }: Options<T>): PhoneCode<T> {
  const copy = useCopy();
  const { otp } = useConfig();
  const [country, setCountryState] = useState(otp.defaultCountry);
  const [phone, setPhoneState] = useState("");
  const [code, setCodeState] = useState("");
  const [sent, setSent] = useState<LoginCodeResponse | null>(null);
  /** When "send another" opens again (ms since the epoch), from the seconds the server gave. */
  const [resendAt, setResendAt] = useState<number | null>(null);
  const [busy, setBusy] = useState<"sending" | "checking" | null>(null);
  const [errors, setErrors] = useState<PhoneCodeErrors>({});
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const busyRef = useRef(false);

  // the selector follows the server's default once it answers, unless the person already chose
  const touched = useRef(false);
  useEffect(() => {
    if (!touched.current) setCountryState(otp.defaultCountry);
  }, [otp.defaultCountry]);

  // the countdown under "send another"
  useEffect(() => {
    if (resendAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [resendAt]);
  const secondsToResend = resendAt === null ? 0 : Math.max(0, Math.ceil((resendAt - now) / 1000));

  const siteKey = humanCheck ? otp.turnstileSiteKey : null;

  const setCountry = useCallback((next: string) => {
    touched.current = true;
    setCountryState(next);
    setErrors({});
    setSent(null);
    setCodeState("");
  }, []);

  const setPhone = useCallback((value: string) => {
    setPhoneState(value);
    setErrors({});
    setSent(null);
    setCodeState("");
  }, []);

  const setCode = useCallback((value: string) => {
    setCodeState(cleanCode(value));
    setErrors((previous) => (previous.code || previous.form ? {} : previous));
  }, []);

  const askCode = useCallback(async (): Promise<boolean> => {
    if (busyRef.current) return false;
    const problem = phoneProblem(phone);
    if (problem) {
      setErrors({ phone: problem === "required" ? copy.auth.fields.required : copy.auth.fields.phone });
      haptics.warn();
      return false;
    }
    if (siteKey && !token) {
      setErrors({ form: copy.auth.humanCheck });
      haptics.warn();
      return false;
    }
    setErrors({});
    busyRef.current = true;
    setBusy("sending");
    const result = await request(cleanPhone(phone), country, token ?? undefined);
    busyRef.current = false;
    setBusy(null);
    // a token is spent by one request, whatever the answer
    if (siteKey) {
      setToken(null);
      setResetKey((key) => key + 1);
    }
    if (result.ok) {
      setSent(result.data);
      setResendAt(Date.now() + Math.max(0, result.data.resendAfter) * 1000);
      setCodeState("");
      return true;
    }
    haptics.warn();
    setErrors(requestFailure(copy, result.error));
    return false;
  }, [copy, country, phone, request, siteKey, token]);

  const check = useCallback(async (): Promise<T | null> => {
    if (busyRef.current || !sent) return null;
    if (codeProblem(code)) {
      setErrors({ code: copy.auth.fields.loginCode });
      haptics.warn();
      return null;
    }
    setErrors({});
    busyRef.current = true;
    setBusy("checking");
    // the number as the server read it, so both steps speak of the same one
    const result = await verify(sent.phone, code, country);
    busyRef.current = false;
    setBusy(null);
    if (result.ok) return result.data;
    haptics.warn();
    setErrors(checkFailure(copy, result.error));
    // an expired or spent code: the field empties and "send another" is the way on
    if (result.error.code === "login_code_expired") setCodeState("");
    return null;
  }, [code, copy, country, sent, verify]);

  const changePhone = useCallback(() => {
    setSent(null);
    setCodeState("");
    setErrors({});
  }, []);

  const submit = useCallback(async (): Promise<T | null> => {
    if (sent) return check();
    await askCode();
    return null;
  }, [askCode, check, sent]);

  const turnstile = useMemo(() => (siteKey ? { siteKey, token, resetKey, setToken } : null), [siteKey, token, resetKey]);

  return {
    step: sent ? "code" : "phone",
    country,
    setCountry,
    phone,
    setPhone,
    code,
    setCode,
    sent,
    secondsToResend,
    busy,
    errors,
    turnstile,
    askCode,
    check,
    changePhone,
    submit,
  };
}

/* ------------------------------------------------------------------ */
/* Drawing it                                                          */
/* ------------------------------------------------------------------ */

/** The flag of a country from its two letters: regional indicator symbols. */
function flagOf(code: string): string {
  return String.fromCodePoint(...[...code.toUpperCase()].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65));
}

/** The name of a country in the app's language, from the browser; the code when it has none. */
function countryName(code: string, lang: string): string {
  try {
    return new Intl.DisplayNames([lang], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

function dialOf(otp: OtpConfig, country: string): string {
  return otp.countries.find((entry) => entry.code === country)?.dial ?? otp.countries[0]?.dial ?? "";
}

type FieldsProps<T> = {
  state: PhoneCode<T>;
  /** Prefix of every `data-testid` here: `login`, `signup`, `contact`. */
  testId: string;
  /** Under the number, while nothing is wrong. */
  phoneHint?: string;
  onSubmit: () => void;
  autoFocus?: boolean;
};

/**
 * The country chips (only when the house sends to more than one), the number, and once a code
 * went out: where it went, the six digits, "send another" with its countdown and "change number".
 */
export function PhoneCodeFields<T>({ state, testId, phoneHint, onSubmit, autoFocus }: FieldsProps<T>) {
  const copy = useCopy();
  const { lang } = useLocale();
  const { otp, status } = useConfig();
  const { step, country, setCountry, phone, setPhone, code, setCode, sent, secondsToResend, busy, errors, turnstile } = state;
  const dial = dialOf(otp, country);
  const codeMinutes = otp.codeMinutes;
  const unavailable = status === "ready" && !otp.available;

  return (
    <>
      {unavailable ? (
        <div role="status" style={{ fontSize: 14, color: "var(--roast)", lineHeight: 1.4, margin: "0 4px" }} data-testid={`${testId}-codes-off`}>
          {copy.errors.loginCodeUnavailable}
        </div>
      ) : null}
      {otp.countries.length > 1 ? (
        <div role="radiogroup" aria-label={copy.auth.country} className="row" style={{ gap: 8, flexWrap: "wrap" }} data-testid={`${testId}-countries`}>
          {otp.countries.map((entry) => {
            const on = entry.code === country;
            return (
              <Press
                key={entry.code}
                quiet
                type="button"
                role="radio"
                aria-checked={on}
                className={on ? "chip active" : "chip"}
                style={on ? undefined : { background: "var(--cream)" }}
                onClick={() => {
                  if (!on) {
                    haptics.select();
                    setCountry(entry.code);
                  }
                }}
                disabled={busy !== null}
                data-testid={`${testId}-country-${entry.code}`}
              >
                <span aria-hidden="true">{flagOf(entry.code)}</span>
                <span>{countryName(entry.code, lang)}</span>
                <span style={{ opacity: 0.75 }}>+{entry.dial}</span>
              </Press>
            );
          })}
        </div>
      ) : null}
      <Field
        label={copy.auth.phoneWithDial(dial)}
        {...(phoneHint ? { hint: phoneHint } : {})}
        value={phone}
        error={errors.phone}
        onChange={setPhone}
        onEnter={onSubmit}
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        autoFocus={autoFocus}
        maxLength={20}
        disabled={busy !== null}
        plain
        testId={`${testId}-phone`}
      />
      {step === "code" && sent ? (
        <>
          <div style={{ fontSize: 14, color: "var(--smoke)", lineHeight: 1.4, margin: "0 4px" }} data-testid={`${testId}-code-sent`}>
            {sent.channel === "whatsapp" ? copy.auth.codeSentWhatsapp(sent.sentTo, codeMinutes) : copy.auth.codeSent(sent.sentTo, codeMinutes)}
            {sent.channel === "log" ? <div style={{ marginTop: 4, color: "var(--roast)" }}>{copy.auth.codeSentLog}</div> : null}
          </div>
          <Field
            label={copy.auth.loginCode}
            hint={copy.auth.loginCodeHint}
            value={code}
            error={errors.code}
            onChange={setCode}
            onEnter={onSubmit}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            maxLength={LOGIN_CODE_LENGTH}
            disabled={busy !== null}
            plain
            testId={`${testId}-code`}
          />
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <Press
              quiet
              type="button"
              className="chip"
              style={{ background: "var(--cream)" }}
              onClick={() => void state.askCode()}
              disabled={busy !== null || secondsToResend > 0}
              aria-disabled={secondsToResend > 0}
              data-testid={`${testId}-resend`}
            >
              {secondsToResend > 0 ? copy.auth.resendIn(secondsToResend) : copy.auth.resendCode}
            </Press>
            <Press quiet type="button" className="chip" style={{ background: "var(--cream)" }} onClick={state.changePhone} disabled={busy !== null} data-testid={`${testId}-change-phone`}>
              {copy.auth.changePhone}
            </Press>
          </div>
        </>
      ) : null}
      {turnstile ? <Turnstile siteKey={turnstile.siteKey} onToken={turnstile.setToken} resetKey={turnstile.resetKey} language={lang} testId={`${testId}-turnstile`} /> : null}
      {errors.form ? (
        <div role="alert" style={{ fontSize: 14, color: "var(--roast)", lineHeight: 1.4, margin: "0 4px" }} data-testid={`${testId}-error`}>
          {errors.form}
        </div>
      ) : null}
    </>
  );
}
