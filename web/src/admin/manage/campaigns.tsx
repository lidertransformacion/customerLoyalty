import { useEffect, useMemo, useState } from "react";

import { CAMPAIGN_SURFACES, type AdminStoreRow, type CampaignStatus, type CampaignView, type VerificationLevel } from "@/src/contract/api";
import { LEVEL_TIERS, TIERS, type Tier } from "@/src/data/rules";
import { formatInteger } from "@/src/format";
import { copy as memberCopy } from "@/src/i18n/strings";

import { haptics } from "../../core/haptics";
import { staffErrorText } from "../../staff/i18n/es";
import { useStaff } from "../../staff/session";
import { useStaffNotice } from "../../staff/shell";
import { StaffField } from "../../staff/ui/field";
import { useFlag } from "../../state/config";
import { Glass } from "../../ui/glass";
import { CampaignPreview } from "./campaign-preview";
import {
  CAMPAIGN_FIELD_PATHS,
  CAMPAIGN_IMAGES,
  CAMPAIGN_LIMITS,
  CAMPAIGN_ROUTES,
  campaignRates,
  canEdit,
  checkCampaign,
  draftFromCampaign,
  EMPTY_CAMPAIGN_DRAFT,
  nextStatuses,
  sortCampaigns,
  type CampaignDraft,
  type CampaignField,
} from "./core/campaigns";
import { hasIssues, issuesFromServer, type Issues } from "./core/forms";
import { sortStores } from "./core/stores";
import { ChoicePills, ConfirmSheet, DateField, Empty, FormSheet, formatDay, LoadView, ManageHeader, MultiPills, RowAction, Tag, TextArea, Toggle, useIssueText, useLoad, useManageCopy, type Tone } from "./ui";

/**
 * Campañas: create and edit with a live preview of the member's card, activate, pause, end, and
 * the numbers (shown, tapped, dismissed). The `campaigns` flag is off for the pilot: the screen
 * says so, and nothing reaches a member until it is switched on.
 */

type Panel =
  | { kind: "create" }
  | { kind: "edit"; view: CampaignView }
  | { kind: "status"; view: CampaignView; status: Exclude<CampaignStatus, "draft"> };

const STATUS_TONE: Record<CampaignStatus, Tone> = { active: "ok", paused: "warn", draft: "muted", ended: "muted" };

function percent(value: number | null): string {
  return value === null ? "—" : `${Math.round(value * 100)} %`;
}

