import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ContactKind, LoginCodeResponse, OtpConfig } from "@/src/contract/api";
import { LOGIN_CODE_LENGTH } from "@/src/data/rules";

import { errorText, type ApiFailure } from "../core/api";
import { cleanCode, cleanPhone, codeProblem, contactProblem, phoneProblem } from "../core/forms";
import { haptics } from "../core/haptics";
import { useCopy, useLocale, type Copy } from "../i18n";
import type { CodeTarget, Outcome } from "../state/account-context";
import { useConfig } from "../state/config";
import { Field } from "../ui/field";
import { Press } from "../ui/press";
import { Turnstile } from "../ui/turnstile";

/*
 * The two steps every door shares (29-Dec): the address, and the six digits Twilio Verify sent to
 * it. The address is a mobile, with the country it belongs to, or (second door, 29-Dec) an email
 * the account already verified. Used by `/login`, by the first step of `/signup` and by the sheet
 * that puts a new mobile or a new email on an account. The hook holds the state and talks to the
 * server through the two functions it is given; `PhoneCodeFields` draws it.
 */

export type PhoneCodeErrors = { phone?: string; email?: string; code?: string; form?: string };

export type PhoneCode<T> = {
  /** The address, or the code once one was sent. */
  step: "phone" | "code";
  /** Where the code goes: the mobile, or the email when this door offers it and the person chose it. */
  kind: ContactKind;
  setKind: (kind: ContactKind) => void;
  /** The doors this screen offers after the house's configuration: more than one draws the switch. */
  kinds: ContactKind[];
  country: string;
  setCountry: (code: string) => void;
  phone: string;
  setPhone: (value: string) => void;
  email: string;
  setEmail: (value: string) => void;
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
  /** Back to the address, forgetting the code sent. */
  changePhone: () => void;
  /** Whatever the step needs: a code, or the check. */
  submit: () => Promise<T | null>;
};

type Options<T> = {
  request: (target: CodeTarget, turnstileToken: string | undefined) => Promise<Outcome<LoginCodeResponse>>;
  verify: (target: CodeTarget, code: string) => Promise<Outcome<T>>;
  /** Whether this door asks for the human check while the house turns it on (the contact routes of `/me` never do). */
  humanCheck: boolean;
  /** The addresses this door takes; the first is the one it starts on. The email only counts while the house opens that door (`otp.emailDoor`). Default: the mobile. */
  kinds?: ContactKind[];
};

/** The sentence a refused request for a code earns, and the field it lands on. */
function requestFailure(copy: Copy, error: ApiFailure): PhoneCodeErrors {
  if (error.code === "validation_failed" && error.fields.email) return { email: copy.auth.fields.email };
  if (error.code === "validation_failed" && error.fields.phone) return { phone: copy.auth.fields.phone };
  if (error.code === "email_taken") return { email: copy.errors.emailTaken };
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
  if (error.code === "validation_failed" && error.fields.email) return { email: copy.auth.fields.email };
  if (error.code === "email_taken") return { email: copy.errors.emailTaken };
  return { form: errorText(copy.errors, error) };
}

const PHONE_ONLY: ContactKind[] = ["phone"];

export function usePhoneCode<T>({ request, verify, humanCheck, kinds: wanted = PHONE_ONLY }: Options<T>): PhoneCode<T> {
  const copy = useCopy();
  const { otp } = useConfig();
  // the email door only while the house opens it; a screen that asks for the email alone keeps asking (and says the door is closed)
  const kinds = useMemo(() => {
    const open = wanted.filter((kind) => kind !== "email" || otp.emailDoor);
    return open.length > 0 ? open : wanted.slice(0, 1);
  }, [otp.emailDoor, wanted]);
  const [kindState, setKindState] = useState<ContactKind>(kinds[0] ?? "phone");
  const kind: ContactKind = kinds.includes(kindState) ? kindState : (kinds[0] ?? "phone");
  const [country, setCountryState] = useState(otp.defaultCountry);
  const [phone, setPhoneState] = useState("");
  const [email, setEmailState] = useState("");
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

  const setEmail = useCallback((value: string) => {
    setEmailState(value);
    setErrors({});
    setSent(null);
    setCodeState("");
  }, []);

  const setKind = useCallback((next: ContactKind) => {
    setKindState(next);
    setErrors({});
    setSent(null);
    setCodeState("");
  }, []);

  /** The address as typed, cleaned the way the server reads it. */
  const target = useCallback(
    (): CodeTarget => (kind === "email" ? { kind: "email", email: email.trim().toLowerCase() } : { kind: "phone", phone: cleanPhone(phone), country }),
    [country, email, kind, phone],
  );

  const setCode = useCallback((value: string) => {
    setCodeState(cleanCode(value));
    setErrors((previous) => (previous.code || previous.form ? {} : previous));
  }, []);

  const askCode = useCallback(async (): Promise<boolean> => {
    if (busyRef.current) return false;
    if (kind === "email") {
      const problem = contactProblem("email", email);
      if (problem) {
        setErrors({ email: problem === "required" ? copy.auth.fields.required : copy.auth.fields.email });
        haptics.warn();
        return false;
      }
    } else {
      const problem = phoneProblem(phone);
      if (problem) {
        setErrors({ phone: problem === "required" ? copy.auth.fields.required : copy.auth.fields.phone });
        haptics.warn();
        return false;
      }
    }
    if (siteKey && !token) {
      setErrors({ form: copy.auth.humanCheck });
      haptics.warn();
      return false;
    }
    setErrors({});
    busyRef.current = true;
    setBusy("sending");
    const result = await request(target(), token ?? undefined);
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
  }, [copy, email, kind, phone, request, siteKey, target, token]);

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
    // the address as the server read it, so both steps speak of the same one
    const result = await verify(sent.kind === "email" ? { kind: "email", email: sent.email ?? email.trim().toLowerCase() } : { kind: "phone", phone: sent.phone ?? cleanPhone(phone), country }, code);
    busyRef.current = false;
    setBusy(null);
    if (result.ok) return result.data;
    haptics.warn();
    setErrors(checkFailure(copy, result.error));
    // an expired or spent code: the field empties and "send another" is the way on
    if (result.error.code === "login_code_expired") setCodeState("");
    return null;
  }, [code, copy, country, email, phone, sent, verify]);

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
    kind,
    setKind,
    kinds,
    country,
    setCountry,
    phone,
    setPhone,
    email,
    setEmail,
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
  /** Under the email, while nothing is wrong. */
  emailHint?: string;
  onSubmit: () => void;
  autoFocus?: boolean;
};

