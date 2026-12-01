import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import type { AdminCompositionResponse, AdminMemberListRow, MemberListSort, RecencyBand, VerificationLevel } from "@/src/contract/api";

import { useStaffNotice } from "../../staff/shell";
import { useStaff } from "../../staff/session";
import { staffErrorText, useStaffCopy } from "../../staff/i18n/es";
import { StaffField } from "../../staff/ui/field";
import { useConfig } from "../../state/config";
import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { Sheet } from "../../ui/sheet";
import { HBarChart } from "../charts/hbars";
import { activeFilterCount, columnOfSort, EMPTY_FILTERS, exportReasonValid, nextSort, searchKind, toggleIn, toRequestFilters, type MemberFilterState, type SortableColumn } from "../core/members";
import { count, money, percent, xOfY } from "../core/numbers";
import { bogotaToday, dayLabel } from "../core/range";
import { downloadText } from "../ui/download";
import { AdminPage, Card, ErrorCard, SmallButton } from "../ui/kit";
import { useStoreName } from "../ui/stores";
import { DataTable, type Column } from "../ui/table";
import { useLoad } from "../ui/use-load";
import { TierWatch } from "./tier-watch";

const PAGE = 50;

/**
 * What the list was showing, kept in memory only (never in storage or the URL), so coming back
 * from a profile finds the same search. It is gone on reload.
 */
let remembered: { search: string; filters: MemberFilterState; sort: MemberListSort } = { search: "", filters: EMPTY_FILTERS, sort: "created_desc" };

/** Clientes (`/admin/clientes`): the composition and the whole member list. */
export function MembersSection() {
  const copy = useStaffCopy().admin;
  return (
    <AdminPage kicker={copy.members.kicker} title={copy.members.title} testId="admin-members">
      <TierWatch />
      <Composition />
      <MemberList />
    </AdminPage>
  );
}

/* ------------------------------------------------------------------ */
/* The strip on top                                                    */
/* ------------------------------------------------------------------ */

