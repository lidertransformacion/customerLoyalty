import { useEffect, useState } from "react";

import type { AdminOperationsResponse, AdminRedemptionRow, PurchaseView, StaffOpsRow } from "@/src/contract/api";

import { useStaffNotice } from "../../staff/shell";
import { useStaff } from "../../staff/session";
import { staffErrorText, useStaffCopy } from "../../staff/i18n/es";
import { Press } from "../../ui/press";
import { count, money, withSignCount } from "../core/numbers";
import { bogotaToday, dayLabel } from "../core/range";
import { FilterBar, usePanelFilter } from "../ui/filter";
import { AdminPage, Card, ErrorCard, LoadingGrid, SmallButton } from "../ui/kit";
import { useStoreName } from "../ui/stores";
import { DataTable } from "../ui/table";
import { useLoad } from "../ui/use-load";
import { FeedbackAlerts } from "./feedback-alerts";
import { ReasonSheet } from "./member-profile";

/** Operación (`/admin/operacion`): who did what at the counter, what to look at, and the corrections. */
/**
 * How the member's code reached the counter, for the Origen column. Only a code typed by hand is
 * flagged ("tecleado"); a USB reader is a reader, said neutrally. Read as a plain string so the
 * column already understands `scanner` before the contract names it.
 */
function inputTag(input: string | null | undefined): "keyboard" | "scanner" | null {
  if (input === "keyboard") return "keyboard";
  if (input === "scanner") return "scanner";
  return null;
}

