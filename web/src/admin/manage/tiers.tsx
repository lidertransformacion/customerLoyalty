import { useEffect, useState } from "react";

import type { AdminTierConfigResponse, TierPerkInput } from "@/src/contract/api";
import { TIER_PERK_BODY_MAX, TIER_PERK_ICONS, TIER_PERK_TITLE_MAX, TIER_PERKS_MAX, TIER_NOTE_MAX, type Tier, type TierPerkIcon } from "@/src/data/rules";

import { haptics } from "../../core/haptics";
import { staffErrorText } from "../../staff/i18n/es";
import { useStaff } from "../../staff/session";
import { useStaffNotice } from "../../staff/shell";
import { StaffField } from "../../staff/ui/field";
import { Glass } from "../../ui/glass";
import { PerkIcon } from "../../ui/perk-icon";
import { Press } from "../../ui/press";
import { TierCardFace } from "../../ui/tier-card";
import { checkTierDraft, draftFromConfig, tierIssuesFromServer, type TierDraft, type TierIssues, type TierLevelDraft } from "./core/tiers";
import { ChoicePills, ConfirmSheet, LoadView, ManageHeader, Tag, Toggle, useFormatDayTime, useLoad, useManageCopy } from "./ui";

/**
 * Gestión → Tarjetas (`/admin/gestion/tarjetas`, schema 7): what each card asks (visits AND spend,
 * and stores for Negra), its multiplier and its perks (with a «secreto» switch), saved as a new
 * version after a confirmation. The history of versions stays below.
 */

export function TiersScreen() {
  const copy = useManageCopy();
  const t = copy.tiers;
  const { api } = useStaff();
  const config = useLoad((signal) => api.call("tiers.config", { signal }));
  return (
    <section className="manage" data-testid="manage-tiers">
      <ManageHeader title={t.title} lead={t.lead} />
      <LoadView load={config.load} onRetry={config.reload} testId="tiers">
        {(data) => <TiersForm data={data} onSaved={(next) => config.set(() => next)} />}
      </LoadView>
    </section>
  );
}