function Composition() {
  const copy = useStaffCopy().admin;
  const { api } = useStaff();
  const storeName = useStoreName();
  const today = useMemo(() => bogotaToday(new Date()), []);
  const load = useLoad((signal) => api.call("admin.composition", { query: { to: today }, signal }), today);
  if (load.status === "error" && !load.data) return <ErrorCard error={load.error} onRetry={load.retry} testId="admin-composition-error" />;
  if (!load.data) {
    return (
      <div className="adm-grid">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="adm-skeleton adm-half" style={{ minHeight: 180 }} />
        ))}
      </div>
    );
  }
  const d: AdminCompositionResponse = load.data;
  const m = copy.members;
  const total = d.members;
  const pct = (n: number) => (total > 0 ? ` · ${percent(n / total)}` : "");
  const f = d.funnel;
  return (
    <div className="adm-grid">
      {/* schema 7: the cards replace the levels Rumbo, Travesía and Origen */}
      <Card title={m.composition.tiers} sub={m.composition.status(count(d.byStatus.active), count(d.byStatus.suspended))} span="half" testId="admin-composition-levels">
        <HBarChart
          title={m.composition.tiers}
          testId="admin-composition-levels-svg"
          rows={(["cafe", "plata", "oro", "negra"] as const).map((tier) => {
            const value = d.byTier?.[tier] ?? 0;
            return { key: tier, label: m.tiers[tier], value, valueText: `${count(value)}${pct(value)}` };
          })}
        />
      </Card>
      <Card title={m.composition.verification} span="half" testId="admin-composition-verification">
        <HBarChart
          title={m.composition.verification}
          testId="admin-composition-verification-svg"
          rows={d.byVerification.map((v) => ({ key: String(v.level), label: m.verification[v.level], value: v.members, valueText: `${count(v.members)}${pct(v.members)}` }))}
        />
      </Card>
      <Card title={m.composition.homeStore} span="half" testId="admin-composition-stores">
        <HBarChart
          title={m.composition.homeStore}
          testId="admin-composition-stores-svg"
          rows={d.byHomeStore.map((s) => ({ key: s.storeId ?? "none", label: storeName(s.storeId), value: s.members, valueText: `${count(s.members)}${pct(s.members)}`, cls: s.storeId ? "s1" : "s-muted" }))}
        />
      </Card>
      <Card title={m.composition.funnel} sub={m.composition.redeemed(xOfY(d.redeemedAmongPurchased.numerator, d.redeemedAmongPurchased.denominator, copy.of))} span="half" testId="admin-composition-funnel">
        <HBarChart
          title={m.composition.funnel}
          testId="admin-composition-funnel-svg"
          max={f.registered}
          rows={[
            { key: "registered", label: m.composition.registered, value: f.registered, valueText: count(f.registered) },
            { key: "purchased", label: m.composition.purchased, value: f.purchased, valueText: count(f.purchased), note: xOfY(f.purchased, f.registered, copy.of) },
            { key: "repeated", label: m.composition.repeated, value: f.repeated, valueText: count(f.repeated), note: xOfY(f.repeated, f.purchased, copy.of) },
          ]}
        />
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The list                                                            */
/* ------------------------------------------------------------------ */

function MemberList() {
  const copy = useStaffCopy().admin;
  const m = copy.members;
  const { api } = useStaff();
  const navigate = useNavigate();
  const notify = useStaffNotice();
  const storeName = useStoreName();
  const today = useMemo(() => bogotaToday(new Date()), []);
  const year = Number(today.slice(0, 4));

  const [search, setSearch] = useState(remembered.search);
  const [query, setQuery] = useState(remembered.search);
  const [filters, setFilters] = useState<MemberFilterState>(remembered.filters);
  const [sort, setSort] = useState<MemberListSort>(remembered.sort);
  const [sheet, setSheet] = useState<"filters" | "export" | null>(null);
  const [more, setMore] = useState<{ items: AdminMemberListRow[]; cursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  // The box searches a moment after typing stops.
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(search), 400);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    remembered = { search: query, filters, sort };
  }, [query, filters, sort]);

  const requestFilters = useMemo(() => toRequestFilters(query, filters), [query, filters]);
  const requestKey = JSON.stringify([requestFilters, sort]);
  const load = useLoad((signal) => api.call("admin.listMembers", { body: { filters: requestFilters, sort, limit: PAGE }, signal }), requestKey);

  useEffect(() => setMore(null), [requestKey]);

  const first = load.data;
  const rows = useMemo(() => [...(first?.items ?? []), ...(more?.items ?? [])], [first, more]);
  const nextCursor = more ? more.cursor : (first?.nextCursor ?? null);
  const total = first?.total ?? null;

  const loadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    const result = await api.call("admin.listMembers", { body: { filters: requestFilters, sort, limit: PAGE, cursor: nextCursor } });
    setLoadingMore(false);
    if (!result.ok) {
      notify(staffErrorText(result.error));
      return;
    }
    setMore((prev) => ({ items: [...(prev?.items ?? []), ...result.data.items], cursor: result.data.nextCursor }));
  };

  const sorted = columnOfSort(sort);
  const sortable = (column: SortableColumn, label: string) => ({
    pressed: sorted === column,
    onPress: () => setSort((s) => nextSort(s, column)),
    testId: `members-sort-${column}`,
    label: m.sortBy(label),
  });
  const c = m.columns;
  const open = (row: AdminMemberListRow) => navigate(`/admin/clientes/${row.id}`);
  const dateOf = (iso: string | null) => (iso ? dayLabel(bogotaToday(new Date(iso)), copy.months, year) : m.never);

  const columns: Column<AdminMemberListRow>[] = [
    {
      key: "name",
      label: c.name,
      primary: true,
      sort: sortable("name", c.name),
      render: (r) => (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Press type="button" quiet className="adm-link" onClick={() => open(r)} data-testid={`member-open-${r.id}`}>
            {r.name}
          </Press>
          {r.isTest ? <span className="adm-tag quiet">{m.test}</span> : null}
          {r.status !== "active" ? <span className="adm-tag alert">{m.statuses[r.status]}</span> : null}
        </span>
      ),
    },
    { key: "cedula", label: c.cedula, render: (r) => <span className="muted">{r.cedulaMasked}</span> },
    { key: "store", label: c.store, hidePhone: true, render: (r) => storeName(r.homeStoreId) },
    { key: "level", label: c.level, render: (r) => m.tiers[r.tier ?? "cafe"] },
    { key: "verification", label: c.verification, hidePhone: true, render: (r) => m.verificationShort[r.verificationLevel] },
    { key: "cerezas", label: c.cerezas, num: true, sort: sortable("cerezas", c.cerezas), render: (r) => count(r.cerezas) },
    { key: "purchases", label: c.purchases, num: true, hidePhone: true, sort: sortable("purchases", c.purchases), render: (r) => count(r.purchases) },
    { key: "amount", label: c.amount, num: true, hidePhone: true, sort: sortable("amount", c.amount), render: (r) => money(r.purchaseAmountCop) },
    { key: "last", label: c.lastPurchase, num: true, sort: sortable("lastPurchase", c.lastPurchase), render: (r) => dateOf(r.lastPurchaseAt) },
    { key: "redemptions", label: c.redemptions, num: true, hidePhone: true, render: (r) => count(r.redemptions) },
    { key: "redeemedCerezas", label: c.redeemedCerezas, num: true, hidePhone: true, sort: sortable("redeemed", c.redeemedCerezas), render: (r) => count(r.cerezasRedeemed) },
    { key: "redeemedValue", label: c.redeemedValue, num: true, hidePhone: true, render: (r) => money(r.redeemedValueCop) },
    { key: "topUps", label: c.topUps, hidePhone: true, render: (r) => <span className="muted">{r.topUpsCop === null ? copy.state.underConstruction : money(r.topUpsCop)}</span> },
  ];

  const filterCount = activeFilterCount(filters);
  const kind = searchKind(search);

  return (
    <>
      <Glass flat className="adm-card" data-testid="admin-member-list">
        <div className="adm-search">
          <div className="grow">
            <StaffField label={m.search} value={search} onChange={setSearch} type="search" plain testId="members-search" hint={m.searchHint[kind]} />
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "flex-start", paddingTop: 4 }}>
            <SmallButton onClick={() => setSheet("filters")} testId="members-filters">
              {filterCount ? m.filtersCount(filterCount) : m.filters}
            </SmallButton>
            {search || filterCount ? (
              <SmallButton
                onClick={() => {
                  setSearch("");
                  setQuery("");
                  setFilters(EMPTY_FILTERS);
                }}
                testId="members-clear"
              >
                {m.clear}
              </SmallButton>
            ) : null}
            <SmallButton onClick={() => setSheet("export")} testId="members-export" ink>
              {m.export.button}
            </SmallButton>
          </div>
        </div>

        <div className="adm-card-head" style={{ marginTop: 14, marginBottom: 4 }}>
          <h2 className="adm-card-title" data-testid="members-total">
            {total === null ? " " : total === 1 ? m.totalOne : m.total(count(total))}
          </h2>
          {total !== null && rows.length < total ? <div className="adm-note">{m.shown(count(rows.length), count(total))}</div> : null}
        </div>

        {load.status === "error" && !first ? <ErrorCard error={load.error} onRetry={load.retry} testId="members-error" /> : null}
        {!first && load.status === "loading" ? <div className="adm-skeleton" style={{ minHeight: 320 }} data-testid="admin-loading" /> : null}
        {first ? (
          <div className={load.status === "loading" ? "adm-refreshing" : undefined}>
            {rows.length === 0 ? (
              <div className="adm-note" data-testid="members-empty">
                {m.noResults}
              </div>
            ) : (
              <DataTable dense testId="members-table" rows={rows} rowKey={(r) => r.id} columns={columns} onRowClick={open} rowTestId={(r) => `member-row-${r.id}`} caption={m.title} />
            )}
            {nextCursor ? (
              <div style={{ display: "flex", justifyContent: "center", marginTop: 14 }}>
                <SmallButton onClick={loadMore} disabled={loadingMore} testId="members-more">
                  {loadingMore ? copy.state.loading : m.loadMore}
                </SmallButton>
              </div>
            ) : null}
          </div>
        ) : null}
      </Glass>

      <FilterSheet open={sheet === "filters"} onClose={() => setSheet(null)} value={filters} onApply={(f) => setFilters(f)} />
      <ExportSheet
        open={sheet === "export"}
        onClose={() => setSheet(null)}
        run={async (reason) => {
          const result = await api.call("admin.exportMembers", { body: { filters: requestFilters, sort, reason } });
          if (!result.ok) return staffErrorText(result.error);
          downloadText(result.data.filename, result.data.csv);
          notify(result.data.truncated ? m.export.truncated(count(result.data.rows)) : m.export.done(count(result.data.rows)));
          setSheet(null);
          return null;
        }}
      />
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Sheets                                                              */
/* ------------------------------------------------------------------ */

