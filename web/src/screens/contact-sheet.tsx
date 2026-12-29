import { useEffect, useState } from "react";

import type { ContactKind, ContactView } from "@/src/contract/api";
import { LOGIN_CODE_LENGTH } from "@/src/data/rules";

import { errorText } from "../core/api";
import { cleanCode, codeProblem, contactProblem } from "../core/forms";
import { haptics } from "../core/haptics";
import { useCopy } from "../i18n";
import { useAccount } from "../state/account";
import { Field } from "../ui/field";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";
import { problemText } from "./form-text";
import { PhoneCodeFields, usePhoneCode } from "./phone-code";

type Props = {
  open: boolean;
  onClose: () => void;
  /** Only this one (from Settings). Without it the sheet offers the email, as after signing up: the mobile is already the door. */
  only?: ContactKind;
  /** From Settings: the one already saved, shown masked, with a way to take it off (never the phone). */
  current?: ContactView | null;
  onRemove?: (id: string) => Promise<void>;
  /** The id being removed, while the house answers. */
  removing?: string | null;
};

/** The code sent to the CURRENT mobile, while an old session proves itself (`403 reauth_required`). */
type Confirming = { sentTo: string; resendAt: number };

/**
 * The email: typed and saved, nothing is sent to it. The mobile (29-Dec): a new number gets a
 * code from Twilio Verify and is saved only once the code is right; the old one leaves with it.
 * A session that was not opened a moment ago first confirms the CURRENT number with a code
 * (`reauth_required`): a phone left open somewhere cannot hand the account to another number.
 * The full value never comes back from the server (the app only ever shows it masked).
 */
