import type { AdminOverviewResponse } from "@/src/contract/api";

import { useStaff } from "../../staff/session";
import { useStaffCopy } from "../../staff/i18n/es";
import { ColumnChart } from "../charts/columns";
import { ChartCard } from "../charts/frame";
import { LineChart } from "../charts/line";
import { granularityFor, groupDays, type Granularity } from "../core/chart-math";
import { csvFilename, toCsv } from "../core/csv";
import { axisCount, change, count, money, percent, share, shortCount, shortMoney } from "../core/numbers";
import { dayLabel, monthLabel } from "../core/range";
import { downloadText } from "../ui/download";
import { FilterBar, usePanelFilter } from "../ui/filter";
import { FidelityHeadline } from "../ui/fidelity";
import { AdminPage, Card, ErrorCard, LoadingGrid, LockIcon, RatioTile, SmallButton, Tile } from "../ui/kit";
import { useStoreName } from "../ui/stores";
import { CellBar, DataTable } from "../ui/table";
import { useLoad } from "../ui/use-load";

type Overview = AdminOverviewResponse;

/** Resumen (`/admin`): the business at a glance (design D 5.2). */
export function SummarySection() {
  const copy = useStaffCopy().admin;
  const { api } = useStaff();
  const panel = usePanelFilter();
  const load = useLoad((signal) => api.call("admin.overview", { query: panel.rangeQuery, signal }), panel.key);
  const data = load.data;

  // The previous period, day by day, only to draw it dashed under "Valor de compras".
  const prev = data?.previous ?? null;
  const prevKey = prev ? `${prev.from}|${prev.to}|${panel.filter.storeId ?? ""}` : "none";
  const prevLoad = useLoad(
    prev ? (signal) => api.call("admin.overview", { query: { from: prev.from, to: prev.to, ...(panel.filter.storeId ? { storeId: panel.filter.storeId } : {}) }, signal }) : null,
    prevKey,
  );

  const download = (kind: "day" | "store") => {
    if (!data) return;
    const c = copy.summary.csv;
    if (kind === "day") {
      const text = toCsv(
        [c.day, c.signups, c.purchases, c.amount, c.issued, c.redeemed, c.redemptions, c.value, c.cost, c.reversals, c.voids],
        data.byDay.map((d) => [d.date, d.signups, d.purchases, d.purchaseAmountCop, d.cerezasIssued, d.cerezasRedeemed, d.redemptions, d.redemptionValueCop, d.redemptionCostCop, d.reversals, d.voids]),
      );
      downloadText(csvFilename(["brujula", "resumen-por-dia", data.scope.from, data.scope.to, data.scope.storeId ?? ""]), text);
    } else {
      const text = toCsv(
        [c.store, c.signups, c.purchases, c.amount, c.buyers, c.byQr, c.byCedula, c.issued, c.redeemed, c.redemptions, c.value, c.reversals, c.voids, c.fidelity, c.active30],
        data.byStore.map((s) => [
          s.storeId,
          s.signups,
          s.purchases,
          s.purchaseAmountCop,
          s.purchasingMembers,
          s.byQr,
          s.byCedula,
          s.cerezasIssued,
          s.cerezasRedeemed,
          s.redemptions,
          s.redemptionValueCop,
          s.reversals,
          s.voids,
          `${s.fidelity.numerator} de ${s.fidelity.denominator}`,
          `${s.active30.numerator} de ${s.active30.denominator}`,
        ]),
      );
      downloadText(csvFilename(["brujula", "resumen-por-sede", data.scope.from, data.scope.to]), text);
    }
  };

  return (
    <AdminPage
      kicker={copy.summary.kicker}
      title={copy.summary.title}
      testId="admin-summary"
      actions={
        <>
          <SmallButton onClick={() => download("day")} disabled={!data} testId="admin-summary-csv-day">
            {copy.summary.downloads.byDay}
          </SmallButton>
          <SmallButton onClick={() => download("store")} disabled={!data} testId="admin-summary-csv-store">
            {copy.summary.downloads.byStore}
          </SmallButton>
        </>
      }
    >
      <FilterBar state={panel} tookMs={data?.scope.tookMs ?? null} />
      {load.status === "error" && !data ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
      {!data && load.status === "loading" ? <LoadingGrid /> : null}
      {data ? (
        <div className={load.status === "loading" ? "adm-refreshing" : undefined}>
          {load.status === "error" ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
          <SummaryBody data={data} previousDays={prevLoad.status === "ready" ? prevLoad.data.byDay : null} today={panel.today} />
        </div>
      ) : null}
    </AdminPage>
  );
}

function SummaryBody({ data, previousDays, today }: { data: Overview; previousDays: Overview["byDay"] | null; today: string }) {
  const copy = useStaffCopy().admin;
  const s = copy.summary;
  const t = data.totals;
  const p = data.previous;
  const year = Number(today.slice(0, 4));
  const vs = (current: number, previous: number | undefined) => (p ? change(current, previous ?? null, copy.state.same) : null);
  const provisional = data.now.exposure.provisional ? [copy.state.provisional] : [];

  return (
    <div className="adm-grid">
      <FidelityHeadline fidelity={data.fidelity} year={year} testId="admin-summary-fidelity" />

      <Tile label={s.tiles.members} value={count(data.now.members)} sub={s.tiles.membersCedula(count(data.now.membersCedulaSeen))} testId="admin-tile-members" />
      <Tile label={s.tiles.signups} value={count(t.signups)} change={vs(t.signups, p?.signups)} changeLabel={copy.state.vsPrevious} testId="admin-tile-signups" />
      <RatioTile label={s.tiles.active30} ratio={data.active30} testId="admin-tile-active30" />
      <Tile
        label={s.tiles.purchases}
        value={count(t.purchases)}
        sub={t.reversals > 0 ? s.tiles.reversals(count(t.reversals)) : s.tiles.buyers(count(data.purchasingMembers))}
        change={vs(t.purchases, p?.purchases)}
        changeLabel={copy.state.vsPrevious}
        testId="admin-tile-purchases"
      />
      <Tile label={s.tiles.amount} value={money(t.purchaseAmountCop)} change={vs(t.purchaseAmountCop, p?.purchaseAmountCop)} changeLabel={copy.state.vsPrevious} testId="admin-tile-amount" />
      {data.ticket.averageCop === null ? (
        <Tile label={s.tiles.ticket} value={copy.state.insufficient} muted sub={copy.state.nOf(count(data.ticket.purchases))} testId="admin-tile-ticket" />
      ) : (
        <Tile
          label={s.tiles.ticket}
          value={money(data.ticket.averageCop)}
          sub={`${s.tiles.ticketMedian(money(data.ticket.medianCop))} · ${copy.state.nOf(count(data.ticket.purchases))}`}
          testId="admin-tile-ticket"
        />
      )}
      <Tile label={s.tiles.issued} value={count(t.cerezasIssued)} change={vs(t.cerezasIssued, p?.cerezasIssued)} changeLabel={copy.state.vsPrevious} testId="admin-tile-issued" />
      <Tile label={s.tiles.redeemed} value={count(t.cerezasRedeemed)} change={vs(t.cerezasRedeemed, p?.cerezasRedeemed)} changeLabel={copy.state.vsPrevious} testId="admin-tile-redeemed" />
      <Tile
        label={s.tiles.redemptions}
        value={count(t.redemptions)}
        sub={t.voids > 0 ? s.tiles.voids(count(t.voids)) : undefined}
        change={vs(t.redemptions, p?.redemptions)}
        changeLabel={copy.state.vsPrevious}
        testId="admin-tile-redemptions"
      />
      <Tile label={s.tiles.delivered} value={money(t.redemptionValueCop)} sub={s.tiles.deliveredNote} tags={provisional} testId="admin-tile-delivered" />
      <Tile label={s.tiles.exposure} value={money(data.now.exposure.maxAtMenuCop)} sub={s.tiles.exposureNote} tags={provisional} testId="admin-tile-exposure" />
      <Tile label={s.tiles.topUps} value={copy.state.underConstruction} muted testId="admin-tile-topups" />
      <p className="adm-note adm-full" style={{ margin: "-4px 4px 0" }} data-testid="admin-summary-explain">
        {s.explain}
        {data.scope.storeId ? ` ${s.explainStore}` : ""}
      </p>

      <SummaryCharts data={data} previousDays={previousDays} year={year} />

      <StoresCard data={data} />

      <Card title={s.locked.title} testId="admin-summary-locked">
        <div className="adm-locked">
          {data.locked.map((key) => (
            <div key={key} className="adm-locked-item" data-testid={`admin-locked-${key}`}>
              <LockIcon />
              <div>
                <div style={{ fontWeight: 600 }}>{s.locked.items[key]}</div>
                <div className="adm-note">{copy.state.locked}</div>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

function bucketLabel(gran: Granularity, from: string, key: string, months: readonly string[], year: number): string {
  if (gran === "month") return monthLabel(key, months);
  return dayLabel(from, months, year);
}

function SummaryCharts({ data, previousDays, year }: { data: Overview; previousDays: Overview["byDay"] | null; year: number }) {
  const copy = useStaffCopy().admin;
  const c = copy.summary.charts;
  const gran = granularityFor(data.byDay.length);
  const buckets = groupDays(data.byDay, ["signups", "purchases", "purchaseAmountCop", "cerezasIssued", "cerezasRedeemed"], gran);
  const labels = buckets.map((b) => bucketLabel(gran, b.from, b.key, copy.months, year));
  const longLabel = (i: number) => {
    const b = buckets[i];
    if (!b) return "";
    if (gran === "week") return c.weekOf(dayLabel(b.from, copy.months, year));
    return labels[i] ?? "";
  };
  const per = gran === "day" ? c.byDay : gran === "week" ? c.byWeek : c.byMonth;
  const prevBuckets = previousDays && previousDays.length === data.byDay.length ? groupDays(previousDays, ["purchaseAmountCop"], gran) : null;
  const prevValues = prevBuckets && prevBuckets.length === buckets.length ? prevBuckets.map((b) => b.values.purchaseAmountCop) : null;
  const empty = data.totals.signups === 0 && data.totals.purchases === 0 && data.totals.cerezasIssued === 0 && data.totals.cerezasRedeemed === 0;

  if (empty) {
    return (
      <Card title={c.signupsPurchases} testId="admin-summary-empty">
        <div className="adm-note">{copy.state.empty}</div>
      </Card>
    );
  }

  return (
    <>
      <ChartCard
        title={c.signupsPurchases}
        sub={per}
        testId="admin-chart-signups"
        legend={[
          { label: c.signups, kind: "s2" },
          { label: c.purchases, kind: "s1" },
        ]}
        table={{ head: [copy.summary.csv.day, c.signups, c.purchases], rows: buckets.map((b, i) => [longLabel(i), count(b.values.signups), count(b.values.purchases)]) }}
      >
        <ColumnChart
          title={c.signupsPurchases}
          testId="admin-chart-signups-svg"
          labels={labels}
          integer
          series={[
            { key: "signups", label: c.signups, cls: "s2", values: buckets.map((b) => b.values.signups ?? 0) },
            { key: "purchases", label: c.purchases, cls: "s1", values: buckets.map((b) => b.values.purchases ?? 0) },
          ]}
          formatTick={shortCount}
          describe={(i) => (
            <>
              <strong>{longLabel(i)}</strong> · {c.signups}: <strong>{count(buckets[i]?.values.signups)}</strong> · {c.purchases}: <strong>{count(buckets[i]?.values.purchases)}</strong>
            </>
          )}
        />
      </ChartCard>

      <ChartCard
        title={c.amount}
        sub={per}
        testId="admin-chart-amount"
        legend={
          prevValues
            ? [
                { label: c.amountCurrent, kind: "line" },
                { label: c.amountPrevious, kind: "dashed" },
              ]
            : undefined
        }
        table={{
          head: prevValues ? [copy.summary.csv.day, c.amountCurrent, c.amountPrevious] : [copy.summary.csv.day, c.amount],
          rows: buckets.map((b, i) => (prevValues ? [longLabel(i), money(b.values.purchaseAmountCop), money(prevValues[i])] : [longLabel(i), money(b.values.purchaseAmountCop)])),
        }}
      >
        <LineChart
          title={c.amount}
          testId="admin-chart-amount-svg"
          labels={labels}
          values={buckets.map((b) => b.values.purchaseAmountCop)}
          previous={prevValues}
          formatTick={shortMoney}
          describe={(i) => (
            <>
              <strong>{longLabel(i)}</strong> · <strong>{money(buckets[i]?.values.purchaseAmountCop)}</strong>
              {prevValues ? (
                <>
                  {" "}
                  · {c.amountPrevious}: {money(prevValues[i])}
                </>
              ) : null}
            </>
          )}
        />
      </ChartCard>

      <ChartCard
        title={c.cerezas}
        sub={per}
        span="full"
        testId="admin-chart-cerezas"
        legend={[
          { label: c.issued, kind: "s1" },
          { label: c.redeemed, kind: "s2" },
        ]}
        table={{
          head: [copy.summary.csv.day, c.issued, c.redeemed],
          rows: buckets.map((b, i) => [longLabel(i), count(b.values.cerezasIssued), count(b.values.cerezasRedeemed)]),
        }}
      >
        <ColumnChart
          title={c.cerezas}
          testId="admin-chart-cerezas-svg"
          labels={labels}
          mode="diverging"
          integer
          height={240}
          series={[
            { key: "issued", label: c.issued, cls: "s1", values: buckets.map((b) => b.values.cerezasIssued ?? 0) },
            { key: "redeemed", label: c.redeemed, cls: "s2", values: buckets.map((b) => b.values.cerezasRedeemed ?? 0) },
          ]}
          formatTick={axisCount}
          describe={(i) => (
            <>
              <strong>{longLabel(i)}</strong> · {c.issued}: <strong>{count(buckets[i]?.values.cerezasIssued)}</strong> · {c.redeemed}: <strong>{count(buckets[i]?.values.cerezasRedeemed)}</strong>
            </>
          )}
        />
      </ChartCard>
    </>
  );
}

function StoresCard({ data }: { data: Overview }) {
  const copy = useStaffCopy().admin;
  const storeName = useStoreName();
  const cols = copy.stores.cols;
  const maxPurchases = Math.max(0, ...data.byStore.map((s) => s.purchases));
  const maxAmount = Math.max(0, ...data.byStore.map((s) => s.purchaseAmountCop));
  const maxRed = Math.max(0, ...data.byStore.map((s) => s.redemptions));
  type Row = Overview["byStore"][number];
  return (
    <Card title={copy.summary.stores} testId="admin-summary-stores">
      {data.byStore.length === 0 ? (
        <div className="adm-note">{copy.stores.noStores}</div>
      ) : (
        <DataTable<Row>
          testId="admin-summary-stores-table"
          rows={data.byStore}
          rowKey={(r) => r.storeId}
          columns={[
            { key: "store", label: cols.store, primary: true, render: (r) => <strong>{storeName(r.storeId)}</strong> },
            { key: "purchases", label: cols.purchases, num: true, render: (r) => <CellBar value={count(r.purchases)} share={share(r.purchases, maxPurchases)} /> },
            { key: "amount", label: cols.amount, num: true, render: (r) => <CellBar value={money(r.purchaseAmountCop)} share={share(r.purchaseAmountCop, maxAmount)} /> },
            { key: "buyers", label: cols.buyers, num: true, render: (r) => count(r.purchasingMembers) },
            { key: "redemptions", label: cols.redemptions, num: true, render: (r) => <CellBar value={count(r.redemptions)} share={share(r.redemptions, maxRed)} /> },
            { key: "qr", label: cols.qr, num: true, render: (r) => (r.purchases > 0 ? percent(r.byQr / r.purchases) : "—") },
          ]}
        />
      )}
    </Card>
  );
}

