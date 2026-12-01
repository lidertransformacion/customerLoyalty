import { useEffect, useMemo, useState } from "react";

import type { AdminStaffRow, AdminStoreRow, StaffSetupCodeResponse } from "@/src/contract/api";

import { haptics } from "../../core/haptics";
import { staffErrorText, useStaffCopy } from "../../staff/i18n/es";
import { useStaff } from "../../staff/session";
import { useStaffNotice } from "../../staff/shell";
import { StaffField } from "../../staff/ui/field";
import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { Sheet } from "../../ui/sheet";
import { hasIssues, issuesFromServer, type Issues } from "./core/forms";
import {
  checkNewStaff,
  checkStaffChanges,
  draftFromStaff,
  editNeedsCedula,
  EMPTY_STAFF_DRAFT,
  groupCode,
  isEnforcedRole,
  missingCedula,
  roleNeedsCedula,
  roleNeedsStores,
  sortStaff,
  STAFF_FIELD_PATHS,
  STAFF_ROLE_CHOICES,
  staffState,
  type StaffDraft,
  type StaffField as Field,
} from "./core/staff";
import { sortStores } from "./core/stores";
import { ChoicePills, ConfirmSheet, copyText, Empty, FormSheet, LoadView, ManageHeader, MultiPills, RowAction, SheetHead, Tag, useFormatDayTime, useIssueText, useLoad, useManageCopy, type Tone } from "./ui";

/**
 * Equipo: create a cashier, a lead or an admin (with their own cedula for the first two), see
 * the one-time setup code once, edit, issue a new code, deactivate.
 */

type Panel =
  | { kind: "create" }
  | { kind: "edit"; row: AdminStaffRow }
  | { kind: "code"; result: StaffSetupCodeResponse }
  | { kind: "confirmCode"; row: AdminStaffRow }
  | { kind: "confirmDeactivate"; row: AdminStaffRow };

const STATE_TONE: Record<ReturnType<typeof staffState>, Tone> = { active: "ok", pending: "warn", no_access: "warn", inactive: "muted" };

