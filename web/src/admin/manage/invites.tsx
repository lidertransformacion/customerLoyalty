import { useEffect, useMemo, useState } from "react";

import type { AdminStoreRow, InviteCodeView } from "@/src/contract/api";
import { formatInteger } from "@/src/format";

import { haptics } from "../../core/haptics";
import { staffErrorText } from "../../staff/i18n/es";
import { useStaff } from "../../staff/session";
import { useStaffNotice } from "../../staff/shell";
import { StaffField } from "../../staff/ui/field";
import { Glass } from "../../ui/glass";
import { dateKeyOf } from "./core/dates";
import { hasIssues, issuesFromServer, type Issues } from "./core/forms";
import {
  checkInviteChanges,
  checkNewInvite,
  draftFromInvite,
  EMPTY_INVITE_DRAFT,
  INVITE_FIELD_PATHS,
  inviteState,
  inviteUsage,
  sortInvites,
  type InviteDraft,
  type InviteField,
  type InviteState,
} from "./core/invites";
import { sortStores } from "./core/stores";
import { ChoicePills, ConfirmSheet, copyText, DateField, Empty, FormSheet, formatDay, LoadView, ManageHeader, RowAction, Tag, useIssueText, useLoad, useManageCopy, type Tone } from "./ui";

/** Invitaciones: code, label, uses, last day, store, on and off. */

type Panel = { kind: "create" } | { kind: "edit"; view: InviteCodeView } | { kind: "confirmOff"; view: InviteCodeView };

const STATE_TONE: Record<InviteState, Tone> = { open: "ok", off: "muted", expired: "warn", used_up: "warn" };

export function InvitesScreen() {
  const copy = useManageCopy();
  const t = copy.invites;
  const { api } = useStaff();
  const notify = useStaffNotice();
  const invites = useLoad((signal) => api.call("admin.listInviteCodes", { signal }));
  const stores = useLoad((signal) => api.call("admin.listStores", { signal }));
  const [panel, setPanel] = useState<Panel | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const now = new Date();

  const storeRows = stores.load.status === "ready" ? stores.load.data.items : [];
  const storeName = useMemo(() => new Map(storeRows.map((store) => [store.id, store.name])), [storeRows]);

  const replace = (view: InviteCodeView) =>
    invites.set((data) => ({ items: data.items.some((item) => item.id === view.id) ? data.items.map((item) => (item.id === view.id ? view : item)) : [view, ...data.items] }));

  const close = () => setPanel(null);

  const setActive = async (view: InviteCodeView, active: boolean) => {
    setBusy(true);
    setConfirmError(null);
    const result = await api.call("admin.updateInviteCode", { params: { id: view.id }, body: { active } });
    setBusy(false);
    if (!result.ok) {
      haptics.warn();
      if (active) notify(staffErrorText(result.error));
      else setConfirmError(staffErrorText(result.error));
      return;
    }
    replace(result.data.inviteCode);
    close();
    notify(active ? t.switchedOn(view.code) : t.switchedOff(view.code));
  };

  return (
    <section className="manage" data-testid="manage-invites">
      <ManageHeader title={t.title} lead={t.lead} action={{ label: t.add, onClick: () => setPanel({ kind: "create" }), testId: "invites-add" }} />

      <LoadView load={invites.load} onRetry={invites.reload} testId="invites">
        {(data) =>
          data.items.length === 0 ? (
            <Empty testId="invites-empty">{t.empty}</Empty>
          ) : (
            <div className="manage-list" data-testid="invites-list">
              {sortInvites(data.items, now).map((view) => {
                const state = inviteState(view, now);
                return (
                  <Glass flat key={view.id} className={state === "open" ? "manage-card" : "manage-card off"} data-testid={`invite-row-${view.code}`}>
                    <div className="manage-card-top">
                      <div className="grow">
                        <div className="manage-card-name manage-mono">{view.code}</div>
                        <div className="manage-card-sub">{view.label}</div>
                      </div>
                      <Tag tone={STATE_TONE[state]} testId={`invite-state-${view.code}`}>{t.states[state]}</Tag>
                    </div>
                    <div className="manage-card-line">{t.uses(formatInteger(view.uses), formatInteger(view.maxUses), view.maxUses === 1)}</div>
                    <div className="manage-bar" aria-hidden="true">
                      <span style={{ width: `${Math.round(inviteUsage(view) * 100)}%` }} />
                    </div>
                    <div className="manage-card-sub">
                      {view.expiresAt ? t.until(formatDay(view.expiresAt)) : t.noEnd}
                      {" · "}
                      {view.storeId ? (storeName.get(view.storeId) ?? view.storeId) : t.anyStore}
                    </div>
                    <div className="manage-actions">
                      <RowAction
                        onClick={async () => {
                          const ok = await copyText(view.code);
                          notify(ok ? t.copied(view.code) : copy.common.copyFailed);
                        }}
                        testId={`invite-copy-${view.code}`}
                      >
                        {copy.common.copy}
                      </RowAction>
                      <RowAction onClick={() => setPanel({ kind: "edit", view })} testId={`invite-edit-${view.code}`}>
                        {copy.common.edit}
                      </RowAction>
                      {view.active ? (
                        <RowAction
                          danger
                          onClick={() => {
                            setConfirmError(null);
                            setPanel({ kind: "confirmOff", view });
                          }}
                          testId={`invite-off-${view.code}`}
                        >
                          {t.switchOff}
                        </RowAction>
                      ) : (
                        <RowAction onClick={() => void setActive(view, true)} disabled={busy} testId={`invite-on-${view.code}`}>
                          {t.switchOn}
                        </RowAction>
                      )}
                    </div>
                  </Glass>
                );
              })}
            </div>
          )
        }
      </LoadView>

      <InviteFormSheet
        panel={panel?.kind === "create" || panel?.kind === "edit" ? panel : null}
        stores={storeRows}
        onClose={close}
        onSaved={(view, created) => {
          replace(view);
          close();
          notify(created ? t.created(view.code) : copy.common.saved);
        }}
        onUnchanged={() => {
          close();
          notify(copy.common.nothingChanged);
        }}
      />

      <ConfirmSheet
        open={panel?.kind === "confirmOff"}
        onClose={close}
        kicker={t.title}
        title={panel?.kind === "confirmOff" ? t.confirmOff.title(panel.view.code) : ""}
        body={t.confirmOff.body}
        confirmLabel={t.confirmOff.confirm}
        onConfirm={() => panel?.kind === "confirmOff" && void setActive(panel.view, false)}
        busy={busy}
        error={confirmError}
        danger
        testId="invites-confirm-off"
      />
    </section>
  );
}