/**
 * The switch between mobile and email (only when this door offers both), the country chips (only
 * when the house sends to more than one), the address, and once a code went out: where it went,
 * the six digits, "send another" with its countdown and "change number" / "change email".
 */
export function PhoneCodeFields<T>({ state, testId, phoneHint, emailHint, onSubmit, autoFocus }: FieldsProps<T>) {
  const copy = useCopy();
  const { lang } = useLocale();
  const { otp, status } = useConfig();
  const { step, kind, setKind, kinds, country, setCountry, phone, setPhone, email, setEmail, code, setCode, sent, secondsToResend, busy, errors, turnstile } = state;
  const dial = dialOf(otp, country);
  const codeMinutes = otp.codeMinutes;
  const unavailable = status === "ready" && (!otp.available || (kind === "email" && !otp.emailDoor));
  const kindLabels: Record<ContactKind, string> = { phone: copy.auth.usePhone, email: copy.auth.useEmail };

  return (
    <>
      {unavailable ? (
        <div role="status" style={{ fontSize: 14, color: "var(--roast)", lineHeight: 1.4, margin: "0 4px" }} data-testid={`${testId}-codes-off`}>
          {copy.errors.loginCodeUnavailable}
        </div>
      ) : null}
      {kinds.length > 1 ? (
        <div role="radiogroup" aria-label={copy.auth.doorKind} className="row" style={{ gap: 8, flexWrap: "wrap" }} data-testid={`${testId}-kinds`}>
          {kinds.map((entry) => {
            const on = entry === kind;
            return (
              <Press
                key={entry}
                quiet
                type="button"
                role="radio"
                aria-checked={on}
                className={on ? "chip active" : "chip"}
                style={on ? undefined : { background: "var(--cream)" }}
                onClick={() => {
                  if (!on) {
                    haptics.select();
                    setKind(entry);
                  }
                }}
                disabled={busy !== null}
                data-testid={`${testId}-kind-${entry}`}
              >
                {kindLabels[entry]}
              </Press>
            );
          })}
        </div>
      ) : null}
      {kind === "email" ? (
        <Field
          label={copy.auth.email}
          {...(emailHint ? { hint: emailHint } : {})}
          value={email}
          error={errors.email}
          onChange={setEmail}
          onEnter={onSubmit}
          type="email"
          inputMode="email"
          autoComplete="email"
          autoFocus={autoFocus}
          maxLength={254}
          disabled={busy !== null}
          plain
          testId={`${testId}-email`}
        />
      ) : null}
      {kind === "phone" && otp.countries.length > 1 ? (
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
      {kind === "phone" ? (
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
      ) : null}
      {step === "code" && sent ? (
        <>
          <div style={{ fontSize: 14, color: "var(--smoke)", lineHeight: 1.4, margin: "0 4px" }} data-testid={`${testId}-code-sent`}>
            {sent.kind === "email" || sent.channel === "email"
              ? copy.auth.codeSentEmail(sent.sentTo, codeMinutes)
              : sent.channel === "whatsapp"
                ? copy.auth.codeSentWhatsapp(sent.sentTo, codeMinutes)
                : copy.auth.codeSent(sent.sentTo, codeMinutes)}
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
              {sent.kind === "email" ? copy.auth.changeEmail : copy.auth.changePhone}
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
