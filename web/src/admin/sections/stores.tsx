import type { ReactNode } from "react";

import type { AdminOverviewResponse, Ratio } from "@/src/contract/api";

import { useStaff } from "../../staff/session";
import { useStaffCopy } from "../../staff/i18n/es";
import { csvFilename, toCsv } from "../core/csv";
import { count, money, percent, readRatio, share } from "../core/numbers";
import { downloadText } from "../ui/download";
import { FilterBar, usePanelFilter } from "../ui/filter";
import { AdminPage, Card, ErrorCard, LoadingGrid, SmallButton } from "../ui/kit";
import { useStoreName } from "../ui/stores";
import { CellBar } from "../ui/table";
import { useLoad } from "../ui/use-load";

type StoreRow = AdminOverviewResponse["byStore"][number];
type Metric = { key: string; label: string; note?: string; value: (s: StoreRow) => number | null; text: (s: StoreRow) => ReactNode; csv: (s: StoreRow) => string | number | null; bar?: boolean };

/**
 * Sedes (`/admin/sedes`): one table with a column per store on a laptop, one card per store on
 * a phone. From `admin.overview.byStore`; ratios are printed as they come (never summed).
 */
export function StoresSection() {
  const copy = useStaffCopy().admin;
  const { api } = useStaff();
  const panel = usePanelFilter();
  const storeName = useStoreName();
  const load = useLoad((signal) => api.call("admin.overview", { query: panel.rangeQuery, signal }), panel.key);
  const data = load.data;
  const cols = copy.stores.cols;

  const ratioText = (r: Ratio): ReactNode => {
    if (r.denominator === 0) return "—";
    const reading = readRatio(r, copy.of);
    if (reading.kind === "value") return `${reading.big} · ${reading.detail}`;
    return (
      <span>
        {reading.detail} <span className="adm-note">· {copy.state.insufficient}</span>
      </span>
    );
  };
  const ratioCsv = (r: Ratio) => `${r.numerator} de ${r.denominator}${r.sufficient && r.value !== null ? ` (${percent(r.value)})` : ""}`;
  const ticket = (s: StoreRow) => (s.purchases > 0 ? Math.round(s.purchaseAmountCop / s.purchases) : null);
  const qr = (s: StoreRow) => (s.purchases > 0 ? s.byQr / s.purchases : null);

  const metrics: Metric[] = [
    { key: "signups", label: cols.signups, value: (s) => s.signups, text: (s) => count(s.signups), csv: (s) => s.signups, bar: true },
    { key: "purchases", label: cols.purchases, value: (s) => s.purchases, text: (s) => count(s.purchases), csv: (s) => s.purchases, bar: true },
    { key: "amount", label: cols.amount, value: (s) => s.purchaseAmountCop, text: (s) => money(s.purchaseAmountCop), csv: (s) => s.purchaseAmountCop, bar: true },
    { key: "ticket", label: cols.ticket, value: ticket, text: (s) => money(ticket(s)), csv: ticket },
    { key: "buyers", label: cols.buyers, value: (s) => s.purchasingMembers, text: (s) => count(s.purchasingMembers), csv: (s) => s.purchasingMembers, bar: true },
    { key: "active30", label: cols.active30, note: cols.active30Note, value: () => null, text: (s) => ratioText(s.active30), csv: (s) => ratioCsv(s.active30) },
    { key: "fidelity", label: cols.fidelity, note: cols.fidelityNote, value: () => null, text: (s) => ratioText(s.fidelity), csv: (s) => ratioCsv(s.fidelity) },
    { key: "redemptions", label: cols.redemptions, value: (s) => s.redemptions, text: (s) => count(s.redemptions), csv: (s) => s.redemptions, bar: true },
    { key: "delivered", label: cols.delivered, value: (s) => s.redemptionValueCop, text: (s) => money(s.redemptionValueCop), csv: (s) => s.redemptionValueCop, bar: true },
    { key: "qr", label: cols.qr, value: qr, text: (s) => percent(qr(s)), csv: (s) => (qr(s) === null ? null : Math.round((qr(s) ?? 0) * 1000) / 10) },
  ];

  const download = () => {
    if (!data) return;
    const text = toCsv([cols.store, ...metrics.map((m) => m.label)], data.byStore.map((s) => [storeName(s.storeId), ...metrics.map((m) => m.csv(s))]));
    downloadText(csvFilename(["brujula", "sedes", data.scope.from, data.scope.to]), text);
  };

  return (
    <AdminPage
      kicker={copy.stores.kicker}
      title={copy.stores.title}
      testId="admin-stores"
      actions={
        <SmallButton onClick={download} disabled={!data} testId="admin-stores-csv">
          {copy.stores.download}
        </SmallButton>
      }
    >
      <FilterBar state={panel} tookMs={data?.scope.tookMs ?? null} />
      {load.status === "error" && !data ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
      {!data && load.status === "loading" ? <LoadingGrid tiles={0} charts={2} /> : null}
      {data ? (
        <div className={load.status === "loading" ? "adm-refreshing" : undefined}>
          {data.byStore.length === 0 ? (
            <Card testId="admin-stores-empty">
              <div className="adm-note">{copy.stores.noStores}</div>
            </Card>
          ) : (
            <>
              <Card testId="admin-stores-table">
                <div className="adm-table-wrap adm-wide-only">
                  <table className="adm-table">
                    <thead>
                      <tr>
                        <th scope="col">{" "}</th>
                        {data.byStore.map((s) => (
                          <th key={s.storeId} scope="col" className="num">
                            {storeName(s.storeId)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {metrics.map((m) => {
                        const max = Math.max(0, ...data.byStore.map((s) => m.value(s) ?? 0));
                        return (
                          <tr key={m.key}>
                            <th scope="row" style={{ color: "var(--ink)", fontSize: 13.5, borderBottom: "1px solid rgba(27,22,18,0.06)" }}>
                              {m.label}
                              {m.note ? <div className="adm-note" style={{ fontWeight: 400 }}>{m.note}</div> : null}
                            </th>
                            {data.byStore.map((s) => (
                              <td key={s.storeId} className="num">
                                {m.bar ? <CellBar value={m.text(s)} share={share(m.value(s) ?? 0, max)} /> : m.text(s)}
                              </td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="adm-phone-only" style={{ display: "grid", gap: 4 }}>
                  {data.byStore.map((s) => (
                    <div key={s.storeId} className="adm-store-card" data-testid={`admin-store-card-${s.storeId}`}>
                      <div className="adm-card-title">{storeName(s.storeId)}</div>
                      <ul className="adm-list">
                        {metrics.map((m) => (
                          <li key={m.key}>
                            <span className="adm-muted">{m.label}</span>
                            <strong style={{ textAlign: "right" }}>{m.text(s)}</strong>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </Card>
            </>
          )}
        </div>
      ) : null}
    </AdminPage>
  );
}
