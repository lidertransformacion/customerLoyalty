import { useMemo } from "react";
import { useNavigate } from "react-router";

import type { AdminCompositionResponse, DemographicBreakdown, TasteAggregate } from "@/src/contract/api";

import { useStaff } from "../../staff/session";
import { useStaffCopy } from "../../staff/i18n/es";
import { ChartCard } from "../charts/frame";
import { HBarChart } from "../charts/hbars";
import { count, percent, xOfY } from "../core/numbers";
import { bogotaToday } from "../core/range";
import { AdminPage, Card, ErrorCard, LoadingGrid, SmallButton } from "../ui/kit";
import { useLoad } from "../ui/use-load";

/**
 * Demografía (`/admin/demografia`): gender and age band as suppressed aggregates of the whole
 * programme (design D 4.3, D8). Nothing here names anyone, and nothing is crossed with a store.
 */
export function DemographicsSection() {
  const copy = useStaffCopy().admin;
  const { api } = useStaff();
  const today = useMemo(() => bogotaToday(new Date()), []);
  const load = useLoad((signal) => api.call("admin.composition", { query: { to: today }, signal }), today);
  const data = load.data;
  return (
    <AdminPage kicker={copy.demographics.kicker} title={copy.demographics.title} testId="admin-demographics">
      <div className="adm-scope" style={{ margin: 0 }} data-testid="admin-demographics-scope">
        {copy.demographics.note}
      </div>
      {load.status === "error" && !data ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
      {!data && load.status === "loading" ? <LoadingGrid tiles={0} charts={2} /> : null}
      {data ? <DemographicsBody data={data} /> : null}
    </AdminPage>
  );
}

function DemographicsBody({ data }: { data: AdminCompositionResponse }) {
  const copy = useStaffCopy().admin;
  const d = copy.demographics;
  const navigate = useNavigate();
  const demo = data.demographics;
  const cov = data.coverage;
  const covKeys = ["phone", "email", "personalisation", "marketingAny"] as const;

  return (
    <div className="adm-grid">
      {!demo.enabled ? (
        <Card title={d.gender} testId="admin-demographics-off">
          <div className="adm-headline-text">{d.off}</div>
          <div style={{ marginTop: 12 }}>
            <SmallButton onClick={() => navigate("/admin/gestion/interruptores")} testId="admin-demographics-to-flags">
              {copy.nav.manage}
            </SmallButton>
          </div>
        </Card>
      ) : (
        <>
          <Breakdown title={d.gender} testId="admin-demographics-gender" breakdown={demo.gender} label={(k) => d.genders[k]} />
          <Breakdown title={d.age} testId="admin-demographics-age" breakdown={demo.age} label={(k) => k} note={demo.age.granularity === "wide" ? d.wide : undefined} />
        </>
      )}

      {data.tastes ? <Tastes tastes={data.tastes} /> : null}

      <ChartCard
        title={d.coverage}
        sub={d.coverageOf(count(data.members))}
        span="full"
        testId="admin-demographics-coverage"
        table={{ head: [d.coverage, copy.members.kicker], rows: covKeys.map((k) => [d.coverageItems[k], `${xOfY(cov[k], data.members, copy.of)}`]) }}
      >
        <HBarChart
          title={d.coverage}
          testId="admin-demographics-coverage-svg"
          max={data.members}
          rows={covKeys.map((k) => ({ key: k, label: d.coverageItems[k], value: cov[k], valueText: data.members > 0 ? `${count(cov[k])} · ${percent(cov[k] / data.members)}` : count(cov[k]) }))}
        />
      </ChartCard>
    </div>
  );
}

function Breakdown<K extends string>({ title, breakdown, label, testId, note }: { title: string; breakdown: DemographicBreakdown<K | "none">; label: (key: K | "none") => string; testId: string; note?: string }) {
  const copy = useStaffCopy().admin;
  const d = copy.demographics;
  const respondents = xOfY(breakdown.respondents, breakdown.of, copy.of);
  if (!breakdown.sufficient) {
    return (
      <Card title={title} span="half" testId={testId}>
        <div className="adm-insufficient" data-testid={`${testId}-insufficient`}>
          {d.insufficient(respondents)}
        </div>
      </Card>
    );
  }
  if (breakdown.respondents === 0) {
    return (
      <Card title={title} span="half" testId={testId}>
        <div className="adm-note" data-testid={`${testId}-none`}>
          {d.noAnswers(count(breakdown.of))}
        </div>
      </Card>
    );
  }
  const head = breakdown.folded ? d.respondentsFolded(respondents) : d.respondents(respondents);
  const rows = breakdown.cells.map((c) => ({
    key: c.key,
    label: c.key === "none" ? (breakdown.folded ? d.noneFolded : d.genders.none) : label(c.key),
    value: c.count,
    valueText: breakdown.percentages && breakdown.of > 0 ? `${count(c.count)} · ${percent(c.count / breakdown.of)}` : count(c.count),
    cls: c.key === "none" ? ("s-muted" as const) : ("s1" as const),
  }));
  return (
    <ChartCard
      title={title}
      sub={
        <>
          {head}
          {breakdown.percentages ? "" : ` · ${d.countsOnly}`}
          {note ? ` · ${note}` : ""}
        </>
      }
      testId={testId}
      table={{ head: [title, copy.members.kicker], rows: rows.map((r) => [r.label, r.valueText]) }}
    >
      <HBarChart title={title} testId={`${testId}-svg`} rows={rows} max={breakdown.of} />
    </ChartCard>
  );
}

/**
 * «Gustos»: the answers of «Déjanos conocerte», added up (schema 5). Never a person: a group of 1 to
 * 4 says «menos de 5» and is in no other number, and nothing shows until 5 members answered.
 */
function Tastes({ tastes }: { tastes: TasteAggregate }) {
  const copy = useStaffCopy().admin;
  const t = copy.demographics.tastes;
  const head = (
    <>
      {t.sub(count(tastes.members))}
      {tastes.enabled ? "" : ` ${t.off}`}
    </>
  );
  if (!tastes.sufficient || tastes.questions.length === 0) {
    return (
      <Card title={t.title} span="full" testId="admin-tastes">
        {!tastes.enabled ? <div className="adm-note" style={{ marginBottom: 8 }}>{t.off}</div> : null}
        <div className="adm-insufficient" data-testid="admin-tastes-insufficient">
          {tastes.sufficient ? t.noQuestion : t.insufficient(count(tastes.members))}
        </div>
      </Card>
    );
  }
  return (
    <>
      {tastes.questions.map((q) => {
        const title = `${t.title} · ${t.questions[q.question] ?? q.question}`;
        const labels = t.answers[q.question] ?? {};
        const rows = q.cells.map((cell) => ({
          key: cell.answer,
          label: labels[cell.answer] ?? cell.answer,
          value: cell.count ?? 0,
          valueText: cell.count === null ? t.small : `${count(cell.count)} · ${percent(cell.share)}`,
          cls: cell.count === null ? ("s-muted" as const) : ("s1" as const),
        }));
        return (
          <ChartCard
            key={q.question}
            title={title}
            sub={
              <>
                {t.respondents(count(q.respondents))}
                {q.multi ? ` · ${t.multi}` : ""}
                {q.folded ? ` · ${t.folded}` : ""}
              </>
            }
            span="half"
            testId={`admin-tastes-${q.question}`}
            table={{ head: [title, copy.members.kicker], rows: rows.map((r) => [r.label, r.valueText]) }}
          >
            <HBarChart title={title} testId={`admin-tastes-${q.question}-svg`} rows={rows} max={q.respondents} />
          </ChartCard>
        );
      })}
      <div className="adm-note" style={{ gridColumn: "1 / -1" }} data-testid="admin-tastes-note">{head}</div>
    </>
  );
}