export function ContactSheet({ open, onClose, only, current, onRemove, removing }: Props) {
  const copy = useCopy();
  const { addContact, requestPhoneCode, requestReauthCode, reauth, say } = useAccount();
  const kind: ContactKind = only ?? "email";
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [confirmCode, setConfirmCode] = useState("");
  const [confirmError, setConfirmError] = useState<string | undefined>(undefined);
  const [confirmBusy, setConfirmBusy] = useState<"sending" | "checking" | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const askConfirmCode = async () => {
    if (confirmBusy) return;
    setConfirmBusy("sending");
    setConfirmError(undefined);
    const result = await requestReauthCode();
    setConfirmBusy(null);
    if (!result.ok) {
      haptics.warn();
      if (result.error.code === "rate_limited" && result.error.details.otpLimit === "resend" && result.error.retryAfter) {
        // the previous code is still good: keep the step, show when another may go out
        setConfirming((previous) => previous ?? { sentTo: current?.masked ?? "", resendAt: Date.now() + (result.error.retryAfter ?? 0) * 1000 });
        return;
      }
      say(errorText(copy.errors, result.error), "warn");
      return;
    }
    setConfirmCode("");
    setConfirming({ sentTo: result.data.sentTo, resendAt: Date.now() + Math.max(0, result.data.resendAfter) * 1000 });
  };

  const door = usePhoneCode<void>({
    request: async (phone, country) => {
      const result = await requestPhoneCode(phone, { country });
      // an old session: first the code to the number on file, then back here
      if (!result.ok && result.error.code === "reauth_required") void askConfirmCode();
      return result;
    },
    verify: async (phone, code) => {
      const result = await addContact({ kind: "phone", value: phone, code });
      return result.ok ? { ok: true, data: undefined } : result;
    },
    humanCheck: false,
  });

  useEffect(() => {
    if (!open) return;
    setEmail("");
    setEmailError(undefined);
    setConfirming(null);
    setConfirmCode("");
    setConfirmError(undefined);
    door.changePhone();
    door.setPhone("");
    // the fields start empty each time the sheet opens (`door`'s setters are stable)
  }, [open]);

  // the countdown under "send another" while confirming the current number
  useEffect(() => {
    if (!confirming) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [confirming]);
  const secondsToResend = confirming ? Math.max(0, Math.ceil((confirming.resendAt - now) / 1000)) : 0;

  const confirm = async () => {
    if (confirmBusy) return;
    if (codeProblem(confirmCode)) {
      setConfirmError(copy.auth.fields.loginCode);
      haptics.warn();
      return;
    }
    setConfirmBusy("checking");
    setConfirmError(undefined);
    const result = await reauth(confirmCode);
    setConfirmBusy(null);
    if (!result.ok) {
      haptics.warn();
      if (result.error.code === "login_code_invalid") setConfirmError(copy.errors.loginCodeInvalid);
      else if (result.error.code === "login_code_expired") {
        setConfirmCode("");
        setConfirmError(copy.errors.loginCodeExpired);
      } else setConfirmError(errorText(copy.errors, result.error));
      return;
    }
    haptics.success();
    setConfirming(null);
    setConfirmCode("");
    say(copy.recovery.confirmed);
    // fresh again: the code to the new number goes out now
    door.setPhone(door.phone);
    await door.askCode();
  };

  const saveEmail = async () => {
    if (saving) return;
    const problem = contactProblem("email", email.trim());
    if (problem) {
      setEmailError(problemText(copy, "email", problem));
      haptics.warn();
      return;
    }
    setSaving(true);
    const result = await addContact({ kind: "email", value: email.trim() });
    setSaving(false);
    if (!result.ok) {
      haptics.warn();
      if (result.error.code === "validation_failed") setEmailError(problemText(copy, "email", "invalid"));
      else say(errorText(copy.errors, result.error), "warn");
      return;
    }
    say(copy.recovery.saved);
    onClose();
  };

  const savePhone = async () => {
    if (confirming) {
      await confirm();
      return;
    }
    if (door.step === "phone") {
      await door.askCode();
      return;
    }
    const done = await door.check();
    if (done === null) return;
    say(copy.recovery.phoneSaved);
    onClose();
  };

  const busy = saving || door.busy !== null || confirmBusy !== null;
  const phoneLabel = confirming
    ? confirmBusy === "checking"
      ? copy.recovery.confirming
      : copy.recovery.confirm
    : door.step === "code"
      ? door.busy
        ? copy.auth.checkingCode
        : copy.recovery.save
      : door.busy || confirmBusy === "sending"
        ? copy.auth.sendingCode
        : copy.auth.sendCode;
  const canSave = kind === "phone" ? (confirming ? confirmCode.length === LOGIN_CODE_LENGTH : door.phone.trim() !== "") : email.trim() !== "";

  // From Settings it is one contact, so the sheet says which one and what is saved now.
  const single = only ? (only === "phone" ? copy.recovery.sheetPhone : copy.recovery.sheetEmail) : null;

  return (
    <Sheet open={open} onClose={onClose} kicker={single ? copy.recovery.sectionTitle : copy.recovery.kicker} title={confirming ? copy.recovery.confirmTitle : (single ?? copy.recovery.title)}>
      <div data-testid="contact-sheet">
        {confirming ? (
          <div style={{ fontSize: 14, color: "var(--smoke)", lineHeight: 1.45 }} data-testid="contact-confirm-lead">
            {confirming.sentTo ? copy.recovery.confirmLead(confirming.sentTo) : copy.recovery.confirmSending}
          </div>
        ) : (
          <div style={{ fontSize: 14, color: "var(--smoke)", lineHeight: 1.45 }}>{single ? (only === "phone" ? copy.recovery.phoneNote : copy.recovery.sectionNote) : copy.recovery.lead}</div>
        )}
        {only && current && !confirming ? (
          <Glass flat className="settings-group" style={{ marginTop: 14 }}>
            <div className="settings-row plain" style={{ paddingLeft: 18 }} data-testid={`contact-row-${only}`}>
              <span className="grow">
                <span style={{ display: "block", fontSize: 12.5, color: "var(--smoke)" }}>{copy.settings.current}</span>
                <span style={{ display: "block", fontSize: 15.5, fontWeight: 500, marginTop: 1, overflow: "hidden", textOverflow: "ellipsis" }}>{current.masked}</span>
              </span>
              {onRemove && only !== "phone" ? (
                <Press
                  quiet
                  className="chip"
                  style={{ color: "var(--roast)", minHeight: 40, background: "rgba(122,67,40,0.08)" }}
                  disabled={removing === current.id}
                  onClick={() => void onRemove(current.id).then(onClose)}
                  data-testid={`contact-remove-${only}`}
                >
                  {copy.recovery.remove}
                </Press>
              ) : null}
            </div>
          </Glass>
        ) : null}
        <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 14 }}>
          {kind === "phone" && confirming ? (
            <>
              <Field
                label={copy.auth.loginCode}
                hint={copy.auth.loginCodeHint}
                value={confirmCode}
                error={confirmError}
                onChange={(value) => {
                  setConfirmCode(cleanCode(value));
                  setConfirmError(undefined);
                }}
                onEnter={() => void confirm()}
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                maxLength={LOGIN_CODE_LENGTH}
                disabled={confirmBusy !== null}
                plain
                testId="contact-confirm-code"
              />
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <Press
                  quiet
                  type="button"
                  className="chip"
                  style={{ background: "var(--cream)" }}
                  onClick={() => void askConfirmCode()}
                  disabled={confirmBusy !== null || secondsToResend > 0}
                  aria-disabled={secondsToResend > 0}
                  data-testid="contact-confirm-resend"
                >
                  {secondsToResend > 0 ? copy.auth.resendIn(secondsToResend) : copy.auth.resendCode}
                </Press>
              </div>
            </>
          ) : kind === "phone" ? (
            <PhoneCodeFields state={door} testId="contact" phoneHint={copy.recovery.phoneHint} onSubmit={() => void savePhone()} />
          ) : (
            <Field
              label={copy.recovery.email}
              value={email}
              error={emailError}
              onChange={(value) => {
                setEmail(value);
                setEmailError(undefined);
              }}
              onEnter={() => void saveEmail()}
              type="email"
              inputMode="email"
              autoComplete="email"
              maxLength={254}
              plain
              testId="contact-email"
            />
          )}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
          <Press className="ink-button" onClick={() => void (kind === "phone" ? savePhone() : saveEmail())} disabled={busy || !canSave} data-testid="contact-save">
            {kind === "phone" ? phoneLabel : saving ? copy.recovery.saving : copy.recovery.save}
          </Press>
          <Press className="ghost-button" onClick={onClose} data-testid="contact-skip">
            {copy.recovery.skip}
          </Press>
        </div>
      </div>
    </Sheet>
  );
}
