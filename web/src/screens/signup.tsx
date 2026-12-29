import { AnimatePresence } from "motion/react";
import { useRef, useState } from "react";
import { Navigate, useLocation, useNavigate, useSearchParams } from "react-router";

import type { LoginWithCodeResponse } from "@/src/contract/api";

import { errorText } from "../core/api";
import {
  destinationAfterEntering,
  EMPTY_SIGNUP,
  phoneProofExpired,
  phoneProofFrom,
  signupProblems,
  signupProblemsFromFailure,
  type PhoneProof,
  type SignupField,
  type SignupForm,
  type SignupProblems,
} from "../core/forms";
import { haptics } from "../core/haptics";
import { useCopy, useLocale } from "../i18n";
import { useAccount } from "../state/account";
import { useConfig } from "../state/config";
import { BrandLoader } from "../ui/brand-loader";
import { Check } from "../ui/check";
import { Field } from "../ui/field";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { problemText } from "./form-text";
import { PhoneCodeFields, usePhoneCode } from "./phone-code";

type Errors = Partial<Record<SignupField, string>>;

/**
 * Two steps (29-Dec). First the mobile and the code Twilio Verify sends to it; a number that
 * already has an account simply signs in. Then who you are (first name, surname), the invitation
 * while Brújula is by invitation, one box that has to be ticked and, under it, the optional ones,
 * unticked. The mobile is fixed by then: it comes with the proof `/auth/code/login` gave. No
 * cedula and no password (21-Dec, Felipe). The server decides; what it refuses lands on the field
 * it is about.
 */