function InviteFormSheet({
  panel,
  stores,
  onClose,
  onSaved,
  onUnchanged,
}: {
  panel: { kind: "create" } | { kind: "edit"; view: InviteCodeView } | null;
  stores: readonly AdminStoreRow[];
  onClose: () => void;
  onSaved: (view: InviteCodeView, created: boolean) => void;
  onUnchanged: () => void;
}) {
  const copy = useManageCopy();
  const t = copy.invites;
  const f = t.form;
  const { api } = useStaff();
  const [draft, setDraft] = useState<InviteDraft>(EMPTY_INVITE_DRAFT);
  const [issues, setIssues] = useState<Issues<InviteField>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const issueText = useIssueText(issues, t.issues);
  const editing = panel?.kind === "edit" ? panel.view : null;

  useEffect(() => {
    if (!panel) return;
    setDraft(panel.kind === "edit" ? draftFromInvite(panel.view) : EMPTY_INVITE_DRAFT);
    setIssues({});
    setError(null);
    setBusy(false);
  }, [panel]);

  const change = (patch: Partial<InviteDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setIssues((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch) as InviteField[]) delete next[key];
      return next;
    });
  };

  const submit = async () => {
    setError(null);
    if (!panel) return;
    const now = new Date();
    const fail = (fields: Readonly<Record<string, string>>, code: string, fallback: string) => {
      haptics.warn();
      const fromServer = issuesFromServer(fields, INVITE_FIELD_PATHS);
      if (code === "invite_code_taken") fromServer.code = "taken";
      setIssues(fromServer);
      if (!hasIssues(fromServer)) setError(fallback);
    };
    if (panel.kind === "create") {
      const checked = checkNewInvite(draft, now);
      if (!checked.ok) {
        haptics.warn();
        setIssues(checked.issues);
        return;
      }
      setBusy(true);
      const result = await api.call("admin.createInviteCode", { body: checked.value });
      setBusy(false);
      if (result.ok) onSaved(result.data.inviteCode, true);
      else fail(result.error.fields, result.error.code, staffErrorText(result.error));
      return;
    }
    const checked = checkInviteChanges(panel.view, draft, now);
    if (!checked.ok) {
      haptics.warn();
      setIssues(checked.issues);
      return;
    }
    if (checked.value === null) {
      onUnchanged();
      return;
    }
    setBusy(true);
    const result = await api.call("admin.updateInviteCode", { params: { id: panel.view.id }, body: checked.value });
    setBusy(false);
    if (result.ok) onSaved(result.data.inviteCode, false);
    else fail(result.error.fields, result.error.code, staffErrorText(result.error));
  };

  const storeOptions = [
    { value: "", label: f.anyStore },
    ...sortStores(stores)
      .filter((store) => store.active)
      .map((store) => ({ value: store.id, label: store.name })),
  ];
  const today = dateKeyOf(new Date().toISOString());

  return (
    <FormSheet
      open={panel !== null}
      onClose={onClose}
      kicker={f.kicker}
      title={editing ? editing.code : f.createTitle}
      error={error}
      submitLabel={editing ? f.save : f.create}
      busy={busy}
      onSubmit={() => void submit()}
      testId="invites-form"
    >
      {editing ? (
        <div className="staff-hint">{f.fixed}</div>
      ) : (
        <StaffField
          label={`${f.code} · ${copy.common.optional}`}
          value={draft.code}
          onChange={(code) => change({ code: code.toUpperCase() })}
          testId="invites-form-code"
          plain
          autoComplete="off"
          maxLength={32}
          hint={f.codeHint}
          error={issueText("code")}
        />
      )}
      <StaffField label={f.label} value={draft.label} onChange={(label) => change({ label })} testId="invites-form-label" autoComplete="off" maxLength={80} hint={f.labelHint} error={issueText("label")} />
      <StaffField
        label={f.maxUses}
        value={draft.maxUses}
        onChange={(maxUses) => change({ maxUses })}
        testId="invites-form-max-uses"
        inputMode="numeric"
        autoComplete="off"
        maxLength={7}
        hint={f.maxUsesHint(editing?.uses ?? 0)}
        error={issueText("maxUses")}
      />
      <DateField
        label={`${f.expiresOn} · ${copy.common.optional}`}
        value={draft.expiresOn}
        onChange={(expiresOn) => change({ expiresOn })}
        testId="invites-form-expires"
        min={today}
        hint={f.expiresHint}
        error={issueText("expiresOn")}
        clearLabel={f.clearDate}
      />
      {editing ? null : (
        <ChoicePills
          label={f.store}
          options={storeOptions}
          value={draft.storeId ?? ""}
          onChange={(storeId) => change({ storeId: storeId || null })}
          testId="invites-form-store"
          hint={f.storeHint}
          error={issueText("storeId")}
        />
      )}
    </FormSheet>
  );
}