function TiersForm({ data, onSaved }: { data: AdminTierConfigResponse; onSaved: (next: AdminTierConfigResponse) => void }) {
  const copy = useManageCopy();
  const t = copy.tiers;
  const { api } = useStaff();
  const notify = useStaffNotice();
  const formatDayTime = useFormatDayTime();
  const [draft, setDraft] = useState<TierDraft>(() => draftFromConfig(data.config));
  const [issues, setIssues] = useState<TierIssues>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(draftFromConfig(data.config));
    setIssues({});
  }, [data.config]);

  const issueText = (path: string): string | undefined => {
    const issue = issues[path];
    if (!issue) return undefined;
    if (issue === "not_increasing" && path.endsWith("minStores")) return t.issues.not_increasing_stores;
    return t.issues[issue as keyof typeof t.issues] ?? t.issues.invalid;
  };

  const forget = (...paths: string[]) =>
    setIssues((current) => {
      const next = { ...current };
      for (const path of paths) for (const key of Object.keys(next)) if (key === path || key.startsWith(`${path}.`)) delete next[key];
      return next;
    });

  const changeLevel = (tier: Tier, patch: Partial<TierLevelDraft>) => {
    setDraft((current) => ({ ...current, levels: current.levels.map((level) => (level.tier === tier ? { ...level, ...patch } : level)) }));
    forget(...Object.keys(patch).map((key) => `levels.${tier}.${key === "multiplier" ? "multiplierPermille" : key}`));
  };

  const changePerk = (tier: Tier, index: number, patch: Partial<TierPerkInput>) => {
    const level = draft.levels.find((item) => item.tier === tier);
    if (!level) return;
    changeLevel(tier, { perks: level.perks.map((perk, at) => (at === index ? { ...perk, ...patch } : perk)) });
    forget(`levels.${tier}.perks.${index}`);
  };

  const review = () => {
    setError(null);
    const checked = checkTierDraft(draft);
    if (!checked.ok) {
      haptics.warn();
      setIssues(checked.issues);
      return;
    }
    setConfirming(true);
  };

  const save = async () => {
    const checked = checkTierDraft(draft);
    if (!checked.ok) return;
    setBusy(true);
    const result = await api.call("tiers.setConfig", { body: checked.value });
    setBusy(false);
    if (result.ok) {
      setConfirming(false);
      onSaved(result.data);
      notify(t.saved(result.data.config.version));
      return;
    }
    haptics.warn();
    if (result.error.code === "conflict") setError(t.conflict);
    else if (result.error.fields) {
      setIssues(tierIssuesFromServer(result.error.fields));
      setConfirming(false);
    } else setError(staffErrorText(result.error));
  };

  const head = data.config;
  return (
    <div className="manage-tiers" data-testid="tiers-form">
      <Glass flat className="manage-card manage-tiers-head" data-testid="tiers-version">
        <div className="manage-card-top">
          <div className="grow">
            <div className="manage-card-name">{t.version(head.version)}</div>
            <div className="manage-card-sub">{t.savedBy(formatDayTime(head.createdAt), head.createdBy?.name ?? null)}</div>
            {head.note ? <div className="manage-card-sub">«{head.note}»</div> : null}
          </div>
          {head.proposal ? <Tag tone="warn" testId="tiers-proposal">{t.proposal}</Tag> : null}
        </div>
        {head.proposal ? <div className="manage-card-sub manage-tiers-proposal">{t.proposalNote}</div> : null}
        <div className="manage-tiers-rules">
          <StaffField label={t.windowDays} value={draft.windowDays} onChange={(windowDays) => (setDraft((d) => ({ ...d, windowDays })), forget("windowDays"))} testId="tiers-window" inputMode="numeric" maxLength={3} hint={t.windowHint} error={issueText("windowDays")} />
          <StaffField label={t.graceDays} value={draft.graceDays} onChange={(graceDays) => (setDraft((d) => ({ ...d, graceDays })), forget("graceDays"))} testId="tiers-grace" inputMode="numeric" maxLength={3} hint={t.graceHint} error={issueText("graceDays")} />
        </div>
      </Glass>

      <div className="manage-tiers-grid">
        {draft.levels.map((level) => {
          const cafe = level.tier === "cafe";
          const at = `levels.${level.tier}`;
          return (
            <Glass flat key={level.tier} className="manage-card manage-tier" data-testid={`tiers-level-${level.tier}`}>
              <div className="manage-tier-head">
                <div className="manage-tier-face">
                  <TierCardFace tier={level.tier} side="front" size="mini" seals={cafe ? 2 : level.tier === "plata" ? 5 : level.tier === "oro" ? 8 : 10} testId={`tiers-face-${level.tier}`} />
                </div>
                <div className="grow">
                  <div className="manage-card-name">{t.names[level.tier]}</div>
                  {cafe ? <div className="manage-card-sub">{t.cafeFixed}</div> : null}
                </div>
              </div>
              {cafe ? null : (
                <div className="manage-tier-fields">
                  <StaffField label={t.minVisits} value={level.minVisits} onChange={(minVisits) => changeLevel(level.tier, { minVisits })} testId={`tiers-${level.tier}-visits`} inputMode="numeric" maxLength={4} error={issueText(`${at}.minVisits`)} />
                  <StaffField label={t.minSpend} value={level.minSpendCop} onChange={(minSpendCop) => changeLevel(level.tier, { minSpendCop })} testId={`tiers-${level.tier}-spend`} inputMode="numeric" maxLength={14} error={issueText(`${at}.minSpendCop`)} />
                  <StaffField label={t.minStores} value={level.minStores} onChange={(minStores) => changeLevel(level.tier, { minStores })} testId={`tiers-${level.tier}-stores`} inputMode="numeric" maxLength={2} error={issueText(`${at}.minStores`)} />
                  <StaffField label={t.multiplier} value={level.multiplier} onChange={(multiplier) => changeLevel(level.tier, { multiplier })} testId={`tiers-${level.tier}-multiplier`} inputMode="decimal" maxLength={5} error={issueText(`${at}.multiplierPermille`)} />
                </div>
              )}
              {cafe ? null : (
                <div className="manage-tier-perks">
                  <div className="manage-group-title">{t.perks}</div>
                  {level.perks.map((perk, index) => (
                    <div key={index} className="manage-tier-perk" data-secret={perk.secret ? "1" : "0"} data-testid={`tiers-${level.tier}-perk-${index}`}>
                      <div className="manage-tier-perk-top">
                        <PerkIcon icon={perk.icon} />
                        <ChoicePills<TierPerkIcon>
                          label={t.perkIcon}
                          options={TIER_PERK_ICONS.map((icon) => ({ value: icon, label: t.icons[icon] }))}
                          value={perk.icon}
                          onChange={(icon) => changePerk(level.tier, index, { icon })}
                          testId={`tiers-${level.tier}-perk-${index}-icon`}
                        />
                      </div>
                      <StaffField label={t.perkTitle} value={perk.title} onChange={(title) => changePerk(level.tier, index, { title })} testId={`tiers-${level.tier}-perk-${index}-title`} maxLength={TIER_PERK_TITLE_MAX} error={issueText(`${at}.perks.${index}.title`)} />
                      <StaffField label={t.perkBody} value={perk.body} onChange={(body) => changePerk(level.tier, index, { body })} testId={`tiers-${level.tier}-perk-${index}-body`} maxLength={TIER_PERK_BODY_MAX} error={issueText(`${at}.perks.${index}.body`)} />
                      <div className="manage-tier-perk-foot">
                        <div className="grow">
                          <Toggle label={t.perkSecret} hint={perk.secret ? t.perkSecretHint : undefined} checked={perk.secret} onChange={(secret) => changePerk(level.tier, index, { secret, ...(secret ? { icon: "surprise" as const } : {}) })} testId={`tiers-${level.tier}-perk-${index}-secret`} />
                        </div>
                        <Press type="button" quiet className="manage-small-button" onClick={() => changeLevel(level.tier, { perks: level.perks.filter((_, at2) => at2 !== index) })} data-testid={`tiers-${level.tier}-perk-${index}-remove`}>
                          {t.removePerk}
                        </Press>
                      </div>
                    </div>
                  ))}
                  {level.perks.length < TIER_PERKS_MAX ? (
                    <Press type="button" quiet className="manage-small-button manage-tier-add" onClick={() => changeLevel(level.tier, { perks: [...level.perks, { icon: "coffee", title: "", body: "", secret: false }] })} data-testid={`tiers-${level.tier}-add-perk`}>
                      + {t.addPerk}
                    </Press>
                  ) : null}
                  <div className="staff-hint">{t.perksNote}</div>
                </div>
              )}
            </Glass>
          );
        })}
      </div>

      <Glass flat className="manage-card manage-tiers-save" data-testid="tiers-save-card">
        <StaffField label={t.note} value={draft.note} onChange={(note) => (setDraft((d) => ({ ...d, note })), forget("note"))} testId="tiers-note" maxLength={TIER_NOTE_MAX} hint={t.noteHint} error={issueText("note")} />
        <Toggle label={t.keepProposal} checked={draft.proposal} onChange={(proposal) => setDraft((d) => ({ ...d, proposal }))} testId="tiers-keep-proposal" />
        <div className="manage-actions">
          <Press type="button" className="ink-button" onClick={review} data-testid="tiers-save">
            {t.save}
          </Press>
        </div>
      </Glass>

      <Glass flat className="manage-card" data-testid="tiers-history">
        <div className="manage-card-name">{t.history}</div>
        {data.versions.length <= 1 ? <div className="manage-card-sub">{t.historyEmpty}</div> : null}
        {data.versions.map((row) => (
          <div key={row.version} className="manage-card-line manage-tiers-history-row" data-testid={`tiers-history-${row.version}`}>
            <strong>{t.version(row.version)}</strong> · {t.savedBy(formatDayTime(row.createdAt), row.createdBy?.name ?? null)}
            {row.note ? ` · «${row.note}»` : ""}
            {row.proposal ? <Tag tone="warn">{t.proposal}</Tag> : null}
          </div>
        ))}
      </Glass>

      <ConfirmSheet
        open={confirming}
        onClose={() => setConfirming(false)}
        kicker={t.title}
        title={t.confirm.title(head.version + 1)}
        body={t.confirm.body}
        confirmLabel={t.confirm.confirm}
        onConfirm={() => void save()}
        busy={busy}
        error={error}
        testId="tiers-confirm"
      />
    </div>
  );
}
