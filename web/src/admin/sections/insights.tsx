import type { AdminInsightsResponse, InsightItemRow, InsightStoreSentiment, InsightSentimentBucket } from "@/src/contract/api";

import { useStaff } from "../../staff/session";
import { useStaffCopy } from "../../staff/i18n/es";
import { ChartCard } from "../charts/frame";
import { HBarChart } from "../charts/hbars";
import { count, decimal } from "../core/numbers";
import { dayLabel } from "../core/range";
import { FilterBar, usePanelFilter } from "../ui/filter";
import { AdminPage, Card, ErrorCard, LoadingGrid, Tile } from "../ui/kit";
import { useStoreName } from "../ui/stores";
import { DataTable } from "../ui/table";
import { useLoad } from "../ui/use-load";
import { FeedbackAlerts } from "./feedback-alerts";

/**
 * Insights (`/admin/insights`, schema 6): what members order, look at and find in the menu; how
 * they rate their visits, by week and by store, and what their comments are about; the alerts to
 * attend; and what the AI layer costs this month. Aggregates only: a group under 5 is shown
 * without its number, as the demographics are.
 */
export function InsightsSection() {
  const copy = useStaffCopy().admin;
  const { api } = useStaff();
  const panel = usePanelFilter();
  const load = useLoad((signal) => api.call("insights.get", { query: panel.rangeQuery, signal }), panel.key);
  const data = load.data;
  return (
    <AdminPage kicker={copy.insights.kicker} title={copy.insights.title} testId="admin-insights">
      <FilterBar state={panel} tookMs={data?.scope.tookMs ?? null} />
      <div className="adm-scope" style={{ margin: "0 0 12px" }} data-testid="admin-insights-note">{copy.insights.note}</div>
      {load.status === "error" && !data ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
      {!data && load.status === "loading" ? <LoadingGrid tiles={4} charts={3} /> : null}
      {data ? (
        <div className={load.status === "loading" ? "adm-refreshing" : undefined}>
          <InsightsBody data={data} />
        </div>
      ) : null}
      <div className="adm-grid" style={{ marginTop: 12 }}>
        <FeedbackAlerts testId="admin-insights-alerts" />
      </div>
    </AdminPage>
  );
}

function money(usd: number): string {
  return `US$ ${usd.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: usd < 1 ? 4 : 2 })}`;
}

function InsightsBody({ data }: { data: AdminInsightsResponse }) {
  const copy = useStaffCopy().admin;
  const i = copy.insights;
  const usage = data.ai.usage;
  return (
    <div className="adm-grid">
      <Tile
        label={i.ratings}
        value={count(data.ratings.total)}
        sub={`${i.withComment}: ${count(data.ratings.withComment)}`}
        testId="admin-insights-ratings"
      />
      <Tile label={i.average} value={data.ratings.average === null ? copy.state.insufficient : `${decimal(data.ratings.average)} ★`} muted={data.ratings.average === null} sub={i.sentimentNote} testId="admin-insights-average" />
      <Tile label={i.alertsOpen} value={count(data.alerts.open)} sub={i.alertsInRange(count(data.alerts.total))} testId="admin-insights-alerts-open" />
      <Tile
        label={i.cost}
        value={money(usage.costUsd)}
        sub={`${i.budget(money(usage.budgetUsd))} · ${count(usage.calls)} ${i.calls.toLowerCase()}`}
        tags={usage.stopped ? [i.stopped] : []}
        testId="admin-insights-cost"
      />

      <ItemsCard title={i.ordered} sub={i.orderedSub} rows={data.topOrdered} testId="admin-insights-ordered" />
      <ItemsCard title={i.viewed} sub={i.viewedSub} rows={data.topViewed} testId="admin-insights-viewed" />
      <ItemsCard title={i.searched} sub={i.searchedSub(count(data.searches.total), count(data.searches.withoutResults))} rows={data.topSearched} testId="admin-insights-searched" />

      <TopicsCard topics={data.topics} />
      <SentimentWeeks rows={data.sentimentByWeek} />
      <SentimentStores rows={data.sentimentByStore} />

      <Card title={i.ai} sub={i.aiSub(usage.month)} span="half" testId="admin-insights-ai">
        {!data.ai.keyConfigured ? <div className="adm-note" style={{ marginBottom: 8 }}>{i.noKey}</div> : null}
        <div className="adm-note" data-testid="admin-insights-ai-flags">{i.flags(data.ai.recommendations, data.ai.sentiment)}</div>
        <div className="adm-note">{i.profiles(count(data.ai.profiles), count(data.ai.freshProfiles))}</div>
        <div className="adm-note">
          {i.tokens}: {count(usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens)} · {count(usage.outputTokens)}
        </div>
        {usage.byPurpose.length ? (
          <DataTable
            dense
            testId="admin-insights-ai-table"
            rows={usage.byPurpose}
            rowKey={(row) => row.purpose}
            columns={[
              { key: "purpose", label: i.ai, primary: true, render: (row) => i.purposes[row.purpose] ?? row.purpose },
              { key: "calls", label: i.calls, num: true, render: (row) => count(row.calls) },
              { key: "cost", label: i.cost, num: true, render: (row) => money(row.costUsd) },
            ]}
          />
        ) : null}
      </Card>
    </div>
  );
}

function ItemsCard({ title, sub, rows, testId }: { title: string; sub: string; rows: InsightItemRow[]; testId: string }) {
  const copy = useStaffCopy().admin;
  const i = copy.insights;
  if (rows.length === 0) {
    return (
      <Card title={title} sub={sub} span="third" testId={testId}>
        <div className="adm-note">{i.noData}</div>
      </Card>
    );
  }
  const bars = rows.map((row) => ({
    key: row.itemId,
    label: row.name ?? row.itemId,
    value: row.count ?? 0,
    valueText: row.count === null ? i.small : count(row.count),
    cls: row.count === null ? ("s-muted" as const) : ("s1" as const),
    ...(row.members !== null ? { note: i.members(count(row.members)) } : {}),
  }));
  return (
    <ChartCard title={title} sub={sub} span="third" testId={testId} table={{ head: [title, i.count], rows: bars.map((bar) => [bar.label, bar.valueText]) }}>
      <HBarChart title={title} testId={`${testId}-svg`} rows={bars} />
    </ChartCard>
  );
}

function TopicsCard({ topics }: { topics: AdminInsightsResponse["topics"] }) {
  const copy = useStaffCopy().admin;
  const i = copy.insights;
  if (topics.length === 0) {
    return (
      <Card title={i.topics} sub={i.topicsSub} span="third" testId="admin-insights-topics">
        <div className="adm-note">{i.noData}</div>
      </Card>
    );
  }
  const bars = topics.map((topic) => ({
    key: topic.topic,
    label: copy.alerts.topics[topic.topic] ?? topic.topic,
    value: topic.count ?? 0,
    valueText: topic.count === null ? i.small : count(topic.count),
    cls: topic.count === null ? ("s-muted" as const) : ("s1" as const),
  }));
  return (
    <ChartCard title={i.topics} sub={i.topicsSub} span="third" testId="admin-insights-topics" table={{ head: [i.topics, i.count], rows: bars.map((bar) => [bar.label, bar.valueText]) }}>
      <HBarChart title={i.topics} testId="admin-insights-topics-svg" rows={bars} />
    </ChartCard>
  );
}

function cell(value: number | null, small: string): string {
  return value === null ? small : count(value);
}

function SentimentWeeks({ rows }: { rows: InsightSentimentBucket[] }) {
  const copy = useStaffCopy().admin;
  const i = copy.insights;
  return (
    <Card title={i.byWeek} sub={i.sentimentNote} span="twoThirds" testId="admin-insights-weeks">
      {rows.length === 0 ? (
        <div className="adm-note">{i.noData}</div>
      ) : (
        <DataTable
          dense
          testId="admin-insights-weeks-table"
          rows={rows}
          rowKey={(row) => row.week}
          columns={[
            { key: "week", label: i.week, primary: true, render: (row) => dayLabel(row.week, copy.months) },
            { key: "n", label: i.count, num: true, render: (row) => count(row.ratings) },
            { key: "avg", label: i.average, num: true, render: (row) => (row.average === null ? i.small : decimal(row.average)) },
            { key: "pos", label: i.positive, num: true, render: (row) => cell(row.positive, "—") },
            { key: "neg", label: i.negative, num: true, render: (row) => cell(row.negative, "—") },
          ]}
        />
      )}
    </Card>
  );
}

function SentimentStores({ rows }: { rows: InsightStoreSentiment[] }) {
  const copy = useStaffCopy().admin;
  const i = copy.insights;
  const storeName = useStoreName();
  return (
    <Card title={i.byStore} sub={i.sentimentNote} span="half" testId="admin-insights-stores">
      {rows.length === 0 ? (
        <div className="adm-note">{i.noData}</div>
      ) : (
        <DataTable
          dense
          testId="admin-insights-stores-table"
          rows={rows}
          rowKey={(row) => row.storeId}
          columns={[
            { key: "store", label: i.store, primary: true, render: (row) => storeName(row.storeId) },
            { key: "n", label: i.count, num: true, render: (row) => count(row.ratings) },
            { key: "avg", label: i.average, num: true, render: (row) => (row.average === null ? i.small : decimal(row.average)) },
            { key: "pos", label: i.positive, num: true, render: (row) => cell(row.positive, "—") },
            { key: "neu", label: i.neutral, num: true, render: (row) => cell(row.neutral, "—") },
            { key: "neg", label: i.negative, num: true, render: (row) => cell(row.negative, "—") },
          ]}
        />
      )}
    </Card>
  );
}