const ACTIVITY: RecencyBand[] = ["active", "at_risk", "dormant", "lost", "never"];
const VERIFICATION: VerificationLevel[] = [0, 1, 2];

function FilterSheet({ open, onClose, value, onApply }: { open: boolean; onClose: () => void; value: MemberFilterState; onApply: (f: MemberFilterState) => void }) {
  const copy = useStaffCopy().admin;
  const m = copy.members;
  const l = m.filterLabels;
  const { stores } = useConfig();
  const storeName = useStoreName();
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    if (open) setDraft(value);
  }, [open, value]);
  const set = (patch: Partial<MemberFilterState>) => setDraft((d) => ({ ...d, ...patch }));
  const choice = (testId: string, pressed: boolean, label: string, onClick: () => void) => (
    <Press key={testId} type="button" quiet className="adm-choice" aria-pressed={pressed} onClick={onClick} data-testid={testId}>
      {label}
    </Press>
  );

  return (
    <Sheet open={open} onClose={onClose} kicker={m.kicker} title={m.filtersTitle}>
      <div className="adm-form">
        <div className="adm-form-group">
          <div className="adm-form-label">{l.store}</div>
          <div className="adm-chips">
            {choice("members-filter-store-all", draft.homeStoreId === null, l.any, () => set({ homeStoreId: null }))}
            {stores.map((s) => choice(`members-filter-store-${s.id}`, draft.homeStoreId === s.id, storeName(s.id), () => set({ homeStoreId: s.id })))}
          </div>
        </div>
        <div className="adm-form-group">
          <div className="adm-form-label">{l.verification}</div>
          <div className="adm-chips">
            {VERIFICATION.map((v) => choice(`members-filter-verification-${v}`, draft.verificationLevels.includes(v), m.verification[v], () => set({ verificationLevels: toggleIn(draft.verificationLevels, v) })))}
          </div>
        </div>
        <div className="adm-form-group">
          <div className="adm-form-label">{l.status}</div>
          <div className="adm-chips">
            {(["active", "suspended"] as const).map((s) => choice(`members-filter-status-${s}`, draft.statuses.includes(s), m.statuses[s], () => set({ statuses: toggleIn(draft.statuses, s) })))}
          </div>
        </div>
        <div className="adm-form-group">
          <div className="adm-form-label">{l.activity}</div>
          <div className="adm-chips">
            {ACTIVITY.map((a) => choice(`members-filter-activity-${a}`, draft.activity.includes(a), m.activity[a], () => set({ activity: toggleIn(draft.activity, a) })))}
          </div>
        </div>
        <div className="adm-form-group">
          <div className="adm-form-label">{l.joined}</div>
          <div className="adm-row-2">
            <label className="adm-form-group">
              <span className="adm-note">{l.joinedFrom}</span>
              <input type="date" className="adm-date" value={draft.joinedFrom} onChange={(e) => set({ joinedFrom: e.target.value })} data-testid="members-filter-joined-from" />
            </label>
            <label className="adm-form-group">
              <span className="adm-note">{l.joinedTo}</span>
              <input type="date" className="adm-date" value={draft.joinedTo} onChange={(e) => set({ joinedTo: e.target.value })} data-testid="members-filter-joined-to" />
            </label>
          </div>
        </div>
        <div className="adm-form-group">
          <div className="adm-form-label">{l.contact}</div>
          <div className="adm-chips">
            {choice("members-filter-contact-any", draft.hasContact === null, l.any, () => set({ hasContact: null }))}
            {choice("members-filter-contact-yes", draft.hasContact === true, l.withContact, () => set({ hasContact: true }))}
            {choice("members-filter-contact-no", draft.hasContact === false, l.withoutContact, () => set({ hasContact: false }))}
          </div>
        </div>
        <div className="adm-form-group">
          <div className="adm-form-label">{l.redeemed}</div>
          <div className="adm-chips">
            {choice("members-filter-redeemed-any", draft.hasRedeemed === null, l.any, () => set({ hasRedeemed: null }))}
            {choice("members-filter-redeemed-yes", draft.hasRedeemed === true, l.hasRedeemed, () => set({ hasRedeemed: true }))}
            {choice("members-filter-redeemed-no", draft.hasRedeemed === false, l.notRedeemed, () => set({ hasRedeemed: false }))}
          </div>
        </div>
        <StaffField label={l.minCerezas} value={draft.minCerezas} onChange={(v) => set({ minCerezas: v.replace(/[^\d.]/g, "") })} inputMode="numeric" testId="members-filter-min-cerezas" />
        <div className="adm-chips">{choice("members-filter-include-test", draft.includeTest, l.includeTest, () => set({ includeTest: !draft.includeTest }))}</div>
        <div className="adm-sheet-actions">
          <Press
            type="button"
            className="ink-button"
            onClick={() => {
              onApply(draft);
              onClose();
            }}
            data-testid="members-filter-apply"
          >
            {m.applyFilters}
          </Press>
          <Press
            type="button"
            className="ghost-button"
            onClick={() => {
              onApply(EMPTY_FILTERS);
              onClose();
            }}
            data-testid="members-filter-reset"
          >
            {m.resetFilters}
          </Press>
        </div>
      </div>
    </Sheet>
  );
}

