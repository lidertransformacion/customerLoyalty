import { AnimatePresence } from "motion/react";
import { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";

import { errorText } from "../core/api";
import { cedulaProblem, destinationAfterEntering, typedPasswordProblem } from "../core/forms";
import { haptics } from "../core/haptics";
import { useCopy } from "../i18n";
import { useAccount } from "../state/account";
import { Field, PasswordField } from "../ui/field";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { BrandLoader } from "../ui/brand-loader";
import { Screen } from "../ui/screen";
import { problemText } from "./form-text";

/** `/login`: the cedula and the password. Too many tries are answered with a kind "wait a little". */
export function LoginScreen() {
  const copy = useCopy();
  const navigate = useNavigate();
  const location = useLocation();
  const { account, signIn } = useAccount();
  const [cedula, setCedula] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<{ cedula?: string; password?: string; form?: string }>({});
  const [sending, setSending] = useState(false);

  const target = destinationAfterEntering(location.state);
  if (account) return <Navigate to={target} replace />;

  const submit = async () => {
    if (sending) return;
    const found = {
      cedula: problemText(copy, "cedula", cedulaProblem(cedula) ?? undefined),
      password: problemText(copy, "password", typedPasswordProblem(password) ?? undefined),
    };
    if (found.cedula || found.password) {
      setErrors(found);
      haptics.warn();
      return;
    }
    setErrors({});
    setSending(true);
    const result = await signIn(cedula, password);
    setSending(false);
    if (result.ok) {
      navigate(target, { replace: true });
      return;
    }
    haptics.warn();
    const error = result.error;
    if (error.code === "validation_failed" && error.fields.cedula) {
      setErrors({ cedula: copy.auth.fields.cedula });
      return;
    }
    // one sentence for a wrong cedula and a wrong password: the server does not say which, and neither does the app
    setErrors({ form: errorText(copy.errors, error) });
  };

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
          <Field
            label={copy.auth.cedula}
            value={cedula}
            error={errors.cedula}
            onChange={(value) => {
              setCedula(value);
              setErrors({});
            }}
            inputMode="numeric"
            autoComplete="username"
            maxLength={20}
            plain
            testId="login-cedula"
          />
          <PasswordField
            label={copy.auth.password}
            value={password}
            error={errors.password}
            onChange={(value) => {
              setPassword(value);
              setErrors({});
            }}
            onEnter={() => void submit()}
            autoComplete="current-password"
            showLabel={copy.auth.show}
            hideLabel={copy.auth.hide}
            testId="login-password"
          />
          {errors.form ? (
            <div role="alert" style={{ fontSize: 14, color: "var(--roast)", lineHeight: 1.4, margin: "0 4px" }} data-testid="login-error">
              {errors.form}
            </div>
          ) : null}

          <Glass flat style={{ padding: 16, background: "var(--cream)", marginTop: 8 }}>
            <div style={{ fontWeight: 500, fontSize: 15 }}>{copy.auth.forgot}</div>
            <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 4, lineHeight: 1.4 }}>{copy.auth.forgotHint}</div>
            <Press quiet className="chip" style={{ marginTop: 10, background: "#fff" }} onClick={() => navigate("/reset")} data-testid="login-to-reset">
              {copy.auth.haveCode} →
            </Press>
          </Glass>

          <Press quiet className="chip" style={{ alignSelf: "flex-start", paddingLeft: 0, color: "var(--roast)" }} onClick={() => navigate("/signup")} data-testid="login-to-signup">
            {copy.auth.createAccount} →
          </Press>
        </div>
      </div>

      <div className="dock" style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: "12px 20px calc(var(--sab) + 16px)", background: "linear-gradient(180deg, rgba(255,255,255,0), #fff 40%)" }}>
        <Press className="ink-button" onClick={() => void submit()} disabled={sending} data-testid="login-submit">
          {sending ? copy.auth.loggingIn : copy.auth.login}
        </Press>
      </div>
      {/* the house is answering: the logo, not a frozen form */}
      <AnimatePresence>{sending ? <BrandLoader label={copy.loading.signingIn} /> : null}</AnimatePresence>
    </Screen>
  );
}