export function OperationsSection() {
  const copy = useStaffCopy().admin;
  const { api } = useStaff();
  const panel = usePanelFilter();
  const load = useLoad((signal) => api.call("admin.operations", { query: panel.rangeQuery, signal }), panel.key);
  const data = load.data;
  return (
    <AdminPage kicker={copy.operations.kicker} title={copy.operations.title} testId="admin-operations">
      <FilterBar state={panel} tookMs={data?.scope.tookMs ?? null} />
      {load.status === "error" && !data ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
      {!data && load.status === "loading" ? <LoadingGrid tiles={0} charts={2} /> : null}
      {data ? (
        <div className={load.status === "loading" ? "adm-refreshing" : undefined}>
          {load.status === "error" ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
          <OperationsBody data={data} />
        </div>
      ) : null}
      {/* schema 6: «¿Cómo estuvo?» alerts to attend */}
      <div className="adm-grid" style={{ marginTop: 12 }}>
        <FeedbackAlerts />
      </div>
      <Lists rangeKey={panel.key} query={panel.rangeQuery} />
    </AdminPage>
  );
}

function OperationsBody({ data }: { data: AdminOperationsResponse }) {
  const copy = useStaffCopy().admin;
  const o = copy.operations;
  const c = o.cols;
  return (
    <div className="adm-grid">
      <Card title={o.team} sub={o.adjustments(count(data.adjustments.count), withSignCount(data.adjustments.netCerezas))} testId="admin-operations-team">
        {data.byStaff.length === 0 ? (
          <div className="adm-note">{copy.state.empty}</div>
        ) : (
          <DataTable<StaffOpsRow>
            dense
            testId="admin-operations-team-table"
            rows={data.byStaff}
            rowKey={(r) => r.staff.id}
            columns={[
              {
                key: "person",
                label: c.person,
                primary: true,
                render: (r) => (
                  <span>
                    <strong>{r.staff.name}</strong> <span className="adm-note">· {o.roles[r.role] ?? r.role}</span>
                  </span>
                ),
              },
              { key: "purchases", label: c.purchases, num: true, render: (r) => count(r.purchases) },
              { key: "amount", label: c.amount, num: true, render: (r) => money(r.amountCop) },
              { key: "how", label: c.how, num: true, hidePhone: true, render: (r) => `${count(r.byQr)} · ${count(r.byCedula)}` },
              { key: "reversals", label: c.reversals, num: true, render: (r) => count(r.reversals) },
              { key: "delivered", label: c.delivered, num: true, render: (r) => count(r.redemptionsDelivered) },
              { key: "atCounter", label: c.atCounter, num: true, hidePhone: true, render: (r) => `${count(r.redemptionsAtCounter)} · ${count(r.redemptionsByKeyboard)}` },
              { key: "voids", label: c.voids, num: true, render: (r) => count(r.voids) },
              { key: "searches", label: c.searches, num: true, hidePhone: true, render: (r) => `${count(r.typedSearches)} · ${count(r.searchesWithoutFollowUp)}` },
              { key: "idSeen", label: c.idSeen, num: true, hidePhone: true, render: (r) => count(r.idSeen) },
              {
                key: "flags",
                label: c.flags,
                render: (r) =>
                  r.flags.length === 0 ? (
                    <span className="adm-note">{o.noFlags}</span>
                  ) : (
                    <span className="adm-flags">
                      {r.flags.map((f) => (
                        <span key={f} className="adm-tag alert">
                          {o.flags[f]}
                        </span>
                      ))}
                    </span>
                  ),
              },
            ]}
          />
        )}
        <div className="adm-note" style={{ marginTop: 8 }}>
          «{c.searches}»: {o.searchesExplain}
        </div>
      </Card>

      <Card title={o.concentration} span="half" testId="admin-operations-concentration">
        {data.concentration.length === 0 ? (
          <div className="adm-note">{o.concentrationEmpty}</div>
        ) : (
          <ul className="adm-list">
            {data.concentration.map((x) => (
              <li key={`${x.staff.id}-${x.memberId}`}>{o.concentrationLine(x.staff.name, count(x.purchasesByStaff), count(x.purchasesTotal), x.memberFirstName, count(x.redemptionsByStaff))}</li>
            ))}
          </ul>
        )}
      </Card>
      <Card title={o.repeat} span="half" testId="admin-operations-repeat">
        {data.repeatPairs.length === 0 ? (
          <div className="adm-note">{o.repeatEmpty}</div>
        ) : (
          <ul className="adm-list">
            {data.repeatPairs.map((x) => (
              <li key={`${x.staff.id}-${x.memberId}`}>{o.repeatLine(x.staff.name, x.memberFirstName, count(x.purchases), money(x.amountCop))}</li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Purchases and redemptions, with the corrections                     */
/* ------------------------------------------------------------------ */

type ListQuery = { from: string; to: string; storeId?: string };

function Lists({ rangeKey, query }: { rangeKey: string; query: ListQuery }) {
  const copy = useStaffCopy().admin;
  const o = copy.operations;
  const p = copy.profile;
  const { api } = useStaff();
  const notify = useStaffNotice();
  const storeName = useStoreName();
  const year = Number(query.to.slice(0, 4));
  const [onlyVoided, setOnlyVoided] = useState(false);
  const [sheet, setSheet] = useState<{ kind: "void"; row: AdminRedemptionRow } | { kind: "reverse"; row: PurchaseView } | null>(null);
  const [purchasesMore, setPurchasesMore] = useState<{ items: PurchaseView[]; cursor: string | null } | null>(null);
  const [redemptionsMore, setRedemptionsMore] = useState<{ items: AdminRedemptionRow[]; cursor: string | null } | null>(null);

  const purchases = useLoad((signal) => api.call("admin.listPurchases", { query: { ...query, limit: 25 }, signal }), rangeKey);
  const redemptionsKey = `${rangeKey}|${onlyVoided}`;
  const redemptions = useLoad(
    (signal) => api.call("admin.listRedemptions", { query: { ...query, status: "consumed", limit: 25, ...(onlyVoided ? { voided: true } : {}) }, signal }),
    redemptionsKey,
  );
  useEffect(() => setPurchasesMore(null), [rangeKey]);
  useEffect(() => setRedemptionsMore(null), [redemptionsKey]);

  const purchaseRows = [...(purchases.data?.items ?? []), ...(purchasesMore?.items ?? [])];
  const purchaseCursor = purchasesMore ? purchasesMore.cursor : (purchases.data?.nextCursor ?? null);
  const redemptionRows = [...(redemptions.data?.items ?? []), ...(redemptionsMore?.items ?? [])];
  const redemptionCursor = redemptionsMore ? redemptionsMore.cursor : (redemptions.data?.nextCursor ?? null);

  const morePurchases = async () => {
    if (!purchaseCursor) return;
    const r = await api.call("admin.listPurchases", { query: { ...query, limit: 25, cursor: purchaseCursor } });
    if (!r.ok) return notify(staffErrorText(r.error));
    setPurchasesMore((prev) => ({ items: [...(prev?.items ?? []), ...r.data.items], cursor: r.data.nextCursor }));
  };
  const moreRedemptions = async () => {
    if (!redemptionCursor) return;
    const r = await api.call("admin.listRedemptions", { query: { ...query, status: "consumed", limit: 25, cursor: redemptionCursor, ...(onlyVoided ? { voided: true } : {}) } });
    if (!r.ok) return notify(staffErrorText(r.error));
    setRedemptionsMore((prev) => ({ items: [...(prev?.items ?? []), ...r.data.items], cursor: r.data.nextCursor }));
  };

  const at = (iso: string) => `${dayLabel(bogotaToday(new Date(iso)), copy.months, year)} · ${new Date(iso).toLocaleTimeString("es-CO", { timeZone: "America/Bogota", hour: "numeric", minute: "2-digit" })}`;
  const pc = o.purchaseCols;
  const rc = o.redemptionCols;

  return (
    <div className="adm-grid">
      <Card title={o.purchases} testId="admin-operations-purchases">
        {purchases.status === "error" && !purchases.data ? <ErrorCard error={purchases.error} onRetry={purchases.retry} testId="admin-operations-purchases-error" /> : null}
        {purchases.data ? (
          purchaseRows.length === 0 ? (
            <div className="adm-note">{o.noPurchases}</div>
          ) : (
            <DataTable<PurchaseView>
              dense
              testId="admin-operations-purchases-table"
              rows={purchaseRows}
              rowKey={(r) => r.id}
              columns={[
                { key: "when", label: pc.when, primary: true, render: (r) => at(r.createdAt) },
                { key: "store", label: pc.store, render: (r) => storeName(r.storeId) },
                { key: "member", label: pc.member, render: (r) => `${r.memberFirstName} ${r.memberLastInitial.replace(/\.$/, "")}. · •••• ${r.memberCedulaLast4}` },
                { key: "amount", label: pc.amount, num: true, render: (r) => money(r.amountCop) },
                { key: "by", label: pc.by, render: (r) => r.staff.name },
                { key: "how", label: pc.how, render: (r) => (r.identifiedBy === "qr" ? p.purchase.byQr : p.purchase.byCedula) },
                {
                  key: "status",
                  label: pc.status,
                  num: true,
                  render: (r) =>
                    r.status === "reversed" ? (
                      <span className="adm-tag quiet">{o.reversedTag}</span>
                    ) : r.reversible ? (
                      <SmallButton onClick={() => setSheet({ kind: "reverse", row: r })} testId={`ops-reverse-${r.id}`}>
                        {p.actions.reversePurchase}
                      </SmallButton>
                    ) : (
                      "—"
                    ),
                },
              ]}
            />
          )
        ) : purchases.status === "loading" ? (
          <div className="adm-skeleton" style={{ minHeight: 160 }} />
        ) : null}
        {purchaseCursor ? (
          <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
            <SmallButton onClick={morePurchases} testId="ops-purchases-more">
              {o.loadMore}
            </SmallButton>
          </div>
        ) : null}
      </Card>

      <Card
        title={o.redemptions}
        testId="admin-operations-redemptions"
        actions={
          <div className="adm-chips">
            <Press type="button" quiet className="adm-choice" aria-pressed={!onlyVoided} onClick={() => setOnlyVoided(false)} data-testid="ops-redemptions-all">
              {o.allRedemptions}
            </Press>
            <Press type="button" quiet className="adm-choice" aria-pressed={onlyVoided} onClick={() => setOnlyVoided(true)} data-testid="ops-redemptions-voided">
              {o.onlyVoided}
            </Press>
          </div>
        }
      >
        {redemptions.status === "error" && !redemptions.data ? <ErrorCard error={redemptions.error} onRetry={redemptions.retry} testId="admin-operations-redemptions-error" /> : null}
        {redemptions.data ? (
          redemptionRows.length === 0 ? (
            <div className="adm-note">{o.noRedemptions}</div>
          ) : (
            <DataTable<AdminRedemptionRow>
              dense
              testId="admin-operations-redemptions-table"
              rows={redemptionRows}
              rowKey={(r) => r.id}
              columns={[
                { key: "when", label: rc.when, primary: true, render: (r) => at(r.consumedAt ?? r.createdAt) },
                { key: "store", label: rc.store, render: (r) => (r.consumedStoreId ? storeName(r.consumedStoreId) : "—") },
                { key: "member", label: rc.member, render: (r) => r.memberName },
                { key: "reward", label: rc.reward, render: (r) => copy.rewards[r.rewardId] },
                { key: "value", label: rc.value, num: true, render: (r) => (r.valueCop === null || r.valueCop === undefined ? "—" : money(r.valueCop)) },
                { key: "by", label: rc.by, render: (r) => r.consumedBy?.name ?? "—" },
                {
                  key: "origin",
                  label: rc.origin,
                  render: (r) => (
                    <span>
                      {r.initiatedBy === "counter" ? p.redemption.counter : p.redemption.app}
                      {inputTag(r.presenceInput) === "keyboard" ? (
                        <span className="adm-tag alert" style={{ marginLeft: 6 }} data-input="keyboard">{o.keyboardTag}</span>
                      ) : inputTag(r.presenceInput) === "scanner" ? (
                        <span className="adm-tag quiet" style={{ marginLeft: 6 }} data-input="scanner">{o.scannerTag}</span>
                      ) : null}
                    </span>
                  ),
                },
                {
                  key: "status",
                  label: rc.status,
                  num: true,
                  render: (r) =>
                    r.voidedAt ? (
                      <span className="adm-tag quiet" title={r.voidReason ? copy.voidReasons[r.voidReason] : undefined}>
                        {o.voidedTag}
                        {r.voidedBy ? ` · ${r.voidedBy.name}` : ""}
                      </span>
                    ) : (
                      <SmallButton onClick={() => setSheet({ kind: "void", row: r })} testId={`ops-void-${r.id}`}>
                        {o.voidAction}
                      </SmallButton>
                    ),
                },
              ]}
            />
          )
        ) : redemptions.status === "loading" ? (
          <div className="adm-skeleton" style={{ minHeight: 160 }} />
        ) : null}
        {redemptionCursor ? (
          <div style={{ display: "flex", justifyContent: "center", marginTop: 12 }}>
            <SmallButton onClick={moreRedemptions} testId="ops-redemptions-more">
              {o.loadMore}
            </SmallButton>
          </div>
        ) : null}
      </Card>

      <ReasonSheet
        open={sheet?.kind === "void"}
        kind="void"
        onClose={() => setSheet(null)}
        run={(reason, note) =>
          sheet?.kind === "void" ? api.call("admin.voidRedemption", { params: { id: sheet.row.id }, body: { reason: reason as "other", ...(note ? { note } : {}) } }) : Promise.resolve(null)
        }
        onDone={() => {
          setSheet(null);
          notify(p.voided);
          setRedemptionsMore(null);
          redemptions.retry();
        }}
      />
      <ReasonSheet
        open={sheet?.kind === "reverse"}
        kind="reverse"
        onClose={() => setSheet(null)}
        run={(reason, note) =>
          sheet?.kind === "reverse" ? api.call("admin.reversePurchase", { params: { id: sheet.row.id }, body: { reason: reason as "other", ...(note ? { note } : {}) } }) : Promise.resolve(null)
        }
        onDone={() => {
          setSheet(null);
          notify(p.reversed);
          setPurchasesMore(null);
          purchases.retry();
        }}
      />
    </div>
  );
}
