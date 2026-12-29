import { AnimatePresence } from "motion/react";
import { Navigate, useLocation, useNavigate } from "react-router";

import type { LoginWithCodeResponse } from "@/src/contract/api";

import { destinationAfterEntering } from "../core/forms";
import { useCopy } from "../i18n";
import { useAccount } from "../state/account";
import { BrandLoader } from "../ui/brand-loader";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { PhoneCodeFields, usePhoneCode } from "./phone-code";

/**
 * `/login` (21-Dec, Felipe; 29-Dec, Twilio Verify): the mobile and, once a code reached it, the
 * code. The only door: there is no password and no cedula to type. A number with an account comes
 * in; a number without one goes on to `/signup` with the proof that it just received a code. Too
 * many tries are answered with a kind "wait a little".
 */
export function LoginScreen() {
  const copy = useCopy();
  const navigate = useNavigate();
  const location = useLocation();
  const { account, requestCode, signInWithCode } = useAccount();
  const door = usePhoneCode<LoginWithCodeResponse>({
    request: (phone, country, turnstileToken) => requestCode(phone, { country, ...(turnstileToken ? { turnstileToken } : {}) }),
    verify: (phone, code, country) => signInWithCode(phone, code, { country }),
    humanCheck: true,
  });

  const target = destinationAfterEntering(location.state);
  if (account) return <Navigate to={target} replace />;

  const submit = async () => {
    const answer = await door.submit();
    if (!answer) return;
    if (answer.outcome === "signed_in") navigate(target, { replace: true });
    // no account behind this number yet: the sign-up takes the proof and asks for the name
    else navigate("/signup", { replace: true, state: { proof: answer, from: target } });
  };

  const busy = door.busy !== null;
  const buttonLabel = door.step === "code" ? (busy ? copy.auth.loggingIn : copy.auth.login) : busy ? copy.auth.sendingCode : copy.auth.sendCode;

  return (
    <Screen direction="right" testId="login">
      <div className="pad pad-top" style={{ paddingBottom: 8 }}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <Press quiet className="chip" style={{ paddingLeft: 0 }} onClick={() => navigate("/welcome")} data-testid="login-back">
            ← {copy.back}
          </Press>
          <span className="kicker">{copy.program}</span>
        </div>
        <h1 className="serif" style={{ fontSize: 38, margin: "16px 0 0", lineHeight: 1 }}>{copy.auth.loginTitle}</h1>
        <div style={{ fontSize: 15, color: "var(--smoke)", marginTop: 8, lineHeight: 1.4 }}>{copy.auth.loginLead}</div>
      </div>

      <div className="scroll pad" style={{ paddingBottom: 150 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 8 }}>
          <PhoneCodeFields state={door} testId="login" onSubmit={() => void submit()} />
          <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.4 }}>{copy.auth.newPhoneNote}</div>
          <Press quiet className="chip" style={{ alignSelf: "flex-start", paddingLeft: 0, color: "var(--roast)" }} onClick={() => navigate("/signup")} data-testid="login-to-signup">
            {copy.auth.createAccount} →
          </Press>
        </div>
      </div>

      <div className="dock" style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: "12px 20px calc(var(--sab) + 16px)", background: "linear-gradient(180deg, rgba(255,255,255,0), #fff 40%)" }}>
        <Press className="ink-button" onClick={() => void submit()} disabled={busy} data-testid="login-submit">
          {buttonLabel}
        </Press>
      </div>
      {/* the house is answering: the logo, not a frozen form */}
      <AnimatePresence>{busy ? <BrandLoader label={copy.loading.signingIn} /> : null}</AnimatePresence>
    </Screen>
  );
}
