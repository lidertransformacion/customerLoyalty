import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { AuditAction, AuditRow } from "@/src/contract/api";

import type { ApiFailure } from "../../core/api";
import { haptics } from "../../core/haptics";
import { staffErrorText, useStaffCopy } from "../../staff/i18n/es";
import { useStaff } from "../../staff/session";
import { StaffField } from "../../staff/ui/field";
import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { useConfig } from "../../state/config";
import { useStoreName } from "../ui/stores";
import { activeFilterCount, appendRows, auditQuery, detailKey, detailPairs, EMPTY_AUDIT_FILTERS, groupedActions, shortId, type AuditFilterField, type AuditFilters, type DetailLabels } from "./core/audit";
import type { Issues } from "./core/forms";
import { ChoicePills, DateField, Empty, FormSheet, ManageHeader, Tag, useFormatDayTime, useIssueText, useLoad, useManageCopy } from "./ui";

/** Auditoría: who did what, filtered by action, person, member and dates. Filters stay in this screen's state. */

type State = { status: "loading" } | { status: "error"; error: ApiFailure } | { status: "ready"; rows: AuditRow[]; cursor: string | null; more: "idle" | "busy" | ApiFailure };

export function AuditScreen() {
  const copy = useManageCopy();
  const t = copy.audit;
  const roles = useStaffCopy().common.roles;
  const { api } = useStaff();
  const formatDayTime = useFormatDayTime();
  const storeName = useStoreName();
  const { stores } = useConfig();
  const detailLabels = useMemo<DetailLabels>(() => {
    // a store's slug reads as its name ("calle-93" → "Calle 93") wherever it shows up as a value
    const storeNames = Object.fromEntries(stores.map((store) => [store.id, store.name]));
    return { ...t.details, values: { ...t.details.values, ...storeNames }, when: (iso) => formatDayTime(iso) };
  }, [stores, t.details, formatDayTime]);
  const staff = useLoad((signal) => api.call("admin.listStaff", { signal }));
  const [applied, setApplied] = useState<AuditFilters>(EMPTY_AUDIT_FILTERS);
  const [state, setState] = useState<State>({ status: "loading" });
  const [round, setRound] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    const query = auditQuery(applied);
    if (!query.ok) return;
    const abort = new AbortController();
    controller.current = abort;
    setState({ status: "loading" });
    void api.call("admin.listAudit", { query: query.value, signal: abort.signal }).then((result) => {
      if (abort.signal.aborted) return;
      setState(result.ok ? { status: "ready", rows: result.data.items, cursor: result.data.nextCursor, more: "idle" } : { status: "error", error: result.error });
    });
    return () => abort.abort();
  }, [api, applied, round]);

  const loadMore = useCallback(async () => {
    if (state.status !== "ready" || !state.cursor || state.more === "busy") return;
    const query = auditQuery(applied, state.cursor);
    if (!query.ok) return;
    setState({ ...state, more: "busy" });
    const result = await api.call("admin.listAudit", { query: query.value, signal: controller.current?.signal });
    if (controller.current?.signal.aborted) return;
    setState((current) =>
      current.status !== "ready"
        ? current
        : result.ok
          ? { status: "ready", rows: appendRows(current.rows, result.data.items), cursor: result.data.nextCursor, more: "idle" }
          : { ...current, more: result.error },
    );
  }, [api, applied, state]);

  const count = activeFilterCount(applied);
  const people = staff.load.status === "ready" ? staff.load.data.items : [];

  return (
    <section className="manage" data-testid="manage-audit">
      <ManageHeader title={t.title} lead={t.lead} action={{ label: count > 0 ? t.filtersCount(count) : t.filters, onClick: () => setSheetOpen(true), testId: "audit-filters" }} />

      {count > 0 ? (
        <Press type="button" quiet className="manage-action" style={{ alignSelf: "flex-start" }} onClick={() => setApplied(EMPTY_AUDIT_FILTERS)} data-testid="audit-clear">
          {t.clear}
        </Press>
      ) : null}

      {state.status === "loading" ? (
        <div className="manage-list single" aria-busy="true" data-testid="audit-loading">
          {[0, 1, 2, 3].map((index) => (
            <Glass key={index} flat className="manage-card manage-skeleton" style={{ minHeight: 64 }}>
              <span className="sr-only">{copy.common.loading}</span>
            </Glass>
          ))}
        </div>
      ) : state.status === "error" ? (
        <Glass flat className="manage-card manage-error" role="alert" data-testid="audit-error">
          <p>{staffErrorText(state.error)}</p>
          <Press type="button" className="ghost-button manage-small-button" onClick={() => setRound((value) => value + 1)} data-testid="audit-retry">
            {copy.common.retry}
          </Press>
        </Glass>
      ) : state.rows.length === 0 ? (
        <Empty testId="audit-empty">{t.empty}</Empty>
      ) : (
        <Glass flat className="manage-card" style={{ padding: 4 }} data-testid="audit-list">
          {state.rows.map((row, index) => {
            const pairs = detailPairs(row.details, detailLabels);
            const actor =
              row.actorType === "staff"
                ? `${row.actorName ?? shortId(row.actorId)}${row.actorRole ? ` · ${roles[row.actorRole]}` : ""}`
                : row.actorType === "member"
                  ? `${t.actors.member} ${shortId(row.actorId)}`
                  : t.actors.system;
            return (
              <div key={row.id} className="manage-audit-row" style={index > 0 ? { borderTop: "1px solid var(--line-soft)" } : undefined} data-testid={`audit-row-${row.id}`}>
                <div className="manage-audit-when">{formatDayTime(row.at)}</div>
                <div style={{ minWidth: 0 }}>
                  <div className="manage-card-line" style={{ fontWeight: 500 }}>
                    {t.actions[row.action] ?? row.action}
                  </div>
                  <div className="manage-card-sub">{actor}</div>
                </div>
                <div style={{ minWidth: 0 }}>
                  {row.targetType ? (
                    <div className="manage-card-sub" title={row.targetId ?? undefined}>
                      {t.target(t.targets[row.targetType] ?? detailKey(row.targetType, detailLabels), shortId(row.targetId))}
                      {row.storeId ? ` · ${storeName(row.storeId)}` : ""}
                    </div>
                  ) : null}
                  {pairs.length > 0 ? (
                    <div className="manage-audit-details">
                      {pairs.map(([key, value]) => `${key}: ${value}`).join(" · ")}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </Glass>
      )}

      {state.status === "ready" && state.rows.length > 0 ? (
        state.cursor ? (
          <Press type="button" className="ghost-button manage-small-button" style={{ alignSelf: "center" }} disabled={state.more === "busy"} onClick={() => void loadMore()} data-testid="audit-more">
            {state.more === "busy" ? copy.common.loading : copy.common.loadMore}
          </Press>
        ) : (
          <div className="staff-hint" style={{ textAlign: "center" }}>{t.end}</div>
        )
      ) : null}
      {state.status === "ready" && typeof state.more === "object" ? <div className="staff-error">{staffErrorText(state.more)}</div> : null}

      <AuditFiltersSheet
        open={sheetOpen}
        initial={applied}
        people={people.map((person) => ({ value: person.id, label: person.name }))}
        onClose={() => setSheetOpen(false)}
        onApply={(filters) => {
          setSheetOpen(false);
          setApplied(filters);
        }}
      />
    </section>
  );
}

function AuditFiltersSheet({
  open,
  initial,
  people,
  onClose,
  onApply,
}: {
  open: boolean;
  initial: AuditFilters;
  people: { value: string; label: string }[];
  onClose: () => void;
  onApply: (filters: AuditFilters) => void;
}) {
  const copy = useManageCopy();
  const t = copy.audit;
  const [draft, setDraft] = useState<AuditFilters>(initial);
  const [issues, setIssues] = useState<Issues<AuditFilterField>>({});
  const issueText = useIssueText(issues, t.issues);
  const groups = useMemo(() => groupedActions(), []);

  useEffect(() => {
    if (!open) return;
    setDraft(initial);
    setIssues({});
  }, [open, initial]);

  const change = (patch: Partial<AuditFilters>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setIssues({});
  };

  const apply = () => {
    const checked = auditQuery(draft);
    if (!checked.ok) {
      haptics.warn();
      setIssues(checked.issues);
      return;
    }
    onApply(draft);
  };

  return (
    <FormSheet open={open} onClose={onClose} kicker={t.title} title={t.filters} error={null} submitLabel={t.apply} busy={false} onSubmit={apply} testId="audit-form">
      <ChoicePills
        label={t.person}
        options={[{ value: "", label: t.anyPerson }, ...people]}
        value={draft.actorId ?? ""}
        onChange={(actorId) => change({ actorId: actorId || null })}
        testId="audit-form-person"
      />
      <StaffField label={t.member} value={draft.memberId} onChange={(memberId) => change({ memberId })} testId="audit-form-member" plain autoComplete="off" maxLength={40} hint={t.memberHint} error={issueText("memberId")} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
        <DateField label={t.from} value={draft.from} onChange={(from) => change({ from })} testId="audit-form-from" error={issueText("from")} />
        <DateField label={t.to} value={draft.to} onChange={(to) => change({ to })} testId="audit-form-to" error={issueText("to")} />
      </div>
      <ChoicePills<string> label={t.action} options={[{ value: "", label: t.anyAction }]} value={draft.action ?? ""} onChange={() => change({ action: null })} testId="audit-form-action-any" />
      {groups.map((group) => (
        <ChoicePills<string>
          key={group.group}
          label={t.groups[group.group]}
          options={group.actions.map((action) => ({ value: action, label: t.actions[action] }))}
          value={draft.action}
          onChange={(action) => change({ action: action as AuditAction })}
          testId={`audit-form-action-${group.group}`}
        />
      ))}
      {draft.action ? (
        <div className="manage-tags">
          <Tag tone="ink">{t.actions[draft.action]}</Tag>
        </div>
      ) : null}
    </FormSheet>
  );
}