export function TeamScreen() {
  const copy = useManageCopy();
  const t = copy.team;
  const roles = useStaffCopy().common.roles;
  const { api, staff: me } = useStaff();
  const notify = useStaffNotice();
  const formatDayTime = useFormatDayTime();
  const staff = useLoad((signal) => api.call("admin.listStaff", { signal }));
  const stores = useLoad((signal) => api.call("admin.listStores", { signal }));
  const [panel, setPanel] = useState<Panel | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const storeRows = stores.load.status === "ready" ? stores.load.data.items : [];
  const storeName = useMemo(() => new Map(storeRows.map((store) => [store.id, store.name])), [storeRows]);

  const open = (next: Panel) => {
    setConfirmError(null);
    setPanel(next);
  };
  const close = () => setPanel(null);

  const replaceRow = (row: AdminStaffRow) =>
    staff.set((data) => ({ items: data.items.some((item) => item.id === row.id) ? data.items.map((item) => (item.id === row.id ? row : item)) : [...data.items, row] }));

  const conflictText = (row: AdminStaffRow, error: Parameters<typeof staffErrorText>[0]) =>
    error.code === "conflict" && row.role === "admin" ? t.lastAdmin : staffErrorText(error);

  const issueCode = async (row: AdminStaffRow) => {
    setBusy(true);
    setConfirmError(null);
    const result = await api.call("admin.issueStaffSetupCode", { params: { id: row.id } });
    setBusy(false);
    if (!result.ok) {
      haptics.warn();
      setConfirmError(conflictText(row, result.error));
      return;
    }
    replaceRow(result.data.staff);
    open({ kind: "code", result: result.data });
  };

  const setActive = async (row: AdminStaffRow, active: boolean) => {
    setBusy(true);
    setConfirmError(null);
    const result = await api.call("admin.updateStaff", { params: { id: row.id }, body: { active } });
    setBusy(false);
    if (!result.ok) {
      haptics.warn();
      if (active) notify(conflictText(row, result.error));
      else setConfirmError(conflictText(row, result.error));
      return;
    }
    replaceRow(result.data.staff);
    close();
    notify(active ? t.activated(row.name) : t.deactivated(row.name));
  };

  const confirmRow = panel && (panel.kind === "confirmCode" || panel.kind === "confirmDeactivate") ? panel.row : null;

  return (
    <section className="manage" data-testid="manage-team">
      <ManageHeader title={t.title} lead={t.lead} action={{ label: t.add, onClick: () => open({ kind: "create" }), testId: "team-add" }} />

      <LoadView load={staff.load} onRetry={staff.reload} testId="team">
        {(data) =>
          data.items.length === 0 ? (
            <Empty testId="team-empty">{t.empty}</Empty>
          ) : (
            <div className="manage-list" data-testid="team-list">
              {sortStaff(data.items).map((row) => {
                const state = staffState(row);
                const self = row.id === me.id;
                return (
                  <Glass flat key={row.id} className={row.active ? "manage-card" : "manage-card off"} data-testid={`team-row-${row.username}`}>
                    <div className="manage-card-top">
                      <div className="grow">
                        <div className="manage-card-name">{row.name}</div>
                        <div className="manage-card-sub">
                          <span className="manage-mono">{row.username}</span>
                          {" · "}
                          {row.role === "admin" ? t.anyStore : row.storeIds.map((id) => storeName.get(id) ?? id).join(", ")}
                        </div>
                      </div>
                    </div>
                    <div className="manage-tags">
                      <Tag tone="ink">{roles[row.role]}</Tag>
                      <Tag tone={STATE_TONE[state]} testId={`team-state-${row.username}`}>{t.states[state]}</Tag>
                      {missingCedula(row) ? <Tag tone="roast" testId={`team-no-cedula-${row.username}`}>{t.noCedula}</Tag> : null}
                      {self ? <Tag>{copy.common.you}</Tag> : null}
                    </div>
                    {missingCedula(row) ? (
                      <div className="manage-card-line manage-card-sub" data-testid={`team-no-cedula-why-${row.username}`}>
                        {t.noCedulaWhy}
                      </div>
                    ) : null}
                    <div className="manage-card-line manage-card-sub">{row.lastLoginAt ? t.lastLogin(formatDayTime(row.lastLoginAt)) : t.neverLoggedIn}</div>
                    <div className="manage-actions">
                      {isEnforcedRole(row.role) ? (
                        <RowAction onClick={() => open({ kind: "edit", row })} testId={`team-edit-${row.username}`}>
                          {copy.common.edit}
                        </RowAction>
                      ) : null}
                      {row.active ? (
                        <RowAction onClick={() => open({ kind: "confirmCode", row })} testId={`team-code-${row.username}`}>
                          {t.newCode}
                        </RowAction>
                      ) : null}
                      {self ? null : row.active ? (
                        <RowAction danger onClick={() => open({ kind: "confirmDeactivate", row })} testId={`team-deactivate-${row.username}`}>
                          {t.deactivate}
                        </RowAction>
                      ) : (
                        <RowAction onClick={() => void setActive(row, true)} disabled={busy} testId={`team-activate-${row.username}`}>
                          {t.activate}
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

      <StaffFormSheet
        panel={panel?.kind === "create" || panel?.kind === "edit" ? panel : null}
        stores={storeRows}
        onClose={close}
        onCreated={(result) => {
          replaceRow(result.staff);
          open({ kind: "code", result });
        }}
        onSaved={(row) => {
          replaceRow(row);
          close();
          notify(copy.common.saved);
        }}
        onUnchanged={() => {
          close();
          notify(copy.common.nothingChanged);
        }}
      />

      <ConfirmSheet
        open={panel?.kind === "confirmCode"}
        onClose={close}
        kicker={t.title}
        title={confirmRow ? t.confirmCode.title(confirmRow.name) : ""}
        body={t.confirmCode.body}
        confirmLabel={t.confirmCode.confirm}
        onConfirm={() => confirmRow && void issueCode(confirmRow)}
        busy={busy}
        error={confirmError}
        testId="team-confirm-code"
      />

      <ConfirmSheet
        open={panel?.kind === "confirmDeactivate"}
        onClose={close}
        kicker={t.title}
        title={confirmRow ? t.confirmDeactivate.title(confirmRow.name) : ""}
        body={t.confirmDeactivate.body}
        confirmLabel={t.confirmDeactivate.confirm}
        onConfirm={() => confirmRow && void setActive(confirmRow, false)}
        busy={busy}
        error={confirmError}
        danger
        testId="team-confirm-deactivate"
      />

      <SetupCodeSheet result={panel?.kind === "code" ? panel.result : null} onDone={close} />
    </section>
  );
}

/* ------------------------------------------------------------------ */

function StaffFormSheet({
  panel,
  stores,
  onClose,
  onCreated,
  onSaved,
  onUnchanged,
}: {
  panel: { kind: "create" } | { kind: "edit"; row: AdminStaffRow } | null;
  stores: readonly AdminStoreRow[];
  onClose: () => void;
  onCreated: (result: StaffSetupCodeResponse) => void;
  onSaved: (row: AdminStaffRow) => void;
  onUnchanged: () => void;
}) {
  const copy = useManageCopy();
  const t = copy.team;
  const f = t.form;
  const roles = useStaffCopy().common.roles;
  const { api } = useStaff();
  const [draft, setDraft] = useState<StaffDraft>(EMPTY_STAFF_DRAFT);
  const [issues, setIssues] = useState<Issues<Field>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const issueText = useIssueText(issues, t.issues);
  const editing = panel?.kind === "edit" ? panel.row : null;

  // a fresh form every time the sheet opens
  useEffect(() => {
    if (!panel) return;
    setDraft(panel.kind === "edit" ? draftFromStaff(panel.row) : EMPTY_STAFF_DRAFT);
    setIssues({});
    setError(null);
    setBusy(false);
  }, [panel]);

  const change = (patch: Partial<StaffDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setIssues((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch) as Field[]) delete next[key];
      return next;
    });
  };

  // the stores a person can be given: the active ones, plus any they already have
  const storeOptions = sortStores(stores)
    .filter((store) => store.active || draft.storeIds.includes(store.id))
    .map((store) => ({ value: store.id, label: store.name }));

  const submit = async () => {
    setError(null);
    if (!panel) return;
    if (panel.kind === "create") {
      const checked = checkNewStaff(draft);
      if (!checked.ok) {
        haptics.warn();
        setIssues(checked.issues);
        return;
      }
      setBusy(true);
      const result = await api.call("admin.createStaff", { body: checked.value });
      setBusy(false);
      if (result.ok) {
        onCreated(result.data);
        return;
      }
      haptics.warn();
      const fromServer = issuesFromServer(result.error.fields, STAFF_FIELD_PATHS);
      if (result.error.code === "username_taken") fromServer.username = "taken";
      setIssues(fromServer);
      if (!hasIssues(fromServer)) setError(staffErrorText(result.error));
      return;
    }
    const row = panel.row;
    const checked = checkStaffChanges(row, draft);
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
    const result = await api.call("admin.updateStaff", { params: { id: row.id }, body: checked.value });
    setBusy(false);
    if (result.ok) {
      onSaved(result.data.staff);
      return;
    }
    haptics.warn();
    const fromServer = issuesFromServer(result.error.fields, STAFF_FIELD_PATHS);
    setIssues(fromServer);
    if (!hasIssues(fromServer)) setError(result.error.code === "conflict" && row.role === "admin" ? t.lastAdmin : staffErrorText(result.error));
  };

  const needsCedula = editing ? editNeedsCedula(editing, draft) : roleNeedsCedula(draft.role);
  const cedulaHint = draft.role === "admin" ? f.cedulaAdmin : editing?.hasCedula ? f.cedulaOnFile : f.cedulaStored;

  return (
    <FormSheet
      open={panel !== null}
      onClose={onClose}
      kicker={f.kicker}
      title={editing ? editing.name : f.createTitle}
      error={error}
      submitLabel={editing ? f.save : busy ? f.creating : f.create}
      busy={busy}
      onSubmit={() => void submit()}
      testId="team-form"
    >
      {editing ? (
        <div className="staff-hint" data-testid="team-form-username-fixed">
          <span className="manage-mono">{editing.username}</span> · {f.usernameFixed}
        </div>
      ) : (
        <StaffField label={f.username} value={draft.username} onChange={(username) => change({ username })} testId="team-form-username" plain autoComplete="off" maxLength={32} hint={f.usernameHint} error={issueText("username")} />
      )}
      <StaffField label={f.name} value={draft.name} onChange={(name) => change({ name })} testId="team-form-name" autoComplete="off" maxLength={80} error={issueText("name")} />
      <ChoicePills
        label={f.role}
        options={STAFF_ROLE_CHOICES.map((role) => ({ value: role, label: roles[role], hint: t.roleHints[role] }))}
        value={draft.role}
        onChange={(role) => change({ role })}
        testId="team-form-role"
        error={issueText("role")}
      />
      {roleNeedsStores(draft.role) ? (
        storeOptions.length === 0 ? (
          <div className="manage-notice">{f.storesNone}</div>
        ) : (
          <MultiPills label={f.stores} options={storeOptions} value={draft.storeIds} onChange={(storeIds) => change({ storeIds })} testId="team-form-stores" error={issueText("storeIds")} />
        )
      ) : null}
      {draft.role !== null ? (
        <>
          {roleNeedsCedula(draft.role) ? (
            <div className="manage-why" data-testid="team-form-cedula-why">
              {f.cedulaWhy}
            </div>
          ) : null}
          <StaffField
            label={needsCedula ? f.cedula : `${f.cedula} · ${copy.common.optional}`}
            value={draft.cedula}
            onChange={(cedula) => change({ cedula })}
            testId="team-form-cedula"
            inputMode="numeric"
            autoComplete="off"
            maxLength={20}
            plain
            hint={cedulaHint}
            error={issueText("cedula")}
          />
        </>
      ) : null}
    </FormSheet>
  );
}

/* ------------------------------------------------------------------ */

/** The setup code, large, once. It lives only in this sheet's props: closing it forgets it. */
function SetupCodeSheet({ result, onDone }: { result: StaffSetupCodeResponse | null; onDone: () => void }) {
  const copy = useManageCopy();
  const c = copy.team.code;
  const notify = useStaffNotice();
  const formatDayTime = useFormatDayTime();
  const [shown, setShown] = useState<StaffSetupCodeResponse | null>(null);

  // keep the last one on screen while the sheet slides away, then drop it
  useEffect(() => {
    if (result) setShown(result);
    else {
      const timer = window.setTimeout(() => setShown(null), 600);
      return () => window.clearTimeout(timer);
    }
  }, [result]);

  const data = result ?? shown;
  const firstName = data ? (data.staff.name.split(/\s+/)[0] ?? data.staff.name) : "";

  return (
    // closing only through the button: a stray tap on the backdrop must not lose the code
    <Sheet open={result !== null} onClose={() => {}}>
      {data ? (
        <div className="manage-sheet" data-testid="team-code">
          <SheetHead kicker={c.kicker} title={c.title(firstName)} />
          <p className="manage-confirm-body">{c.lead}</p>
          <div className="manage-code">
            <div className="manage-code-value" data-testid="team-code-value" aria-label={data.setupCode}>
              {groupCode(data.setupCode)}
            </div>
            <div className="manage-code-user">
              {c.username}: <span className="manage-mono">{data.staff.username}</span>
            </div>
            <Press
              type="button"
              className="ink-button manage-code-copy"
              onClick={async () => {
                const ok = await copyText(data.setupCode);
                notify(ok ? copy.common.copied : copy.common.copyFailed);
              }}
              data-testid="team-code-copy"
            >
              {c.copy}
            </Press>
          </div>
          <div className="staff-hint">{c.expires(formatDayTime(data.setupCodeExpiresAt))}</div>
          <div className="manage-why">{c.once}</div>
          <Press type="button" className="ink-button" onClick={onDone} data-testid="team-code-done">
            {c.done}
          </Press>
        </div>
      ) : null}
    </Sheet>
  );
}