function ExportSheet({ open, onClose, run }: { open: boolean; onClose: () => void; run: (reason: string) => Promise<string | null> }) {
  const e = useStaffCopy().admin.members.export;
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setReason("");
      setError(null);
    }
  }, [open]);
  const submit = async () => {
    if (!exportReasonValid(reason)) {
      setError(e.reasonShort);
      return;
    }
    setBusy(true);
    setError(await run(reason.trim()));
    setBusy(false);
  };
  return (
    <Sheet open={open} onClose={onClose} kicker={e.button} title={e.title}>
      <div className="adm-form">
        <p className="adm-note" style={{ margin: 0 }}>
          {e.scope}
        </p>
        <label className="adm-form-group">
          <span className="adm-form-label">{e.question}</span>
          <textarea className="adm-textarea" value={reason} maxLength={300} placeholder={e.placeholder} onChange={(ev) => setReason(ev.target.value)} data-testid="members-export-reason" />
        </label>
        {error ? (
          <div className="staff-error" role="alert" data-testid="members-export-error">
            {error}
          </div>
        ) : null}
        <div className="staff-notice" style={{ marginTop: 0 }}>
          {e.notice}
        </div>
        <Press type="button" className="ink-button" disabled={busy} onClick={submit} data-testid="members-export-go">
          {busy ? e.going : e.go}
        </Press>
      </div>
    </Sheet>
  );
}

