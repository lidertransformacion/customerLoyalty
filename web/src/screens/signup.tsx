import { AnimatePresence } from "motion/react";
import { useRef, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";

import { PASSWORD_MIN_LENGTH } from "@/src/data/rules";

import { errorText } from "../core/api";
import { EMPTY_SIGNUP, signupProblems, signupProblemsFromFailure, type SignupField, type SignupForm, type SignupProblems } from "../core/forms";
import { haptics } from "../core/haptics";
import { useCopy, useLocale } from "../i18n";
import { useAccount } from "../state/account";
import { useConfig } from "../state/config";
import { Check } from "../ui/check";
import { Field, PasswordField } from "../ui/field";
import { Press } from "../ui/press";
import { BrandLoader } from "../ui/brand-loader";
import { Screen } from "../ui/screen";
import { problemText } from "./form-text";

type Errors = Partial<Record<SignupField, string>>;

/**
 * One screen: who you are (name, cedula, a password), the invitation while Brújula is by
 * invitation, one box that has to be ticked and, under it, the optional ones, unticked.
 * The server decides; what it refuses lands on the field it is about.
 */
export function SignupScreen() {
  const copy = useCopy();
  const { market } = useLocale();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { account, signUp, say } = useAccount();
  const config = useConfig();
  const [form, setForm] = useState<SignupForm>(() => ({ ...EMPTY_SIGNUP, inviteCode: (params.get("i") ?? "").slice(0, 64) }));
  const [errors, setErrors] = useState<Errors>({});
  const [sending, setSending] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);

  // already inside: nothing to create (also where a finished sign-up lands)
  if (account) return <Navigate to="/home" replace />;

  const inviteRequired = config.signup.inviteRequired;
  const policy = config.policy;

  const set = <K extends keyof SignupForm>(key: K, value: SignupForm[K]) => {
    setForm((previous) => ({ ...previous, [key]: value }));
    if (key in errors) setErrors((previous) => ({ ...previous, [key]: undefined }));
  };

  const show = (problems: SignupProblems, overrides: Errors = {}) => {
    const next: Errors = {};
    for (const field of Object.keys(problems) as SignupField[]) next[field] = overrides[field] ?? problemText(copy, field, problems[field]);
    setErrors(next);
    haptics.warn();
    // the first thing that is wrong comes into view
    const first = (["name", "cedula", "password", "inviteCode", "accept"] as const).find((field) => next[field]);
    if (first) scroll.current?.querySelector(`[data-field="${first}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const submit = async () => {
    if (sending) return;
    const found = signupProblems(form, { inviteRequired });
    if (Object.keys(found).length > 0) {
      show(found);
      return;
    }
    if (!policy) {
      // Loaded and still no policy: none is published on the server, and asking again will not
      // change that. Saying «loading» here kept people waiting for nothing (2-Dec, Cloudflare MVP).
      say(config.status === "ready" ? copy.auth.policyMissing : copy.auth.policyLoading, "warn");
      void config.refresh();
      return;
    }
    setSending(true);
    const result = await signUp(form);
    setSending(false);
    if (result.ok) {
      navigate("/home", { replace: true });
      return;
    }
    const error = result.error;
    const onFields = signupProblemsFromFailure(error);
    if (Object.keys(onFields).length > 0) {
      show(onFields, {
        ...(error.code === "cedula_taken" ? { cedula: copy.errors.cedulaTaken } : {}),
        ...(error.code === "policy_outdated" ? { accept: copy.errors.policyOutdated } : {}),
        ...(error.code === "invite_required" ? { inviteCode: copy.errors.inviteRequired } : {}),
      });
      return;
    }
    say(errorText(copy.errors, error), "warn");
  };

  const closed = config.status === "ready" && !config.signup.open;

  return (
    <Screen direction="right" testId="signup">
      <div className="pad pad-top" style={{ paddingBottom: 8 }}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <Press quiet onClick={() => navigate(-1)} className="chip" style={{ paddingLeft: 0 }} aria-label={copy.legal.back} data-testid="signup-back">
            ← {copy.legal.back}
          </Press>
          <span className="kicker">{copy.program}</span>
        </div>
        <h1 className="serif" style={{ fontSize: 38, margin: "16px 0 0", lineHeight: 1 }}>{copy.auth.signupTitle}</h1>
        <div style={{ fontSize: 15, color: "var(--smoke)", marginTop: 8, lineHeight: 1.4 }}>{closed ? copy.auth.closed : copy.auth.signupLead}</div>
      </div>

      {closed ? (
        <div className="pad" style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }} data-testid="signup-closed">
          <Press className="ink-button" onClick={() => navigate("/login")} data-testid="signup-to-login">{copy.auth.haveAccount}</Press>
          <Press className="ghost-button" onClick={() => navigate("/menu")} data-testid="signup-to-menu">{copy.landing.viewMenu}</Press>
        </div>
      ) : (
        <>
          <div ref={scroll} className="scroll pad" style={{ paddingBottom: 150 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 8 }}>
              <div data-field="name">
                <Field label={copy.signup.name} value={form.name} error={errors.name} onChange={(value) => set("name", value)} autoComplete="name" maxLength={90} testId="signup-name" />
              </div>
              <div data-field="cedula">
                <Field
                  label={copy.auth.cedula}
                  hint={copy.auth.cedulaHint}
                  value={form.cedula}
                  error={errors.cedula}
                  onChange={(value) => set("cedula", value)}
                  inputMode="numeric"
                  autoComplete="username"
                  maxLength={20}
                  plain
                  testId="signup-cedula"
                />
                {errors.cedula === copy.errors.cedulaTaken ? (
                  <Press quiet className="chip" style={{ marginTop: 8, background: "var(--cream)" }} onClick={() => navigate("/login")} data-testid="signup-cedula-login">
                    {copy.auth.login} →
                  </Press>
                ) : null}
              </div>
              <div data-field="password">
                <PasswordField
                  label={copy.auth.password}
                  hint={copy.auth.passwordRules(PASSWORD_MIN_LENGTH)}
                  value={form.password}
                  error={errors.password}
                  onChange={(value) => set("password", value)}
                  autoComplete="new-password"
                  showLabel={copy.auth.show}
                  hideLabel={copy.auth.hide}
                  testId="signup-password"
                />
              </div>
              {inviteRequired ? (
                <div data-field="inviteCode">
                  <Field
                    label={copy.auth.invite}
                    hint={copy.auth.inviteHint}
                    value={form.inviteCode}
                    error={errors.inviteCode}
                    onChange={(value) => set("inviteCode", value.toUpperCase())}
                    autoComplete="off"
                    maxLength={64}
                    plain
                    testId="signup-invite"
                  />
                </div>
              ) : null}

              <div data-field="accept" style={{ marginTop: 4 }}>
                <Check
                  label={copy.auth.accept(market.dataLaw)}
                  checked={form.accept}
                  error={errors.accept}
                  onChange={(value) => set("accept", value)}
                  testId="consent-required"
                  links={
                    policy
                      ? [
                          { href: policy.dataPolicyUrl, label: copy.auth.policyLink, testId: "signup-policy-link" },
                          { href: policy.termsUrl, label: copy.auth.termsLink, testId: "signup-terms-link" },
                        ]
                      : []
                  }
                />
              </div>

              <div style={{ marginTop: 6 }}>
                <div className="kicker">{copy.auth.optionalTitle}</div>
                <Check label={copy.auth.personalisation} checked={form.personalisation} onChange={(value) => set("personalisation", value)} testId="consent-personalisation" />
                <Check label={copy.legal.whatsapp} checked={form.whatsapp} onChange={(value) => set("whatsapp", value)} testId="consent-whatsapp" />
                <Check label={copy.legal.marketing} checked={form.email} onChange={(value) => set("email", value)} testId="consent-email" />
                <Check label={copy.legal.sms} checked={form.sms} onChange={(value) => set("sms", value)} testId="consent-sms" />
                <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.4, marginTop: 4 }}>{copy.legal.permissionsNote}</div>
              </div>

              <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.4 }}>{copy.auth.why}</div>
              <Press quiet className="chip" style={{ alignSelf: "flex-start", paddingLeft: 0, color: "var(--roast)" }} onClick={() => navigate("/login")} data-testid="signup-to-login">
                {copy.auth.haveAccount} →
              </Press>
            </div>
          </div>

          <div className="dock" style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: "12px 20px calc(var(--sab) + 16px)", background: "linear-gradient(180deg, rgba(255,255,255,0), #fff 40%)" }}>
            <Press className="ink-button" onClick={() => void submit()} disabled={sending} data-testid="signup-submit">
              {sending ? copy.auth.submitting : copy.auth.submit}
            </Press>
          </div>
        </>
      )}
      {/* the house is answering: the logo, not a frozen form */}
      <AnimatePresence>{sending ? <BrandLoader label={copy.loading.creating} /> : null}</AnimatePresence>
    </Screen>
  );
}