export function CampaignsScreen() {
  const copy = useManageCopy();
  const t = copy.campaigns;
  const { api } = useStaff();
  const notify = useStaffNotice();
  const flagOn = useFlag("campaigns");
  const campaigns = useLoad((signal) => api.call("campaigns.list", { signal }));
  const stores = useLoad((signal) => api.call("admin.listStores", { signal }));
  const [panel, setPanel] = useState<Panel | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const storeRows = stores.load.status === "ready" ? stores.load.data.items : [];
  const storeName = useMemo(() => new Map(storeRows.map((store) => [store.id, store.name])), [storeRows]);

  const replace = (view: CampaignView) =>
    campaigns.set((data) => ({ items: data.items.some((item) => item.id === view.id) ? data.items.map((item) => (item.id === view.id ? view : item)) : [view, ...data.items] }));
  const close = () => setPanel(null);

  const setStatus = async (view: CampaignView, status: Exclude<CampaignStatus, "draft">, inSheet: boolean) => {
    setBusy(true);
    setConfirmError(null);
    const result = await api.call("campaigns.setStatus", { params: { id: view.id }, body: { status } });
    setBusy(false);
    if (!result.ok) {
      haptics.warn();
      const text = result.error.code === "conflict" ? t.conflict : staffErrorText(result.error);
      if (inSheet) setConfirmError(text);
      else notify(text);
      return;
    }
    replace(result.data.campaign);
    close();
    notify(t.statusDone[status](view.name));
  };

  const audienceLine = (view: CampaignView) => {
    const parts: string[] = [];
    const a = view.audience;
    // schema 7: cards; a campaign stored before them names levels, read as the cards they mean
    const cards = TIERS.filter((tier: Tier) => (a.tiers ?? []).includes(tier) || (a.levels ?? []).some((level) => LEVEL_TIERS[level].includes(tier)));
    if (cards.length) parts.push(cards.map((tier) => t.tiers[tier]).join(", "));
    if (a.storeIds?.length) parts.push(a.storeIds.map((id) => storeName.get(id) ?? id).join(", "));
    if (a.minVerificationLevel !== undefined) parts.push(t.verification[a.minVerificationLevel]);
    if (a.joinedWithinDays !== undefined) parts.push(`${t.form.joinedWithinDays}: ${a.joinedWithinDays}`);
    return parts.length > 0 ? parts.join(" · ") : t.everyone;
  };

  const statusPanel = panel?.kind === "status" ? panel : null;

  return (
    <section className="manage" data-testid="manage-campaigns">
      <ManageHeader title={t.title} lead={t.lead} action={{ label: t.add, onClick: () => setPanel({ kind: "create" }), testId: "campaigns-add" }} />
      {flagOn ? null : (
        <div className="manage-notice" data-testid="campaigns-flag-off">
          {t.flagOff}
        </div>
      )}

      <LoadView load={campaigns.load} onRetry={campaigns.reload} testId="campaigns">
        {(data) =>
          data.items.length === 0 ? (
            <Empty testId="campaigns-empty">{t.empty}</Empty>
          ) : (
            <div className="manage-list" data-testid="campaigns-list">
              {sortCampaigns(data.items).map((view) => {
                const rates = campaignRates(view.stats);
                return (
                  <Glass flat key={view.id} className={view.status === "ended" ? "manage-card off" : "manage-card"} data-testid={`campaign-row-${view.id}`}>
                    <div className="manage-card-top">
                      <div className="grow">
                        <div className="manage-card-name">{view.name}</div>
                        <div className="manage-card-sub">{t.surfaces[view.surface]}</div>
                      </div>
                      <Tag tone={STATUS_TONE[view.status]} testId={`campaign-status-${view.id}`}>{t.statuses[view.status]}</Tag>
                    </div>
                    <div className="manage-card-line">{view.content.es.title}</div>
                    <div className="manage-card-sub">{audienceLine(view)}</div>
                    <div className="manage-card-sub">{t.window(view.startsAt ? formatDay(view.startsAt) : null, view.endsAt ? formatDay(view.endsAt) : null)}</div>
                    <div className="manage-stats">
                      <div className="manage-stat">
                        <span className="manage-stat-value">{formatInteger(view.stats.membersShown)}</span>
                        <span className="manage-stat-label">{t.stats.members}</span>
                      </div>
                      <div className="manage-stat">
                        <span className="manage-stat-value">{formatInteger(view.stats.shown)}</span>
                        <span className="manage-stat-label">{t.stats.shown}</span>
                      </div>
                      <div className="manage-stat" title={t.stats.rate(percent(rates.tapped))}>
                        <span className="manage-stat-value">{formatInteger(view.stats.tapped)}</span>
                        <span className="manage-stat-label">
                          {t.stats.tapped} · {percent(rates.tapped)}
                        </span>
                      </div>
                      <div className="manage-stat" title={t.stats.rate(percent(rates.dismissed))}>
                        <span className="manage-stat-value">{formatInteger(view.stats.dismissed)}</span>
                        <span className="manage-stat-label">
                          {t.stats.dismissed} · {percent(rates.dismissed)}
                        </span>
                      </div>
                    </div>
                    <div className="manage-actions">
                      <RowAction onClick={() => setPanel({ kind: "edit", view })} testId={`campaign-edit-${view.id}`}>
                        {canEdit(view.status) ? copy.common.edit : t.view}
                      </RowAction>
                      {nextStatuses(view.status).map((status) => {
                        const label = status === "active" ? (view.status === "paused" ? t.resume : t.activate) : status === "paused" ? t.pause : t.end;
                        const confirm = status === "ended" || (status === "active" && view.status === "draft");
                        return (
                          <RowAction
                            key={status}
                            danger={status === "ended"}
                            disabled={busy}
                            onClick={() => {
                              if (confirm) {
                                setConfirmError(null);
                                setPanel({ kind: "status", view, status });
                              } else {
                                void setStatus(view, status, false);
                              }
                            }}
                            testId={`campaign-${status}-${view.id}`}
                          >
                            {label}
                          </RowAction>
                        );
                      })}
                    </div>
                  </Glass>
                );
              })}
            </div>
          )
        }
      </LoadView>

      <CampaignFormSheet
        panel={panel?.kind === "create" || panel?.kind === "edit" ? panel : null}
        stores={storeRows}
        onClose={close}
        onSaved={(view, created) => {
          replace(view);
          close();
          notify(created ? t.created(view.name) : copy.common.saved);
        }}
      />

      <ConfirmSheet
        open={statusPanel !== null}
        onClose={close}
        kicker={t.title}
        title={statusPanel ? (statusPanel.status === "ended" ? t.confirmEnd.title(statusPanel.view.name) : t.confirmActivate.title(statusPanel.view.name)) : ""}
        body={statusPanel?.status === "ended" ? t.confirmEnd.body : t.confirmActivate.body}
        confirmLabel={statusPanel?.status === "ended" ? t.confirmEnd.confirm : t.confirmActivate.confirm}
        onConfirm={() => statusPanel && void setStatus(statusPanel.view, statusPanel.status, true)}
        busy={busy}
        error={confirmError}
        danger={statusPanel?.status === "ended"}
        testId="campaigns-confirm"
      />
    </section>
  );
}

