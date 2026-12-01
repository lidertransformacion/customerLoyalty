import { useEffect, useState } from "react";

import type { AdminStoreRow, UpdateStoreRequest } from "@/src/contract/api";

import { haptics } from "../../core/haptics";
import { staffErrorText } from "../../staff/i18n/es";
import { useStaff } from "../../staff/session";
import { useStaffNotice } from "../../staff/shell";
import { StaffField } from "../../staff/ui/field";
import { Glass } from "../../ui/glass";
import { hasIssues, issuesFromServer, type Issues } from "./core/forms";
import {
  checkNewStore,
  checkStoreChanges,
  draftFromStore,
  EMPTY_STORE_DRAFT,
  moveStore,
  slugFromName,
  sortStores,
  STORE_FIELD_PATHS,
  type StoreDraft,
  type StoreField,
} from "./core/stores";
import { ConfirmSheet, Empty, FormSheet, LoadView, ManageHeader, RowAction, Tag, Toggle, useIssueText, useLoad, useManageCopy } from "./ui";

/** Sedes: pilot mark, active, order. */

type Panel =
  | { kind: "create" }
  | { kind: "edit"; row: AdminStoreRow }
  | { kind: "pilot"; row: AdminStoreRow; pilot: boolean }
  | { kind: "deactivate"; row: AdminStoreRow };

