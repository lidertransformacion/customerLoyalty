import { useState } from "react";

import type { PolicyView, PublishPolicyRequest } from "@/src/contract/api";

import { haptics } from "../../core/haptics";
import { staffErrorText } from "../../staff/i18n/es";
import { useStaff } from "../../staff/session";
import { useStaffNotice } from "../../staff/shell";
import { StaffField } from "../../staff/ui/field";
import { Glass } from "../../ui/glass";
import { localDateTimeOf } from "./core/dates";
import { hasIssues, issuesFromServer, type Issues } from "./core/forms";
import { checkPolicy, currentPolicy, draftFromPolicy, POLICY_FIELD_PATHS, policyState, sortPolicies, type PolicyDraft, type PolicyField, type PolicyState } from "./core/policies";
import { ConfirmSheet, DateField, Empty, FormSheet, LoadView, ManageHeader, Tag, useFormatDayTime, useIssueText, useLoad, useManageCopy, type Tone } from "./ui";

/** Políticas: the versions, and publishing a new one (never editing one). */

const STATE_TONE: Record<PolicyState, Tone> = { current: "ok", scheduled: "warn", past: "muted" };

export function PoliciesScreen() {
  const copy = useManageCopy();
  const t = copy.policies;
  const f = t.form;
  const { api } = useStaff();
  const notify = useStaffNotice();
  const formatDayTime = useFormatDayTime();
  const policies = useLoad((signal) => api.call("admin.listPolicies", { signal }));
  const [step, setStep] = useState<"form" | "confirm" | null>(null);
  const [draft, setDraft] = useState<PolicyDraft>(draftFromPolicy(null));
  const [request, setRequest] = useState<PublishPolicyRequest | null>(null);
  const [issues, setIssues] = useState<Issues<PolicyField>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const issueText = useIssueText(issues, t.issues);

  const items = policies.load.status === "ready" ? policies.load.data.items : [];
  const now = new Date();

  const change = (patch: Partial<PolicyDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setIssues((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch) as PolicyField[]) delete next[key];
      return next;
    });
  };

  const start = () => {
    setDraft(draftFromPolicy(currentPolicy(items, new Date())));
    setIssues({});
    setError(null);
    setRequest(null);
    setStep("form");
  };

  const review = () => {
    setError(null);
    const checked = checkPolicy(draft, items, new Date());
    if (!checked.ok) {
      haptics.warn();
      setIssues(checked.issues);
      return;
    }
    setRequest(checked.value);
    setStep("confirm");
  };

  const publish = async () => {
    if (!request) return;
    setBusy(true);
    setError(null);
    const result = await api.call("admin.publishPolicy", { body: request });
    setBusy(false);
    if (!result.ok) {
      haptics.warn();
      const fromServer = issuesFromServer(result.error.fields, POLICY_FIELD_PATHS);
      if (result.error.code === "conflict") fromServer.version = "taken";
      if (hasIssues(fromServer)) {
        // back to the form, where the refused field is
        setIssues(fromServer);
        setStep("form");
      } else {
        setError(staffErrorText(result.error));
      }
      return;
    }
    policies.set((data) => ({ items: [result.data.policy, ...data.items] }));
    setStep(null);
    notify(t.published(result.data.policy.version));
  };

  return (
    <section className="manage" data-testid="manage-policies">
      <ManageHeader title={t.title} lead={t.lead} action={{ label: t.publish, onClick: start, testId: "policies-publish", disabled: policies.load.status !== "ready" }} />

      <LoadView load={policies.load} onRetry={policies.reload} testId="policies">
        {(data) =>
          data.items.length === 0 ? (
            <Empty testId="policies-empty">{t.empty}</Empty>
          ) : (
            <div className="manage-list single" data-testid="policies-list">
              {sortPolicies(data.items).map((policy: PolicyView) => {
                const state = policyState(policy, data.items, now);
                return (
                  <Glass flat key={policy.version} className={state === "past" ? "manage-card off" : "manage-card"} data-testid={`policy-row-${policy.version}`}>
                    <div className="manage-card-top">
                      <div className="grow">
                        <div className="manage-card-name manage-mono">{policy.version}</div>
                        <div className="manage-card-sub">{t.from(formatDayTime(policy.effectiveFrom))}</div>
                      </div>
                      <Tag tone={STATE_TONE[state]} testId={`policy-state-${policy.version}`}>{t.states[state]}</Tag>
                    </div>
                    <div className="manage-actions">
                      <a className="manage-action" href={policy.dataPolicyUrl} target="_blank" rel="noreferrer" data-testid={`policy-data-${policy.version}`} style={{ display: "inline-flex", alignItems: "center" }}>
                        {t.dataPolicy} ↗
                      </a>
                      <a className="manage-action" href={policy.termsUrl} target="_blank" rel="noreferrer" data-testid={`policy-terms-${policy.version}`} style={{ display: "inline-flex", alignItems: "center" }}>
                        {t.terms} ↗
                      </a>
                    </div>
                  </Glass>
                );
              })}
            </div>
          )
        }
      </LoadView>

      <FormSheet open={step === "form"} onClose={() => setStep(null)} kicker={f.kicker} title={f.title} error={error} submitLabel={f.submit} busy={false} onSubmit={review} testId="policies-form">
        <StaffField label={f.version} value={draft.version} onChange={(version) => change({ version })} testId="policies-form-version" plain autoComplete="off" maxLength={32} hint={f.versionHint} error={issueText("version")} />
        <StaffField label={f.dataPolicyUrl} value={draft.dataPolicyUrl} onChange={(dataPolicyUrl) => change({ dataPolicyUrl })} testId="policies-form-data" plain type="text" inputMode="text" autoComplete="off" maxLength={500} hint={f.urlHint} error={issueText("dataPolicyUrl")} />
        <StaffField label={f.termsUrl} value={draft.termsUrl} onChange={(termsUrl) => change({ termsUrl })} testId="policies-form-terms" plain type="text" inputMode="text" autoComplete="off" maxLength={500} hint={f.urlHint} error={issueText("termsUrl")} />
        <DateField
          label={`${f.effectiveFrom} · ${copy.common.optional}`}
          value={draft.effectiveFrom}
          onChange={(effectiveFrom) => change({ effectiveFrom })}
          testId="policies-form-from"
          withTime
          min={localDateTimeOf(now.toISOString())}
          hint={f.effectiveHint}
          error={issueText("effectiveFrom")}
        />
      </FormSheet>

      <ConfirmSheet
        open={step === "confirm"}
        onClose={() => setStep("form")}
        kicker={t.title}
        title={request ? t.confirm.title(request.version) : ""}
        body={t.confirm.body(request?.effectiveFrom ? formatDayTime(request.effectiveFrom) : null)}
        confirmLabel={t.confirm.confirm}
        onConfirm={() => void publish()}
        busy={busy}
        error={error}
        testId="policies-confirm"
      />
    </section>
  );
}
