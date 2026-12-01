import type { AdminLoyaltyResponse, DurationStat, Ratio, RecencyBand } from "@/src/contract/api";

import { useStaff } from "../../staff/session";
import { useStaffCopy } from "../../staff/i18n/es";
import { ChartCard } from "../charts/frame";
import { HeatGrid } from "../charts/heat";
import { LineChart } from "../charts/line";
import { StackedBar, type StackPart } from "../charts/stacked";
import { count, decimal, percent, readRatio, xOfY } from "../core/numbers";
import { dayLabel, monthLabel } from "../core/range";
import { FidelityHeadline } from "../ui/fidelity";
import { FilterBar, usePanelFilter } from "../ui/filter";
import { AdminPage, Card, ErrorCard, LoadingGrid, RatioTile, Tile } from "../ui/kit";
import { useStoreName } from "../ui/stores";
import { DataTable } from "../ui/table";
import { useLoad } from "../ui/use-load";

const BANDS: RecencyBand[] = ["active", "at_risk", "dormant", "lost", "never"];
const BAND_CLASS = { active: "seq0", at_risk: "seq1", dormant: "seq2", lost: "seq3", never: "seq4" } as const;
/** The line of the weekly rate is drawn from 8 sufficient points (design D 1.3). */
const TREND_MIN_POINTS = 8;

