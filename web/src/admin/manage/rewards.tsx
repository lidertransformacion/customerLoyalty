import { useEffect, useState } from "react";

import type { RewardValueRow } from "@/src/contract/api";
import { formatInteger, pesos } from "@/src/format";

import { haptics } from "../../core/haptics";
import { staffErrorText } from "../../staff/i18n/es";
import { useStaff } from "../../staff/session";
import { useStaffNotice } from "../../staff/shell";
import { StaffField } from "../../staff/ui/field";
import { Glass } from "../../ui/glass";
import { hasIssues, issuesFromServer, type Issues } from "./core/forms";
import { checkReward, draftFromReward, pesosPerCereza, REWARD_FIELD_PATHS, sortRewards, type RewardDraft, type RewardField } from "./core/rewards";
import { Empty, FormSheet, LoadView, ManageHeader, RowAction, Tag, useFormatDayTime, useIssueText, useLoad, useManageCopy } from "./ui";

/** Premios: menu price and cost of each reward, with a reason; "provisional" until saved once. */

export function RewardsScreen() {
  const copy = useManageCopy();
  const t = copy.rewards;
  const { api } = useStaff();
  const notify = useStaffNotice();
  const formatDayTime = useFormatDayTime();
  const rewards = useLoad((signal) => api.call("admin.listRewardValues", { signal }));
  const [editing, setEditing] = useState<RewardValueRow | null>(null);

  return (
    <section className="manage" data-testid="manage-rewards">
      <ManageHeader title={t.title} lead={t.lead} />

      <LoadView load={rewards.load} onRetry={rewards.reload} testId="rewards">
        {(data) =>
          data.items.length === 0 ? (
            <Empty testId="rewards-empty">{t.empty}</Empty>
          ) : (
            <div className="manage-list" data-testid="rewards-list">
              {sortRewards(data.items).map((row) => (
                <Glass flat key={row.rewardId} className="manage-card" data-testid={`reward-row-${row.rewardId}`}>
                  <div className="manage-card-top">
                    <div className="grow">
                      <div className="manage-card-name">{t.names[row.rewardId] ?? row.rewardId}</div>
                      <div className="manage-card-sub">{t.points(formatInteger(row.points))}</div>
                    </div>
                    {row.provisional ? <Tag tone="warn" testId={`reward-provisional-${row.rewardId}`}>{t.provisional}</Tag> : null}
                  </div>
                  <div className="manage-money">
                    <div>
                      <div className="manage-stat-label">{t.menuPrice}</div>
                      <div className="manage-money-value">{pesos(row.menuPriceCop)}</div>
                    </div>
                    <div>
                      <div className="manage-stat-label">{t.cost}</div>
                      <div className="manage-money-value" style={row.costCop === null ? { color: "var(--smoke)", fontSize: 16, fontFamily: "var(--sans)" } : undefined}>
                        {row.costCop === null ? t.noCost : pesos(row.costCop)}
                      </div>
                    </div>
                  </div>
                  {row.points > 0 ? (
                    <div className="manage-card-sub">{t.perCereza(pesos(Math.round(pesosPerCereza(row) * 10) / 10))}</div>
                  ) : (
                    <div className="manage-card-sub">{t.welcomeNote}</div>
                  )}
                  {row.rewardId === "bagPaz" ? <div className="manage-card-sub">{t.bagNote}</div> : null}
                  <div className="manage-card-sub">{row.provisional ? t.provisionalHint : copy.common.changed(formatDayTime(row.updatedAt), row.updatedBy?.name ?? null)}</div>
                  <div className="manage-actions">
                    <RowAction onClick={() => setEditing(row)} testId={`reward-edit-${row.rewardId}`}>
                      {row.provisional ? t.confirmValue : t.change}
                    </RowAction>
                  </div>
                </Glass>
              ))}
            </div>
          )
        }
      </LoadView>

      <RewardFormSheet
        row={editing}
        onClose={() => setEditing(null)}
        onSaved={(row) => {
          rewards.set((data) => ({ items: data.items.map((item) => (item.rewardId === row.rewardId ? row : item)) }));
          setEditing(null);
          notify(t.saved(t.names[row.rewardId] ?? row.rewardId));
        }}
      />
    </section>
  );
}

function RewardFormSheet({ row, onClose, onSaved }: { row: RewardValueRow | null; onClose: () => void; onSaved: (row: RewardValueRow) => void }) {
  const copy = useManageCopy();
  const t = copy.rewards;
  const f = t.form;
  const { api } = useStaff();
  const [draft, setDraft] = useState<RewardDraft>({ menuPriceCop: "", costCop: "", reason: "" });
  const [issues, setIssues] = useState<Issues<RewardField>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const issueText = useIssueText(issues, t.issues);

  useEffect(() => {
    if (!row) return;
    setDraft(draftFromReward(row));
    setIssues({});
    setError(null);
    setBusy(false);
  }, [row]);

  const change = (patch: Partial<RewardDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setIssues((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch) as RewardField[]) delete next[key];
      return next;
    });
  };

  const submit = async () => {
    if (!row) return;
    setError(null);
    const checked = checkReward(draft);
    if (!checked.ok) {
      haptics.warn();
      setIssues(checked.issues);
      return;
    }
    setBusy(true);
    const result = await api.call("admin.setRewardValue", { params: { id: row.rewardId }, body: checked.value });
    setBusy(false);
    if (result.ok) {
      onSaved(result.data.reward);
      return;
    }
    haptics.warn();
    const fromServer = issuesFromServer(result.error.fields, REWARD_FIELD_PATHS);
    setIssues(fromServer);
    if (!hasIssues(fromServer)) setError(staffErrorText(result.error));
  };

  return (
    <FormSheet open={row !== null} onClose={onClose} kicker={f.kicker} title={row ? (t.names[row.rewardId] ?? row.rewardId) : ""} error={error} submitLabel={f.save} busy={busy} onSubmit={() => void submit()} testId="rewards-form">
      <StaffField label={f.menuPrice} value={draft.menuPriceCop} onChange={(menuPriceCop) => change({ menuPriceCop })} testId="rewards-form-price" inputMode="numeric" autoComplete="off" maxLength={12} error={issueText("menuPriceCop")} />
      <StaffField label={`${f.cost} · ${copy.common.optional}`} value={draft.costCop} onChange={(costCop) => change({ costCop })} testId="rewards-form-cost" inputMode="numeric" autoComplete="off" maxLength={12} hint={f.costHint} error={issueText("costCop")} />
      <StaffField label={f.reason} value={draft.reason} onChange={(reason) => change({ reason })} testId="rewards-form-reason" autoComplete="off" maxLength={280} hint={f.reasonHint} error={issueText("reason")} />
    </FormSheet>
  );
}
