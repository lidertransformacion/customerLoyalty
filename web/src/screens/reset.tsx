import { useState } from "react";
import { Navigate, useNavigate } from "react-router";

import { PASSWORD_MIN_LENGTH } from "@/src/data/rules";

import { errorText } from "../core/api";
import { cedulaProblem, cleanResetCode, fieldOfFailure, passwordProblem, resetCodeProblem, RESET_CODE_LENGTH } from "../core/forms";
import { haptics } from "../core/haptics";
import { useCopy } from "../i18n";
import { useAccount } from "../state/account";
import { Field, PasswordField } from "../ui/field";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { problemText } from "./form-text";

type Errors = { cedula?: string; code?: string; newPassword?: string; form?: string };

/**
 * `/reset`: the cedula, the one-time code the lead read out at the counter, and a new password.
 * A right code signs the person in. Redemptions then rest for a day, and the app says so.
 */
export function ResetScreen() {
  const copy = useCopy();
  const navigate = useNavigate();
  const { account, resetPassword } = useAccount();
  const [cedula, setCedula] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [sending, setSending] = useState(false);

  if (account) return <Navigate to="/home" replace />;

  const submit = async () => {
    if (sending) return;
    const found: Errors = {
      cedula: problemText(copy, "cedula", cedulaProblem(cedula) ?? undefined),
      code: problemText(copy, "code", resetCodeProblem(code) ?? undefined),
      newPassword: problemText(copy, "newPassword", passwordProblem(password, cedula) ?? undefined),
    };
    if (found.cedula || found.code || found.newPassword) {
      setErrors(found);
      haptics.warn();
      return;
    }
    setErrors({});
    setSending(true);
    const result = await resetPassword(cedula, cleanResetCode(code), password);
    setSending(false);
    if (result.ok) {
      navigate("/home", { replace: true });
      return;
    }
    haptics.warn();
    const error = result.error;
    const onFields = fieldOfFailure(error, ["cedula", "code", "newPassword"]);
    if (Object.keys(onFields).length > 0) {
      setErrors({
        cedula: problemText(copy, "cedula", onFields.cedula),
        code: problemText(copy, "code", onFields.code),
        newPassword: problemText(copy, "newPassword", onFields.newPassword),
      });
      return;
    }
    if (error.code === "reset_code_invalid") {
      setErrors({ code: copy.errors.resetCodeInvalid });
      return;
    }
    setErrors({ form: errorText(copy.errors, error) });
  };

  return (
    <Screen direction="right" testId="reset">
      <div className="pad pad-top" style={{ paddingBottom: 8 }}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <Press quiet className="chip" style={{ paddingLeft: 0 }} onClick={() => navigate("/login")} data-testid="reset-back">
            ← {copy.back}
          </Press>
          <span className="kicker">{copy.program}</span>
        </div>
        <h1 className="serif" style={{ fontSize: 38, margin: "16px 0 0", lineHeight: 1 }}>{copy.auth.resetTitle}</h1>
        <div style={{ fontSize: 15, color: "var(--smoke)", marginTop: 8, lineHeight: 1.4 }}>{copy.auth.resetLead}</div>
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
            testId="reset-cedula"
          />
          <Field
            label={copy.auth.code}
            hint={copy.auth.codeHint}
            value={code}
            error={errors.code}
            onChange={(value) => {
              setCode(value.toUpperCase());
              setErrors({});
            }}
            autoComplete="one-time-code"
            maxLength={RESET_CODE_LENGTH + 4}
            plain
            testId="reset-code"
          />
          <PasswordField
            label={copy.auth.newPassword}
            hint={copy.auth.passwordRules(PASSWORD_MIN_LENGTH)}
            value={password}
            error={errors.newPassword}
            onChange={(value) => {
              setPassword(value);
              setErrors({});
            }}
            onEnter={() => void submit()}
            autoComplete="new-password"
            showLabel={copy.auth.show}
            hideLabel={copy.auth.hide}
            testId="reset-password"
          />
          {errors.form ? (
            <div role="alert" style={{ fontSize: 14, color: "var(--roast)", lineHeight: 1.4, margin: "0 4px" }} data-testid="reset-error">
              {errors.form}
            </div>
          ) : null}
          <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.4 }}>{copy.auth.forgotHint}</div>
        </div>
      </div>

      <div className="dock" style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: "12px 20px calc(var(--sab) + 16px)", background: "linear-gradient(180deg, rgba(255,255,255,0), #fff 40%)" }}>
        <Press className="ink-button" onClick={() => void submit()} disabled={sending} data-testid="reset-submit">
          {sending ? copy.auth.resetting : copy.auth.resetSubmit}
        </Press>
      </div>
    </Screen>
  );
}
