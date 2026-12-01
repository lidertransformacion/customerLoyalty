import { useEffect, useState } from "react";

import { haptics } from "../core/haptics";
import {
  birthYears,
  canSave,
  DECLINE,
  draftFrom,
  GENDER_CHOICES,
  hasAnswers,
  PREFER_NOT,
  requestFrom,
  type GenderChoice,
  type ProfileDraft,
} from "../core/profile-details";
import { useCopy } from "../i18n";
import { useAccount } from "../state/account";
import { useConfig } from "../state/config";
import { Check } from "../ui/check";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";

type Props = { open: boolean; onClose: () => void };

/**
 * "Sobre ti (opcional)": gender and birth year, the same sheet from Home and from Settings.
 * Every question has "Prefiero no decirlo", the box is unticked until the member ticks it, and
 * nothing is sent until "Guardar". The answers are never tracked or kept on the phone.
 */
export function ProfileDetailsSheet({ open, onClose }: Props) {
  const copy = useCopy();
  const config = useConfig();
  const { account, setProfileDetails } = useAccount();
  const stored = account?.profileDetails ?? null;
  const [draft, setDraft] = useState<ProfileDraft>(() => draftFrom(stored, config.policy?.version ?? null));
  const [sending, setSending] = useState<"save" | "decline" | null>(null);
  const thisYear = new Date().getFullYear();

  // every time it opens it starts from what the server holds
  useEffect(() => {
    if (!open) return;
    setDraft(draftFrom(stored, config.policy?.version ?? null));
    setSending(null);
    // only on opening: what the member is choosing is not reset under their thumb
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!account) return null;

  const genderLabel = (choice: GenderChoice) => (choice === PREFER_NOT ? copy.profileDetails.preferNot : copy.profileDetails.genders[choice]);
  const request = requestFrom(draft, stored, thisYear);

  const save = async () => {
    if (sending || !request) return;
    setSending("save");
    const done = await setProfileDetails(request);
    setSending(null);
    if (done) onClose();
    else haptics.warn();
  };

  const decline = async () => {
    if (sending) return;
    setSending("decline");
    const done = await setProfileDetails(DECLINE);
    setSending(null);
    if (done) onClose();
  };

  return (
    <Sheet open={open} onClose={onClose} title={copy.profileDetails.title}>
      <div data-testid="profile-sheet">
        <div style={{ fontWeight: 500, fontSize: 15, marginTop: 2 }} id="profile-gender-question">{copy.profileDetails.genderQuestion}</div>
        <div role="radiogroup" aria-labelledby="profile-gender-question" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
          {GENDER_CHOICES.map((choice) => {
            const chosen = draft.gender === choice;
            return (
              <Press
                key={choice}
                type="button"
                role="radio"
                aria-checked={chosen}
                className={chosen ? "chip active" : "chip"}
                style={chosen ? undefined : { background: "var(--cream)" }}
                onClick={() => setDraft((current) => ({ ...current, gender: choice }))}
                data-testid={`profile-gender-${choice}`}
              >
                {genderLabel(choice)}
              </Press>
            );
          })}
        </div>

        <Glass flat className="glass-field" style={{ borderRadius: 18, background: "rgba(246,241,234,0.7)", marginTop: 18 }}>
          <label htmlFor="profile-year">{copy.profileDetails.birthYear}</label>
          <select
            id="profile-year"
            value={draft.birthYear === null ? "" : String(draft.birthYear)}
            onChange={(event) => {
              const value = event.target.value;
              setDraft((current) => ({ ...current, birthYear: value === PREFER_NOT ? PREFER_NOT : value === "" ? null : Number(value) }));
            }}
            data-testid="profile-year"
            style={{ fontSize: 18, padding: "2px 0", width: "100%", background: "transparent", border: 0, color: "var(--ink)", fontFamily: "inherit" }}
          >
            <option value="" disabled hidden>
              {copy.profileDetails.chooseYear}
            </option>
            <option value={PREFER_NOT}>{copy.profileDetails.preferNot}</option>
            {birthYears(thisYear).map((year) => (
              <option key={year} value={String(year)}>
                {year}
              </option>
            ))}
          </select>
        </Glass>

        <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.45, marginTop: 16 }} data-testid="profile-purpose">{copy.profileDetails.purpose}</div>

        <div style={{ marginTop: 6 }}>
          <Check
            label={copy.profileDetails.consent}
            checked={draft.consent}
            onChange={(value) => setDraft((current) => ({ ...current, consent: value }))}
            testId="profile-consent"
            {...(config.policy ? { links: [{ href: config.policy.dataPolicyUrl, label: copy.profileDetails.policyLink, testId: "profile-policy-link" }] } : {})}
          />
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
          <Press className="ink-button" onClick={() => void save()} disabled={sending !== null || !canSave(draft) || !request} data-testid="profile-save">
            {sending === "save" ? copy.profileDetails.saving : copy.profileDetails.save}
          </Press>
          {/* with answers already given, "Prefiero no decirlo" is chosen per question, and "Borrar" lives in Settings */}
          {hasAnswers(stored) ? null : (
            <Press quiet onClick={() => void decline()} disabled={sending !== null} style={{ color: "var(--roast)", fontSize: 14, fontWeight: 500, minHeight: 40 }} data-testid="profile-decline">
              {copy.profileDetails.preferNot}
            </Press>
          )}
        </div>
      </div>
    </Sheet>
  );
}