export function SignupScreen() {
  const copy = useCopy();
  const { market } = useLocale();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const { account, signUp, requestCode, signInWithCode, say } = useAccount();
  const config = useConfig();
  // `/login` hands the proof over in the router's state; a proof past its time is dropped and asked for again
  const [proof, setProof] = useState<PhoneProof | null>(() => {
    const given = phoneProofFrom(location.state);
    return given && !phoneProofExpired(given, Date.now()) ? given : null;
  });
  const [form, setForm] = useState<SignupForm>(() => ({ ...EMPTY_SIGNUP, inviteCode: (params.get("i") ?? "").slice(0, 64) }));
  const [errors, setErrors] = useState<Errors>({});
  const [sending, setSending] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  // an account is only ever created with a mobile: the email door (29-Dec) belongs to `/login`
  const door = usePhoneCode<LoginWithCodeResponse>({
    request: (target, turnstileToken) => requestCode(target, turnstileToken ? { turnstileToken } : {}),
    verify: (target, code) => signInWithCode(target, code),
    humanCheck: true,
  });

  const target = destinationAfterEntering(location.state);
  // already inside: nothing to create (also where a finished sign-up, or a number that had an account, lands)
  if (account) return <Navigate to={target} replace />;

  // 29-Dec: while the configuration has not arrived the field stays hidden, so it does not flash for half a second
  const inviteRequired = config.status !== "loading" && config.signup.inviteRequired;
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
    const first = (["name", "lastName", "inviteCode", "accept"] as const).find((field) => next[field]);
    if (first) scroll.current?.querySelector(`[data-field="${first}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  /** Step one: the code was right. An account behind the number signs in; none means the form. */
  const verified = async () => {
    const answer = await door.submit();
    if (!answer) return;
    if (answer.outcome === "signed_in") {
      navigate(target, { replace: true });
      return;
    }
    // this door only takes the mobile, so the answer is the proof the form needs
    if (answer.outcome !== "new_phone") return;
    setProof(answer);
    setErrors({});
  };

  /** Back to step one: the proof is dropped and a new code asked for. */
  const changePhone = () => {
    setProof(null);
    door.changePhone();
  };

  const submit = async () => {
    if (sending || !proof) return;
    if (phoneProofExpired(proof, Date.now())) {
      say(copy.errors.phoneProofInvalid, "warn");
      changePhone();
      return;
    }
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
    const result = await signUp(form, proof);
    setSending(false);
    if (result.ok) {
      navigate("/home", { replace: true });
      return;
    }
    const error = result.error;
    const onFields = signupProblemsFromFailure(error);
    if (onFields.phone) {
      // the proof was spent, expired or the number got an account meanwhile: back to the code
      say(error.code === "phone_taken" ? copy.errors.phoneTaken : copy.errors.phoneProofInvalid, "warn");
      changePhone();
      return;
    }
    if (Object.keys(onFields).length > 0) {
      show(onFields, {
        ...(error.code === "policy_outdated" ? { accept: copy.errors.policyOutdated } : {}),
        ...(error.code === "invite_required" ? { inviteCode: copy.errors.inviteRequired } : {}),
      });
      return;
    }
    say(errorText(copy.errors, error), "warn");
  };

  const closed = config.status === "ready" && !config.signup.open;
  const onPhoneStep = proof === null;
  const busy = sending || door.busy !== null;
  const lead = closed ? copy.auth.closed : onPhoneStep ? copy.auth.signupPhoneLead : copy.auth.signupLead;
  const buttonLabel = onPhoneStep
    ? door.step === "code"
      ? door.busy
        ? copy.auth.checkingCode
        : copy.auth.continue
      : door.busy
        ? copy.auth.sendingCode
        : copy.auth.sendCode
    : sending
      ? copy.auth.submitting
      : copy.auth.submit;

  return (
    <Screen direction="right" testId="signup">
      <div className="pad pad-top" style={{ paddingBottom: 8 }}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <Press quiet onClick={() => (onPhoneStep ? navigate(-1) : changePhone())} className="chip" style={{ paddingLeft: 0 }} aria-label={copy.legal.back} data-testid="signup-back">
            ← {copy.legal.back}
          </Press>
          <span className="kicker">{copy.program}</span>
        </div>
        <h1 className="serif" style={{ fontSize: 38, margin: "16px 0 0", lineHeight: 1 }}>{copy.auth.signupTitle}</h1>
        <div style={{ fontSize: 15, color: "var(--smoke)", marginTop: 8, lineHeight: 1.4 }}>{lead}</div>
      </div>

      {closed ? (
        <div className="pad" style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }} data-testid="signup-closed">
          <Press className="ink-button" onClick={() => navigate("/login")} data-testid="signup-to-login">{copy.auth.haveAccount}</Press>
          <Press className="ghost-button" onClick={() => navigate("/menu")} data-testid="signup-to-menu">{copy.landing.viewMenu}</Press>
        </div>
      ) : (
        <>
          <div ref={scroll} className="scroll pad" style={{ paddingBottom: 150 }}>
            <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 8 }} data-testid={onPhoneStep ? "signup-step-phone" : "signup-step-form"}>
              {onPhoneStep ? (
                <>
                  <PhoneCodeFields state={door} testId="signup" phoneHint={copy.auth.phoneHint} onSubmit={() => void verified()} />
                  <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.4 }}>{copy.auth.why}</div>
                  <Press quiet className="chip" style={{ alignSelf: "flex-start", paddingLeft: 0, color: "var(--roast)" }} onClick={() => navigate("/login")} data-testid="signup-to-login">
                    {copy.auth.haveAccount} →
                  </Press>
                </>
              ) : (
                <>
                  <div className="row" style={{ justifyContent: "space-between", gap: 8, margin: "0 4px" }} data-testid="signup-phone-fixed">
                    <span style={{ fontSize: 14, color: "var(--smoke)", lineHeight: 1.4 }}>{copy.auth.phoneVerified(proof.phone)}</span>
                    <Press quiet type="button" className="chip" style={{ background: "var(--cream)" }} onClick={changePhone} data-testid="signup-change-phone">
                      {copy.auth.changePhone}
                    </Press>
                  </div>
                  <div data-field="name">
                    <Field label={copy.signup.name} value={form.name} error={errors.name} onChange={(value) => set("name", value)} autoComplete="given-name" autoFocus maxLength={60} testId="signup-name" />
                  </div>
                  <div data-field="lastName">
                    <Field label={copy.auth.lastName} value={form.lastName} error={errors.lastName} onChange={(value) => set("lastName", value)} autoComplete="family-name" maxLength={60} testId="signup-last-name" />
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
                    {/* WhatsApp invitations are off for now (Santiago, 29-Dec): the purpose stays in the contract, the box is not offered */}
                    <Check label={copy.legal.marketing} checked={form.email} onChange={(value) => set("email", value)} testId="consent-email" />
                    <Check label={copy.legal.sms} checked={form.sms} onChange={(value) => set("sms", value)} testId="consent-sms" />
                    <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.4, marginTop: 4 }}>{copy.legal.permissionsNote}</div>
                  </div>

                  <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.4 }}>{copy.auth.why}</div>
                </>
              )}
            </div>
          </div>

          <div className="dock" style={{ padding: "12px 20px calc(var(--sab) + 16px)", background: "linear-gradient(180deg, rgba(255,255,255,0), #fff 40%)" }}>
            <Press className="ink-button" onClick={() => void (onPhoneStep ? verified() : submit())} disabled={busy} data-testid="signup-submit">
              {buttonLabel}
            </Press>
          </div>
        </>
      )}
      {/* the house is answering: the logo, not a frozen form */}
      <AnimatePresence>{busy ? <BrandLoader label={onPhoneStep ? copy.loading.signingIn : copy.loading.creating} /> : null}</AnimatePresence>
    </Screen>
  );
}