function CampaignFormSheet({
  panel,
  stores,
  onClose,
  onSaved,
}: {
  panel: { kind: "create" } | { kind: "edit"; view: CampaignView } | null;
  stores: readonly AdminStoreRow[];
  onClose: () => void;
  onSaved: (view: CampaignView, created: boolean) => void;
}) {
  const copy = useManageCopy();
  const t = copy.campaigns;
  const f = t.form;
  const { api } = useStaff();
  const [draft, setDraft] = useState<CampaignDraft>(EMPTY_CAMPAIGN_DRAFT);
  const [issues, setIssues] = useState<Issues<CampaignField>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const issueText = useIssueText(issues, t.issues);
  const editing = panel?.kind === "edit" ? panel.view : null;
  const readOnly = editing !== null && !canEdit(editing.status);
  const L = CAMPAIGN_LIMITS;

  useEffect(() => {
    if (!panel) return;
    setDraft(panel.kind === "edit" ? draftFromCampaign(panel.view) : EMPTY_CAMPAIGN_DRAFT);
    setIssues({});
    setError(null);
    setBusy(false);
  }, [panel]);

  const change = (patch: Partial<CampaignDraft>) => {
    if (readOnly) return;
    setDraft((current) => ({ ...current, ...patch }));
    setIssues((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch)) {
        if (key === "tiers" || key === "storeIds" || key === "minVerificationLevel") delete next.audience;
        else delete next[key as CampaignField];
      }
      return next;
    });
  };

  const submit = async () => {
    if (!panel || readOnly) return;
    setError(null);
    const checked = checkCampaign(draft);
    if (!checked.ok) {
      haptics.warn();
      setIssues(checked.issues);
      return;
    }
    setBusy(true);
    const result = panel.kind === "create" ? await api.call("campaigns.create", { body: checked.value }) : await api.call("campaigns.update", { params: { id: panel.view.id }, body: checked.value });
    setBusy(false);
    if (result.ok) {
      onSaved(result.data.campaign, panel.kind === "create");
      return;
    }
    haptics.warn();
    const fromServer = issuesFromServer(result.error.fields, CAMPAIGN_FIELD_PATHS);
    setIssues(fromServer);
    if (!hasIssues(fromServer)) setError(result.error.code === "conflict" ? t.conflict : staffErrorText(result.error));
  };

  const storeOptions = sortStores(stores)
    .filter((store) => store.active || draft.storeIds.includes(store.id))
    .map((store) => ({ value: store.id, label: store.name }));

  return (
    <FormSheet
      open={panel !== null}
      onClose={onClose}
      kicker={f.kicker}
      title={editing ? editing.name : f.createTitle}
      error={error}
      submitLabel={editing ? f.save : f.create}
      busy={busy}
      onSubmit={() => void submit()}
      testId="campaigns-form"
      wide
      hideSubmit={readOnly}
    >
      {readOnly ? <div className="manage-notice">{f.readOnly}</div> : null}
      <div className="manage-campaign-form">
        <fieldset className="manage-campaign-fields manage-fieldset" disabled={readOnly}>
          <StaffField label={f.name} value={draft.name} onChange={(name) => change({ name })} testId="campaigns-form-name" autoComplete="off" maxLength={L.name} hint={f.nameHint} error={issueText("name")} />
          <ChoicePills
            label={f.surface}
            options={CAMPAIGN_SURFACES.map((surface) => ({ value: surface, label: t.surfaces[surface] }))}
            value={draft.surface}
            onChange={(surface) => change({ surface })}
            testId="campaigns-form-surface"
            error={issueText("surface")}
          />
          <div className="manage-group-title">{f.sectionMessage}</div>
          <StaffField
            label={`${f.kickerLabel} · ${copy.common.optional}`}
            value={draft.kicker}
            onChange={(kicker) => change({ kicker })}
            testId="campaigns-form-kicker"
            autoComplete="off"
            maxLength={L.kicker}
            hint={f.kickerHint(memberCopy.campaign.kicker)}
            error={issueText("kicker")}
          />
          <StaffField label={f.title} value={draft.title} onChange={(title) => change({ title })} testId="campaigns-form-title" autoComplete="off" maxLength={L.title} error={issueText("title")} />
          <TextArea label={f.body} value={draft.body} onChange={(body) => change({ body })} testId="campaigns-form-body" max={L.body} error={issueText("body")} count={f.count(draft.body.trim().length, L.body)} />
          <StaffField
            label={`${f.ctaLabel} · ${copy.common.optional}`}
            value={draft.ctaLabel}
            onChange={(ctaLabel) => change({ ctaLabel })}
            testId="campaigns-form-cta"
            autoComplete="off"
            maxLength={L.ctaLabel}
            hint={f.ctaHint(memberCopy.campaign.ok)}
            error={issueText("ctaLabel")}
          />
          <ChoicePills
            label={f.ctaRoute}
            options={[{ value: "", label: f.noRoute }, ...CAMPAIGN_ROUTES.map((route) => ({ value: route, label: f.routes[route] ?? route }))]}
            value={draft.ctaRoute ?? ""}
            onChange={(route) => change({ ctaRoute: route || null })}
            testId="campaigns-form-route"
            error={issueText("ctaRoute")}
          />
          <ChoicePills
            label={f.image}
            options={CAMPAIGN_IMAGES.map((image) => ({ value: image, label: image.replace(/\.jpg$/, "") }))}
            value={draft.imageKey}
            onChange={(imageKey) => change({ imageKey })}
            testId="campaigns-form-image"
            error={issueText("imageKey")}
          />

          <div className="manage-group-title">{f.sectionAudience}</div>
          <div className="staff-hint">{f.audienceHint}</div>
          <MultiPills label={f.tiers} options={TIERS.map((tier) => ({ value: tier, label: t.tiers[tier] }))} value={draft.tiers} onChange={(tiers) => change({ tiers })} testId="campaigns-form-tiers" />
          {storeOptions.length > 0 ? <MultiPills label={f.stores} options={storeOptions} value={draft.storeIds} onChange={(storeIds) => change({ storeIds })} testId="campaigns-form-stores" /> : null}
          <ChoicePills<string>
            label={f.verification}
            options={[{ value: "", label: f.anyVerification }, ...([0, 1, 2] as const).map((level) => ({ value: String(level), label: t.verification[level] }))]}
            value={draft.minVerificationLevel === null ? "" : String(draft.minVerificationLevel)}
            onChange={(value) => change({ minVerificationLevel: value === "" ? null : (Number(value) as VerificationLevel) })}
            testId="campaigns-form-verification"
            error={issueText("audience")}
          />
          <StaffField
            label={`${f.joinedWithinDays} · ${copy.common.optional}`}
            value={draft.joinedWithinDays}
            onChange={(joinedWithinDays) => change({ joinedWithinDays })}
            testId="campaigns-form-joined"
            inputMode="numeric"
            autoComplete="off"
            maxLength={5}
            hint={f.joinedHint}
            error={issueText("joinedWithinDays")}
          />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
            <DateField label={`${f.startsAt} · ${copy.common.optional}`} value={draft.startsAt} onChange={(startsAt) => change({ startsAt })} testId="campaigns-form-starts" withTime error={issueText("startsAt")} />
            <DateField label={`${f.endsAt} · ${copy.common.optional}`} value={draft.endsAt} onChange={(endsAt) => change({ endsAt })} testId="campaigns-form-ends" withTime error={issueText("endsAt")} />
          </div>
          <div className="staff-hint" style={{ margin: "-6px 4px 0" }}>{f.windowHint}</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
            <StaffField label={f.maxImpressions} value={draft.maxImpressions} onChange={(maxImpressions) => change({ maxImpressions })} testId="campaigns-form-impressions" inputMode="numeric" autoComplete="off" maxLength={2} hint={f.maxImpressionsHint} error={issueText("maxImpressions")} />
            <StaffField label={f.priority} value={draft.priority} onChange={(priority) => change({ priority })} testId="campaigns-form-priority" inputMode="numeric" autoComplete="off" maxLength={4} hint={f.priorityHint} error={issueText("priority")} />
          </div>
          <Toggle label={f.excludesControl} hint={f.excludesControlHint} checked={draft.excludesControl} onChange={(excludesControl) => change({ excludesControl })} testId="campaigns-form-control" />
        </fieldset>
        <CampaignPreview draft={draft} />
      </div>
    </FormSheet>
  );
}