export function StoresScreen() {
  const copy = useManageCopy();
  const t = copy.stores;
  const { api } = useStaff();
  const notify = useStaffNotice();
  const stores = useLoad((signal) => api.call("admin.listStores", { signal }));
  const [panel, setPanel] = useState<Panel | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const replace = (row: AdminStoreRow) =>
    stores.set((data) => ({ items: data.items.some((item) => item.id === row.id) ? data.items.map((item) => (item.id === row.id ? row : item)) : [...data.items, row] }));

  const close = () => setPanel(null);
  const open = (next: Panel) => {
    setConfirmError(null);
    setPanel(next);
  };

  const update = async (row: AdminStoreRow, body: UpdateStoreRequest, done: string, inSheet: boolean) => {
    setBusy(true);
    setConfirmError(null);
    const result = await api.call("admin.updateStore", { params: { id: row.id }, body });
    setBusy(false);
    if (!result.ok) {
      haptics.warn();
      const text = result.error.code === "conflict" ? t.conflict : staffErrorText(result.error);
      if (inSheet) setConfirmError(text);
      else notify(text);
      return false;
    }
    replace(result.data.store);
    if (inSheet) close();
    notify(done);
    return true;
  };

  const move = async (rows: readonly AdminStoreRow[], row: AdminStoreRow, direction: -1 | 1) => {
    const plan = moveStore(rows, row.id, direction);
    if (!plan) return;
    setBusy(true);
    for (const step of plan) {
      const target = rows.find((item) => item.id === step.id);
      if (!target) continue;
      const result = await api.call("admin.updateStore", { params: { id: step.id }, body: { sortOrder: step.sortOrder } });
      if (!result.ok) {
        setBusy(false);
        haptics.warn();
        notify(staffErrorText(result.error));
        stores.reload();
        return;
      }
      replace(result.data.store);
    }
    setBusy(false);
    notify(t.moved);
  };

  return (
    <section className="manage" data-testid="manage-stores">
      <ManageHeader title={t.title} lead={t.lead} action={{ label: t.add, onClick: () => open({ kind: "create" }), testId: "stores-add" }} />

      <LoadView load={stores.load} onRetry={stores.reload} testId="stores">
        {(data) => {
          if (data.items.length === 0) return <Empty testId="stores-empty">{t.empty}</Empty>;
          const sorted = sortStores(data.items);
          const activeIds = sorted.filter((row) => row.active).map((row) => row.id);
          return (
            <div className="manage-list" data-testid="stores-list">
              {sorted.map((row) => {
                const position = activeIds.indexOf(row.id);
                return (
                  <Glass flat key={row.id} className={row.active ? "manage-card" : "manage-card off"} data-testid={`store-row-${row.id}`}>
                    <div className="manage-card-top">
                      <div className="grow">
                        <div className="manage-card-name">{row.name}</div>
                        <div className="manage-card-sub">
                          <span className="manage-mono">{row.id}</span> · {row.city}
                        </div>
                      </div>
                      {row.active ? (
                        <Tag tone={row.pilot ? "ok" : "muted"} testId={`store-pilot-${row.id}`}>
                          {row.pilot ? t.pilot : t.notPilot}
                        </Tag>
                      ) : (
                        <Tag testId={`store-pilot-${row.id}`}>{t.inactive}</Tag>
                      )}
                    </div>
                    <div className="manage-card-sub">
                      {t.order(row.sortOrder)}
                      {row.odooPosConfigId !== null ? ` · ${t.odoo(row.odooPosConfigId)}` : ""}
                    </div>
                    <div className="manage-actions">
                      <RowAction onClick={() => open({ kind: "edit", row })} testId={`store-edit-${row.id}`}>
                        {copy.common.edit}
                      </RowAction>
                      {row.active ? (
                        <RowAction onClick={() => open({ kind: "pilot", row, pilot: !row.pilot })} danger={row.pilot} testId={`store-toggle-pilot-${row.id}`}>
                          {row.pilot ? t.unmarkPilot : t.markPilot}
                        </RowAction>
                      ) : null}
                      {row.active && position > 0 ? (
                        <RowAction onClick={() => void move(data.items, row, -1)} disabled={busy} testId={`store-up-${row.id}`}>
                          {t.moveUp}
                        </RowAction>
                      ) : null}
                      {row.active && position >= 0 && position < activeIds.length - 1 ? (
                        <RowAction onClick={() => void move(data.items, row, 1)} disabled={busy} testId={`store-down-${row.id}`}>
                          {t.moveDown}
                        </RowAction>
                      ) : null}
                      {row.active ? (
                        <RowAction danger onClick={() => open({ kind: "deactivate", row })} testId={`store-deactivate-${row.id}`}>
                          {t.deactivate}
                        </RowAction>
                      ) : (
                        <RowAction onClick={() => void update(row, { active: true }, t.activated(row.name), false)} disabled={busy} testId={`store-activate-${row.id}`}>
                          {t.activate}
                        </RowAction>
                      )}
                    </div>
                  </Glass>
                );
              })}
            </div>
          );
        }}
      </LoadView>

      <StoreFormSheet
        panel={panel?.kind === "create" || panel?.kind === "edit" ? panel : null}
        onClose={close}
        onSaved={(row) => {
          replace(row);
          close();
          notify(copy.common.saved);
        }}
        onUnchanged={() => {
          close();
          notify(copy.common.nothingChanged);
        }}
      />

      <ConfirmSheet
        open={panel?.kind === "pilot"}
        onClose={close}
        kicker={t.title}
        title={panel?.kind === "pilot" ? (panel.pilot ? t.confirmPilotOn.title(panel.row.name) : t.confirmPilotOff.title(panel.row.name)) : ""}
        body={panel?.kind === "pilot" ? (panel.pilot ? t.confirmPilotOn.body : t.confirmPilotOff.body) : ""}
        confirmLabel={panel?.kind === "pilot" ? (panel.pilot ? t.confirmPilotOn.confirm : t.confirmPilotOff.confirm) : ""}
        onConfirm={() => panel?.kind === "pilot" && void update(panel.row, { pilot: panel.pilot }, panel.pilot ? t.pilotOn(panel.row.name) : t.pilotOff(panel.row.name), true)}
        busy={busy}
        error={confirmError}
        danger={panel?.kind === "pilot" && !panel.pilot}
        testId="stores-confirm-pilot"
      />

      <ConfirmSheet
        open={panel?.kind === "deactivate"}
        onClose={close}
        kicker={t.title}
        title={panel?.kind === "deactivate" ? t.confirmDeactivate.title(panel.row.name) : ""}
        body={t.confirmDeactivate.body}
        confirmLabel={t.confirmDeactivate.confirm}
        onConfirm={() => panel?.kind === "deactivate" && void update(panel.row, { active: false }, t.deactivated(panel.row.name), true)}
        busy={busy}
        error={confirmError}
        danger
        testId="stores-confirm-deactivate"
      />
    </section>
  );
}

