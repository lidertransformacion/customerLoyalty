import { useNavigate } from "react-router";

import type { AdminPointsResponse, IssuedKind, RewardStat } from "@/src/contract/api";
import { PAID_REWARDS } from "@/src/data/rules";

import { useStaff } from "../../staff/session";
import { useStaffCopy } from "../../staff/i18n/es";
import { ColumnChart } from "../charts/columns";
import { ChartCard } from "../charts/frame";
import { HBarChart } from "../charts/hbars";
import { granularityFor, groupDays } from "../core/chart-math";
import { csvFilename, toCsv } from "../core/csv";
import { axisCount, count, decimal, money, share, shortCount } from "../core/numbers";
import { dayLabel, monthLabel } from "../core/range";
import { downloadText } from "../ui/download";
import { FilterBar, usePanelFilter } from "../ui/filter";
import { AdminPage, Card, ErrorCard, LoadingGrid, RatioTile, SmallButton, Tile } from "../ui/kit";
import { CellBar, DataTable } from "../ui/table";
import { useLoad } from "../ui/use-load";

const KINDS: IssuedKind[] = ["welcome", "purchase", "stamp_bonus", "adjustment", "reversal", "other"];

/** Cerezas y canjes (`/admin/cerezas`): what is earned, what is redeemed, and what it is worth. */
export function PointsSection() {
  const copy = useStaffCopy().admin;
  const { api } = useStaff();
  const panel = usePanelFilter();
  const load = useLoad((signal) => api.call("admin.points", { query: panel.rangeQuery, signal }), panel.key);
  const data = load.data;

  const download = (kind: "reward" | "day") => {
    if (!data) return;
    const c = copy.points.rewardCols;
    if (kind === "reward") {
      const text = toCsv(
        [c.reward, c.redemptions, c.cerezas, c.value, c.cost, copy.operations.cols.atCounter, copy.profile.redemption.app, c.voided, c.expired],
        data.byReward.map((r) => [copy.rewards[r.rewardId], r.redemptions, r.cerezas, r.valueCop, r.costTotalCop, r.atCounter, r.inApp, r.voided, r.expiredOrReleased]),
      );
      downloadText(csvFilename(["brujula", "canjes-por-premio", data.scope.from, data.scope.to, data.scope.storeId ?? ""]), text);
    } else {
      const k = copy.points.csv;
      const text = toCsv([k.day, k.issued, k.redeemed], data.byDay.map((d) => [d.date, d.issued, d.redeemed]));
      downloadText(csvFilename(["brujula", "cerezas-por-dia", data.scope.from, data.scope.to, data.scope.storeId ?? ""]), text);
    }
  };

  return (
    <AdminPage
      kicker={copy.points.kicker}
      title={copy.points.title}
      testId="admin-points"
      actions={
        <>
          <SmallButton onClick={() => download("reward")} disabled={!data} testId="admin-points-csv-reward">
            {copy.points.downloads.byReward}
          </SmallButton>
          <SmallButton onClick={() => download("day")} disabled={!data} testId="admin-points-csv-day">
            {copy.points.downloads.byDay}
          </SmallButton>
        </>
      }
    >
      <FilterBar state={panel} tookMs={data?.scope.tookMs ?? null} />
      {load.status === "error" && !data ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
      {!data && load.status === "loading" ? <LoadingGrid tiles={6} /> : null}
      {data ? (
        <div className={load.status === "loading" ? "adm-refreshing" : undefined}>
          {load.status === "error" ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
          <PointsBody data={data} year={Number(panel.today.slice(0, 4))} />
        </div>
      ) : null}
    </AdminPage>
  );
}

function PointsBody({ data, year }: { data: AdminPointsResponse; year: number }) {
  const copy = useStaffCopy().admin;
  const pc = copy.points;
  const navigate = useNavigate();
  const e = data.exposure;
  const totalRedemptions = data.byReward.reduce((s, r) => s + r.redemptions, 0);
  const gran = granularityFor(data.byDay.length);
  const buckets = groupDays(data.byDay, ["issued", "redeemed"], gran);
  const labels = buckets.map((b) => (gran === "month" ? monthLabel(b.key, copy.months) : dayLabel(b.from, copy.months, year)));
  const longLabel = (i: number) => (gran === "week" ? copy.summary.charts.weekOf(labels[i] ?? "") : (labels[i] ?? ""));
  const bandLabel = (b: AdminPointsResponse["balanceBands"][number]) => pc.band(count(b.from), b.to === null ? null : count(b.to));
  // the welcome is free: "ya pueden canjear" only counts what cerezas buy
  const rewardsByPoints = [...PAID_REWARDS].sort((a, b) => a.points - b.points);
  const canRedeem = rewardsByPoints.map((r) => ({
    reward: r,
    members: data.balanceBands.filter((b) => b.from >= r.points).reduce((s, b) => s + b.members, 0),
  }));
  const referenceName = e.referenceRewardId ? copy.rewards[e.referenceRewardId] : "—";
  const anyActivity = data.issued !== 0 || data.redeemed !== 0;

  return (
    <div className="adm-grid">
      <Tile label={pc.tiles.issued} value={count(data.issued)} testId="admin-points-issued" />
      <Tile label={pc.tiles.redeemed} value={count(data.redeemed)} testId="admin-points-redeemed" />
      <Tile label={pc.tiles.outstanding} value={count(e.cerezasOutstanding)} testId="admin-points-outstanding" />
      <Tile label={pc.tiles.held} value={count(data.heldNow)} testId="admin-points-held" />
      <RatioTile label={pc.tiles.rate} ratio={data.redemptionRate} sub={pc.tiles.rateNote} testId="admin-points-rate" />
      <RatioTile label={pc.tiles.redeemers} ratio={data.redeemerRate} sub={pc.tiles.redeemersNote} testId="admin-points-redeemers" />

      <Card title={pc.exposure} span="half" testId="admin-points-exposure">
        <div className="adm-headline-value" style={{ fontSize: 40 }}>
          {money(e.maxAtMenuCop)}
        </div>
        <div className="adm-headline-text" style={{ marginTop: 8 }}>
          {pc.exposureLine(money(e.maxAtMenuCop), e.provisional, e.maxAtCostCop === null ? null : money(e.maxAtCostCop))}
        </div>
        <div className="adm-note" style={{ marginTop: 8 }}>
          {e.menuCopPerCereza !== null ? pc.exposureFormula(count(e.cerezasOutstanding), `$${decimal(e.menuCopPerCereza)}`, referenceName) : null}{" "}
          {e.observedMenuCopPerCereza !== null ? pc.observed(`$${decimal(e.observedMenuCopPerCereza)}`) : pc.observedLater}
        </div>
        <div style={{ marginTop: 12 }}>
          <SmallButton onClick={() => navigate("/admin/gestion/premios")} testId="admin-points-to-rewards">
            {pc.toRewards}
          </SmallButton>
        </div>
      </Card>

      <ChartCard
        title={pc.byKind}
        testId="admin-points-kinds"
        table={{ head: [pc.byKind, copy.members.columns.cerezas], rows: KINDS.map((k) => [pc.kinds[k], count(data.issuedByKind[k])]) }}
      >
        <HBarChart
          title={pc.byKind}
          testId="admin-points-kinds-svg"
          rows={KINDS.map((k) => ({ key: k, label: pc.kinds[k], value: Math.max(0, data.issuedByKind[k]), valueText: count(data.issuedByKind[k]), cls: data.issuedByKind[k] < 0 ? "s-muted" : "s1" }))}
        />
      </ChartCard>

      <ChartCard
        title={pc.balances}
        testId="admin-points-balances"
        table={{ head: [pc.bandCols.band, pc.bandCols.members, pc.bandCols.cerezas], rows: data.balanceBands.map((b) => [bandLabel(b), count(b.members), count(b.cerezas)]) }}
      >
        <ColumnChart
          title={pc.balances}
          testId="admin-points-balances-svg"
          labels={data.balanceBands.map(bandLabel)}
          integer
          height={200}
          series={[{ key: "members", label: pc.bandCols.members, cls: "s1", values: data.balanceBands.map((b) => b.members) }]}
          formatTick={shortCount}
          describe={(i) => {
            const b = data.balanceBands[i];
            return b ? <strong>{pc.bandCaption(bandLabel(b), count(b.members))}</strong> : null;
          }}
        />
        <ul className="adm-list" style={{ marginTop: 6 }}>
          {canRedeem.map((c) => (
            <li key={c.reward.id}>
              <span>{pc.canRedeem(copy.rewards[c.reward.id])}</span>
              <strong>{count(c.members)}</strong>
            </li>
          ))}
        </ul>
      </ChartCard>

      <Card title={pc.rewardsTitle} sub={e.provisional ? copy.state.provisional : undefined} testId="admin-points-rewards">
        <DataTable<RewardStat>
          testId="admin-points-rewards-table"
          rows={data.byReward}
          rowKey={(r) => r.rewardId}
          columns={[
            {
              key: "reward",
              label: pc.rewardCols.reward,
              primary: true,
              render: (r) => (
                <span>
                  <strong>{copy.rewards[r.rewardId]}</strong>
                  <span className="adm-note"> · {count(r.points)}</span>
                  {r.rewardId === "bagPaz" ? <div className="adm-note">{pc.bagPazNote}</div> : null}
                  {r.points === 0 ? <div className="adm-note">{pc.welcomeNote}</div> : null}
                </span>
              ),
            },
            { key: "n", label: pc.rewardCols.redemptions, num: true, render: (r) => <CellBar value={count(r.redemptions)} share={share(r.redemptions, totalRedemptions)} /> },
            { key: "cerezas", label: pc.rewardCols.cerezas, num: true, render: (r) => count(r.cerezas) },
            { key: "value", label: pc.rewardCols.value, num: true, render: (r) => money(r.valueCop) },
            { key: "cost", label: pc.rewardCols.cost, num: true, render: (r) => (r.costTotalCop === null ? <span className="adm-note">{pc.noCost}</span> : money(r.costTotalCop)) },
            { key: "split", label: pc.rewardCols.split, num: true, render: (r) => `${count(r.atCounter)} / ${count(r.inApp)}` },
            { key: "voided", label: pc.rewardCols.voided, num: true, render: (r) => count(r.voided) },
            { key: "expired", label: pc.rewardCols.expired, num: true, render: (r) => count(r.expiredOrReleased) },
          ]}
        />
      </Card>

      <ChartCard
        title={pc.byDay}
        span="full"
        sub={gran === "day" ? copy.summary.charts.byDay : gran === "week" ? copy.summary.charts.byWeek : copy.summary.charts.byMonth}
        testId="admin-points-days"
        legend={[
          { label: pc.issuedSeries, kind: "s1" },
          { label: pc.redeemedSeries, kind: "s2" },
        ]}
        table={{ head: [copy.points.csv.day, pc.issuedSeries, pc.redeemedSeries], rows: buckets.map((b, i) => [longLabel(i), count(b.values.issued), count(b.values.redeemed)]) }}
      >
        {anyActivity ? (
          <ColumnChart
            title={pc.byDay}
            testId="admin-points-days-svg"
            labels={labels}
            mode="diverging"
            integer
            series={[
              { key: "issued", label: pc.issuedSeries, cls: "s1", values: buckets.map((b) => b.values.issued ?? 0) },
              { key: "redeemed", label: pc.redeemedSeries, cls: "s2", values: buckets.map((b) => b.values.redeemed ?? 0) },
            ]}
            formatTick={axisCount}
            describe={(i) => (
              <>
                <strong>{longLabel(i)}</strong> · {pc.issuedSeries}: <strong>{count(buckets[i]?.values.issued)}</strong> · {pc.redeemedSeries}: <strong>{count(buckets[i]?.values.redeemed)}</strong>
              </>
            )}
          />
        ) : (
          <div className="adm-note">{copy.state.empty}</div>
        )}
      </ChartCard>

      <div className="adm-full" data-testid="admin-points-reconciliation">
        {data.reconciliation.balanced ? (
          <div className="adm-note">
            {pc.balanced} {pc.balancedDetail(count(data.reconciliation.ledgerNet), count(data.reconciliation.balancesDeleted))}
          </div>
        ) : (
          <div className="adm-slow" role="alert" style={{ background: "rgba(122,67,40,0.14)" }}>
            {pc.unbalanced}
          </div>
        )}
      </div>
    </div>
  );
}
