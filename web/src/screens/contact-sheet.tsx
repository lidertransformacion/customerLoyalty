import { useEffect, useState } from "react";

import type { ContactKind, ContactView } from "@/src/contract/api";

import { errorText } from "../core/api";
import { contactProblem } from "../core/forms";
import { haptics } from "../core/haptics";
import { useCopy, useLocale } from "../i18n";
import { useAccount } from "../state/account";
import { Field } from "../ui/field";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";
import { problemText } from "./form-text";

type Props = {
  open: boolean;
  onClose: () => void;
  /** Only this one (from Settings). Without it the sheet offers both, as after signing up. */
  only?: ContactKind;
  /** From Settings: the one already saved, shown masked, with a way to take it off. */
  current?: ContactView | null;
  onRemove?: (id: string) => Promise<void>;
  /** The id being removed, while the house answers. */
  removing?: string | null;
};

/**
 * "Leave your mobile or your email so we can help you get your account back."
 * Gentle and skippable: nothing is sent to that number or address, and the full value never
 * comes back from the server (the app only ever shows it masked).
 */
export function ContactSheet({ open, onClose, only, current, onRemove, removing }: Props) {
  const copy = useCopy();
  const { market } = useLocale();
  const { addContact, say } = useAccount();
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [errors, setErrors] = useState<{ phone?: string; email?: string }>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPhone("");
    setEmail("");
    setErrors({});
  }, [open]);

  const wants: ContactKind[] = only ? [only] : ["phone", "email"];
  const typed = (kind: ContactKind) => (kind === "phone" ? phone : email).trim();
  const filled = wants.filter((kind) => typed(kind) !== "");

  const save = async () => {
    if (saving || filled.length === 0) return;
    const found: { phone?: string; email?: string } = {};
    for (const kind of filled) {
      const problem = contactProblem(kind, typed(kind));
      if (problem) found[kind] = problemText(copy, kind, problem);
    }
    if (found.phone || found.email) {
      setErrors(found);
      haptics.warn();
      return;
    }
    setSaving(true);
    for (const kind of filled) {
      const result = await addContact(kind, typed(kind));
      if (!result.ok) {
        setSaving(false);
        haptics.warn();
        if (result.error.code === "validation_failed") setErrors({ [kind]: problemText(copy, kind, "invalid") });
        else say(errorText(copy.errors, result.error), "warn");
        return;
      }
    }
    setSaving(false);
    say(copy.recovery.saved);
    onClose();
  };

  // From Settings it is one contact, so the sheet says which one and what is saved now.
  const single = only ? (only === "phone" ? copy.recovery.sheetPhone : copy.recovery.sheetEmail) : null;

  return (
    <Sheet open={open} onClose={onClose} kicker={single ? copy.recovery.sectionTitle : copy.recovery.kicker} title={single ?? copy.recovery.title}>
      <div data-testid="contact-sheet">
        <div style={{ fontSize: 14, color: "var(--smoke)", lineHeight: 1.45 }}>{single ? copy.recovery.sectionNote : copy.recovery.lead}</div>
        {only && current ? (
          <Glass flat className="settings-group" style={{ marginTop: 14 }}>
            <div className="settings-row plain" style={{ paddingLeft: 18 }} data-testid={`contact-row-${only}`}>
              <span className="grow">
                <span style={{ display: "block", fontSize: 12.5, color: "var(--smoke)" }}>{copy.settings.current}</span>
                <span style={{ display: "block", fontSize: 15.5, fontWeight: 500, marginTop: 1, overflow: "hidden", textOverflow: "ellipsis" }}>{current.masked}</span>
              </span>
              {onRemove ? (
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
          {wants.includes("phone") ? (
            <Field
              label={copy.legal.phoneFor(market.phonePrefix)}
              value={phone}
              error={errors.phone}
              onChange={(value) => {
                setPhone(value);
                setErrors({});
              }}
              type="tel"
              inputMode="tel"
              autoComplete="tel-national"
              maxLength={20}
              plain
              testId="contact-phone"
            />
          ) : null}
          {wants.includes("email") ? (
            <Field
              label={copy.recovery.email}
              value={email}
              error={errors.email}
              onChange={(value) => {
                setEmail(value);
                setErrors({});
              }}
              type="email"
              inputMode="email"
              autoComplete="email"
              maxLength={254}
              plain
              testId="contact-email"
            />
          ) : null}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
          <Press className="ink-button" onClick={() => void save()} disabled={saving || filled.length === 0} data-testid="contact-save">
            {saving ? copy.recovery.saving : copy.recovery.save}
          </Press>
          <Press className="ghost-button" onClick={onClose} data-testid="contact-skip">
            {copy.recovery.skip}
          </Press>
        </div>
      </div>
    </Sheet>
  );
}