function StoreFormSheet({
  panel,
  onClose,
  onSaved,
  onUnchanged,
}: {
  panel: { kind: "create" } | { kind: "edit"; row: AdminStoreRow } | null;
  onClose: () => void;
  onSaved: (row: AdminStoreRow) => void;
  onUnchanged: () => void;
}) {
  const copy = useManageCopy();
  const t = copy.stores;
  const f = t.form;
  const { api } = useStaff();
  const [draft, setDraft] = useState<StoreDraft>(EMPTY_STORE_DRAFT);
  const [idTouched, setIdTouched] = useState(false);
  const [issues, setIssues] = useState<Issues<StoreField>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const issueText = useIssueText(issues, t.issues);
  const editing = panel?.kind === "edit" ? panel.row : null;

  useEffect(() => {
    if (!panel) return;
    setDraft(panel.kind === "edit" ? draftFromStore(panel.row) : EMPTY_STORE_DRAFT);
    setIdTouched(false);
    setIssues({});
    setError(null);
    setBusy(false);
  }, [panel]);

  const change = (patch: Partial<StoreDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setIssues((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch) as StoreField[]) delete next[key];
      return next;
    });
  };

  const submit = async () => {
    setError(null);
    if (!panel) return;
    const fail = (fields: Readonly<Record<string, string>>, text: string) => {
      haptics.warn();
      const fromServer = issuesFromServer(fields, STORE_FIELD_PATHS);
      setIssues(fromServer);
      if (!hasIssues(fromServer)) setError(text);
    };
    if (panel.kind === "create") {
      const checked = checkNewStore(draft);
      if (!checked.ok) {
        haptics.warn();
        setIssues(checked.issues);
        return;
      }
      setBusy(true);
      const result = await api.call("admin.createStore", { body: checked.value });
      setBusy(false);
      if (result.ok) onSaved(result.data.store);
      else fail(result.error.fields, result.error.code === "conflict" ? t.conflict : staffErrorText(result.error));
      return;
    }
    const checked = checkStoreChanges(panel.row, draft);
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
    const result = await api.call("admin.updateStore", { params: { id: panel.row.id }, body: checked.value });
    setBusy(false);
    if (result.ok) onSaved(result.data.store);
    else fail(result.error.fields, result.error.code === "conflict" ? t.conflict : staffErrorText(result.error));
  };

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
      testId="stores-form"
    >
      <StaffField
        label={f.name}
        value={draft.name}
        onChange={(name) => change(editing || idTouched ? { name } : { name, id: slugFromName(name) })}
        testId="stores-form-name"
        autoComplete="off"
        maxLength={80}
        error={issueText("name")}
      />
      {editing ? (
        <div className="staff-hint">
          <span className="manage-mono">{editing.id}</span> · {f.idFixed}
        </div>
      ) : (
        <StaffField
          label={f.id}
          value={draft.id}
          onChange={(id) => {
            setIdTouched(true);
            change({ id: id.toLowerCase() });
          }}
          testId="stores-form-id"
          plain
          autoComplete="off"
          maxLength={40}
          hint={f.idHint}
          error={issueText("id")}
        />
      )}
      <StaffField label={f.city} value={draft.city} onChange={(city) => change({ city })} testId="stores-form-city" autoComplete="off" maxLength={80} error={issueText("city")} />
      <Toggle label={f.pilot} hint={f.pilotHint} checked={draft.pilot} onChange={(pilot) => change({ pilot })} testId="stores-form-pilot" />
      <StaffField
        label={f.sortOrder}
        value={draft.sortOrder}
        onChange={(sortOrder) => change({ sortOrder })}
        testId="stores-form-sort"
        inputMode="numeric"
        autoComplete="off"
        maxLength={7}
        hint={editing ? undefined : f.sortOrderHint}
        error={issueText("sortOrder")}
      />
      <StaffField
        label={`${f.odoo} · ${copy.common.optional}`}
        value={draft.odooPosConfigId}
        onChange={(odooPosConfigId) => change({ odooPosConfigId })}
        testId="stores-form-odoo"
        inputMode="numeric"
        autoComplete="off"
        maxLength={10}
        hint={f.odooHint}
        error={issueText("odooPosConfigId")}
      />
    </FormSheet>
  );
}
