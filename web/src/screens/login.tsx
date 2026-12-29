import { AnimatePresence } from "motion/react";
import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";

import type { ContactKind, LoginWithCodeResponse } from "@/src/contract/api";

import { destinationAfterEntering } from "../core/forms";
import { useCopy } from "../i18n";
import { useAccount } from "../state/account";
import { BrandLoader } from "../ui/brand-loader";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { PhoneCodeFields, usePhoneCode } from "./phone-code";

const DOORS: ContactKind[] = ["phone", "email"];

/**
 * `/login` (21-Dec, Felipe; 29-Dec, Twilio Verify): the mobile and, once a code reached it, the
 * code. There is no password and no cedula to type. A number with an account comes in; a number
 * without one goes on to `/signup` with the proof that it just received a code. Since 29-Dec the
 * house may also open the email door: a code to an email the account verified comes in too, but
 * an email nobody verified creates nothing and the screen points back to the mobile. Too many
 * tries are answered with a kind "wait a little".
 */
export function LoginScreen() {
  const copy = useCopy();
  const navigate = useNavigate();
  const location = useLocation();
  const { account, requestCode, signInWithCode } = useAccount();
  /** The email the right code was typed for, that no account verified. */
  const [unknownEmail, setUnknownEmail] = useState<string | null>(null);
  const door = usePhoneCode<LoginWithCodeResponse>({
    request: (target, turnstileToken) => {
      setUnknownEmail(null);
      return requestCode(target, turnstileToken ? { turnstileToken } : {});
    },
    verify: (target, code) => signInWithCode(target, code),
    humanCheck: true,
    kinds: DOORS,
  });

  const target = destinationAfterEntering(location.state);
  if (account) return <Navigate to={target} replace />;

  const submit = async () => {
    const answer = await door.submit();
    if (!answer) return;
    if (answer.outcome === "signed_in") navigate(target, { replace: true });
    else if (answer.outcome === "unknown_email") {
      // the code was right, the email is nobody's: the account is created with the mobile
      setUnknownEmail(answer.email);
      door.changePhone();
    }
    // no account behind this number yet: the sign-up takes the proof and asks for the name
    else navigate("/signup", { replace: true, state: { proof: answer, from: target } });
  };

  const useMobile = () => {
    setUnknownEmail(null);
    door.setKind("phone");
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
        <div style={{ fontSize: 15, color: "var(--smoke)", marginTop: 8, lineHeight: 1.4 }}>{door.kind === "email" ? copy.auth.loginLeadEmail : copy.auth.loginLead}</div>
      </div>

      <div className="scroll pad" style={{ paddingBottom: 150 }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 8 }}>
          <PhoneCodeFields state={door} testId="login" onSubmit={() => void submit()} />
          {unknownEmail ? (
            <div role="alert" style={{ fontSize: 14, color: "var(--roast)", lineHeight: 1.4, margin: "0 4px" }} data-testid="login-unknown-email">
              {copy.auth.unknownEmail(unknownEmail)}{" "}
              <Press quiet type="button" className="chip" style={{ paddingLeft: 0, color: "var(--roast)" }} onClick={useMobile} data-testid="login-use-phone">
                {copy.auth.useMobileInstead} →
              </Press>
            </div>
          ) : null}
          <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.4 }}>{door.kind === "email" ? copy.auth.emailDoorNote : copy.auth.newPhoneNote}</div>
          <Press quiet className="chip" style={{ alignSelf: "flex-start", paddingLeft: 0, color: "var(--roast)" }} onClick={() => navigate("/signup")} data-testid="login-to-signup">
            {copy.auth.createAccount} →
          </Press>
        </div>
      </div>

      <div className="dock" style={{ padding: "12px 20px calc(var(--sab) + 16px)", background: "linear-gradient(180deg, rgba(255,255,255,0), #fff 40%)" }}>
        <Press className="ink-button" onClick={() => void submit()} disabled={busy} data-testid="login-submit">
          {buttonLabel}
        </Press>
      </div>
      {/* the house is answering: the logo, not a frozen form */}
      <AnimatePresence>{busy ? <BrandLoader label={copy.loading.signingIn} /> : null}</AnimatePresence>
    </Screen>
  );
}