/** Fidelidad (`/admin/fidelidad`): who comes back. Uses only the end date and the store. */
export function LoyaltySection() {
  const copy = useStaffCopy().admin;
  const { api } = useStaff();
  const panel = usePanelFilter();
  const load = useLoad((signal) => api.call("admin.loyalty", { query: panel.asOfQuery, signal }), `${panel.filter.to}|${panel.filter.storeId ?? ""}`);
  const data = load.data;
  return (
    <AdminPage kicker={copy.loyalty.kicker} title={copy.loyalty.title} testId="admin-loyalty">
      <FilterBar state={panel} mode="asOf" tookMs={data?.scope.tookMs ?? null} />
      {load.status === "error" && !data ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
      {!data && load.status === "loading" ? <LoadingGrid tiles={4} /> : null}
      {data ? (
        <div className={load.status === "loading" ? "adm-refreshing" : undefined}>
          {load.status === "error" ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
          <LoyaltyBody data={data} year={Number(panel.today.slice(0, 4))} />
        </div>
      ) : null}
    </AdminPage>
  );
}

function LoyaltyBody({ data, year }: { data: AdminLoyaltyResponse; year: number }) {
  const copy = useStaffCopy().admin;
  const l = copy.loyalty;
  const storeName = useStoreName();
  const weeks = data.fidelityByWeek;
  const sufficientWeeks = weeks.filter((w) => w.ratio.sufficient).length;
  const recencyTotal = BANDS.reduce((s, b) => s + data.recency[b], 0);
  const parts: StackPart[] = BANDS.map((b) => ({
    key: b,
    label: l.recencyBands[b],
    value: data.recency[b],
    valueText: recencyTotal > 0 ? `${count(data.recency[b])} (${percent(data.recency[b] / recencyTotal)})` : count(data.recency[b]),
    cls: BAND_CLASS[b],
  }));
  const months = data.cohorts.reduce((m, c) => Math.max(m, c.retained.length), 0);
  // The grid is shaded against its own best cell, so a month at 22% and one at 37% read apart.
  const bestShare = data.cohorts.reduce((m, c) => Math.max(m, ...c.retained.map((v) => (v === null || c.size === 0 ? 0 : v / c.size))), 0);
  const ratioText = (r: Ratio) => {
    if (r.denominator === 0 && r.reason !== "programme_wide_only") return "—";
    const reading = readRatio(r, copy.of);
    return reading.kind === "value" ? `${reading.big} · ${reading.detail}` : `${reading.detail} · ${r.reason === "programme_wide_only" ? copy.state.programmeWideOnly : copy.state.insufficient}`;
  };

  return (
    <div className="adm-grid">
      <FidelityHeadline fidelity={data.fidelity} year={year} testId="admin-loyalty-fidelity" />

      <ChartCard
        title={l.trend}
        span="full"
        testId="admin-loyalty-trend"
        table={{ head: [l.weekCol, l.trend], rows: weeks.map((w) => [dayLabel(w.asOf, copy.months, year), readRatio(w.ratio, copy.of).kind === "value" ? `${percent(w.ratio.value)} · ${xOfY(w.ratio.numerator, w.ratio.denominator, copy.of)}` : xOfY(w.ratio.numerator, w.ratio.denominator, copy.of)]) }}
      >
        {sufficientWeeks >= TREND_MIN_POINTS ? (
          <LineChart
            title={l.trend}
            testId="admin-loyalty-trend-svg"
            labels={weeks.map((w) => dayLabel(w.asOf, copy.months, year))}
            values={weeks.map((w) => (w.ratio.sufficient ? w.ratio.value : null))}
            domain={{ min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1] }}
            formatTick={(v) => percent(v)}
            describe={(i) => {
              const w = weeks[i];
              if (!w) return null;
              return (
                <>
                  <strong>{l.weekPoint(dayLabel(w.asOf, copy.months, year))}</strong> · <strong>{w.ratio.sufficient ? percent(w.ratio.value) : copy.state.insufficient}</strong> · {xOfY(w.ratio.numerator, w.ratio.denominator, copy.of)}
                </>
              );
            }}
          />
        ) : (
          <div className="adm-note" data-testid="admin-loyalty-trend-later">
            {l.trendLater}
          </div>
        )}
      </ChartCard>

      <RatioTile label={l.active30} ratio={data.active30} sub={l.activeExplain(30)} testId="admin-loyalty-active30" />
      <RatioTile label={l.active90} ratio={data.active90} sub={l.activeExplain(90)} testId="admin-loyalty-active90" />
      <FrequencyTiles data={data} />

      <Card title={l.recency} sub={<span className="adm-tag quiet">{l.recencyTag}</span>} testId="admin-loyalty-recency">
        <StackedBar
          title={l.recency}
          testId="admin-loyalty-recency-svg"
          parts={parts}
          describe={(i) => {
            const p = parts[i];
            return p ? (
              <>
                <strong>{p.label}</strong> · {p.valueText}
              </>
            ) : null;
          }}
        />
      </Card>

      <ChartCard
        title={l.cohorts}
        sub={l.cohortsExplain}
        span="full"
        testId="admin-loyalty-cohorts"
        table={{
          head: [l.cohortMonth, l.cohortSize, ...Array.from({ length: months }, (_, k) => l.cohortPlus(k + 1))],
          rows: data.cohorts.map((c) => [monthLabel(c.cohort, copy.months), count(c.size), ...Array.from({ length: months }, (_, k) => (c.retained[k] === null || c.retained[k] === undefined ? "—" : xOfY(c.retained[k] ?? 0, c.size, copy.of)))]),
        }}
      >
        {data.cohorts.length === 0 ? (
          <div className="adm-note">{l.cohortsEmpty}</div>
        ) : (
          <HeatGrid
            title={l.cohorts}
            testId="admin-loyalty-cohorts-svg"
            columns={Array.from({ length: months }, (_, k) => l.cohortPlus(k + 1))}
            rows={data.cohorts.map((c) => ({
              key: c.cohort,
              label: monthLabel(c.cohort, copy.months),
              size: count(c.size),
              cells: Array.from({ length: months }, (_, k) => {
                const v = c.retained[k];
                return v === null || v === undefined || !c.sufficient ? null : { text: xOfY(v, c.size, copy.of), share: c.size > 0 && bestShare > 0 ? v / c.size / bestShare : 0 };
              }),
            }))}
            describe={(r, k) => {
              const c = data.cohorts[r];
              if (!c) return null;
              const v = c.retained[k];
              return (
                <>
                  <strong>{monthLabel(c.cohort, copy.months)}</strong> · {l.cohortPlus(k + 1)}: <strong>{v === null || v === undefined ? "—" : `${xOfY(v, c.size, copy.of)} (${percent(v / Math.max(1, c.size))})`}</strong>
                </>
              );
            }}
          />
        )}
      </ChartCard>

      <DurationTile label={l.firstPurchase} stat={data.firstPurchase} testId="admin-loyalty-first-purchase" />
      <DurationTile label={l.secondVisit} stat={data.secondVisit} testId="admin-loyalty-second-visit" />
      <DurationTile label={l.firstRedemption} stat={data.firstRedemption} testId="admin-loyalty-first-redemption" />

      <Card title={l.byStore} testId="admin-loyalty-stores">
        <DataTable
          testId="admin-loyalty-stores-table"
          rows={data.byStore}
          rowKey={(r) => r.storeId}
          columns={[
            { key: "store", label: copy.stores.cols.store, primary: true, render: (r) => <strong>{storeName(r.storeId)}</strong> },
            { key: "fidelity", label: copy.stores.cols.fidelity, num: true, render: (r) => ratioText(r.fidelity) },
            { key: "a30", label: l.active30, num: true, render: (r) => ratioText(r.active30) },
            { key: "a90", label: l.active90, num: true, render: (r) => ratioText(r.active90) },
          ]}
        />
      </Card>
    </div>
  );
}

function FrequencyTiles({ data }: { data: AdminLoyaltyResponse }) {
  const copy = useStaffCopy().admin;
  const l = copy.loyalty;
  const f = data.frequency;
  const n = l.frequencyN(count(f.purchasingMembers));
  if (f.purchasesPerMember === null) {
    return (
      <>
        <Tile label={l.perMember} value={copy.state.insufficient} muted sub={`${l.frequencyAppears} ${n}.`} testId="admin-loyalty-frequency" />
        <Tile label={l.median} value={copy.state.insufficient} muted sub={`${l.frequencyAppears} ${n}.`} testId="admin-loyalty-frequency-median" />
      </>
    );
  }
  return (
    <>
      <Tile label={l.perMember} value={decimal(f.purchasesPerMember)} sub={n} testId="admin-loyalty-frequency" />
      <Tile label={l.median} value={f.medianPurchases === null ? "—" : decimal(f.medianPurchases)} sub={n} testId="admin-loyalty-frequency-median" />
    </>
  );
}

function DurationTile({ label, stat, testId }: { label: string; stat: DurationStat; testId: string }) {
  const copy = useStaffCopy().admin;
  const l = copy.loyalty;
  const notYet = l.notYet(xOfY(stat.notYet, stat.reached + stat.notYet, copy.of));
  if (!stat.sufficient || stat.medianDays === null) {
    return <Tile third label={label} value={copy.state.insufficient} muted sub={`${l.durationAppears} ${notYet}`} testId={testId} />;
  }
  return <Tile third label={label} value={l.days(decimal(stat.medianDays, 0))} sub={`${copy.state.nOf(count(stat.reached))} · ${notYet}`} testId={testId} />;
}
