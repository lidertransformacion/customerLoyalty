import { useState } from "react";
import { useNavigate } from "react-router";

import type { FeedbackAlertView } from "@/src/contract/api";

import { haptics } from "../../core/haptics";
import { useStaffNotice } from "../../staff/shell";
import { useStaff } from "../../staff/session";
import { staffErrorText, useStaffCopy } from "../../staff/i18n/es";
import { bogotaToday, dayLabel } from "../core/range";
import { useAlertsCount } from "../ui/alerts-count";
import { Card, ErrorCard, SmallButton } from "../ui/kit";
import { useStoreName } from "../ui/stores";
import { useLoad } from "../ui/use-load";

/**
 * «Comentarios para atender» (schema 6): the alerts of every store, open first. Each says who
 * (first name), where, the stars, the comment as written and, when the automatic reading is
 * there, its summary, topics and urgency; «Marcar atendido» and a way to the member's page, where
 * the repair courtesy is given (an adjustment with a reason).
 */
export function FeedbackAlerts({ testId = "admin-feedback-alerts" }: { testId?: string }) {
  const copy = useStaffCopy().admin;
  const a = copy.alerts;
  const { api } = useStaff();
  const notify = useStaffNotice();
  const badge = useAlertsCount();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const load = useLoad((signal) => api.call("insights.alerts", { query: { status: all ? "all" : "open" }, signal }), `${all}-${version}`);
  const data = load.data;

  const attend = async (alert: FeedbackAlertView) => {
    setBusy(alert.id);
    const result = await api.call("insights.attendAlert", { params: { id: alert.id } });
    setBusy(null);
    if (!result.ok) {
      haptics.warn();
      notify(staffErrorText(result.error));
      return;
    }
    haptics.success();
    notify(a.done);
    setVersion((n) => n + 1);
    badge.refresh();
  };

  return (
    <Card
      title={a.title}
      sub={data ? a.sub(String(data.open)) : undefined}
      testId={testId}
      actions={
        <SmallButton onClick={() => setAll((value) => !value)} testId={`${testId}-toggle`}>
          {all ? a.showOpen : a.showAll}
        </SmallButton>
      }
    >
      {load.status === "error" && !data ? <ErrorCard error={load.error} onRetry={load.retry} /> : null}
      {data && data.items.length === 0 ? <div className="adm-note" data-testid={`${testId}-empty`}>{a.empty}</div> : null}
      {data ? (
        <div className={load.status === "loading" ? "adm-refreshing" : undefined}>
          {data.items.map((alert) => (
            <AlertRow key={alert.id} alert={alert} busy={busy === alert.id} onAttend={() => void attend(alert)} />
          ))}
        </div>
      ) : null}
    </Card>
  );
}

function AlertRow({ alert, busy, onAttend }: { alert: FeedbackAlertView; busy: boolean; onAttend: () => void }) {
  const copy = useStaffCopy().admin;
  const a = copy.alerts;
  const storeName = useStoreName();
  const navigate = useNavigate();
  const when = `${dayLabel(bogotaToday(new Date(alert.createdAt)), copy.months)} ${new Date(alert.createdAt).toLocaleTimeString("es-CO", { hour: "2-digit", minute: "2-digit", timeZone: "America/Bogota" })}`;
  return (
    <div className="adm-alert" data-attended={alert.attendedAt ? "true" : undefined} data-testid={`admin-alert-${alert.id}`}>
      <div className="adm-alert-head">
        <strong>{alert.memberFirstName}</strong>
        <span className="adm-note">
          {storeName(alert.storeId)} · {a.subjects[alert.subject] ?? alert.subject} · {when}
        </span>
        {alert.rating !== null ? <span className="adm-alert-stars" aria-label={`${alert.rating}/5`}>{a.stars(alert.rating)}</span> : <span className="adm-note">{a.skipped}</span>}
        <span className="adm-tag alert" data-testid={`admin-alert-${alert.id}-reason`}>{a.reasons[alert.reason] ?? alert.reason}</span>
      </div>
      <div className="adm-alert-comment">{alert.comment ? `«${alert.comment}»` : <span className="adm-note">{a.noComment}</span>}</div>
      {alert.summary ? (
        <div className="adm-alert-summary" data-testid={`admin-alert-${alert.id}-summary`}>
          {alert.sentiment ? `${a.sentiments[alert.sentiment] ?? alert.sentiment} · ` : ""}
          {alert.summary}
          {alert.topics.length ? (
            <span>
              {" "}
              {alert.topics.map((topic) => (
                <span key={topic} className="adm-tag" style={{ marginLeft: 4 }}>{a.topics[topic] ?? topic}</span>
              ))}
            </span>
          ) : null}
        </div>
      ) : alert.comment ? (
        <div className="adm-alert-summary">{a.pending}</div>
      ) : null}
      {alert.reason === "repair" && !alert.attendedAt ? <div className="adm-alert-summary">{a.repairHint}</div> : null}
      <div className="adm-alert-actions">
        {alert.attendedAt ? (
          <span className="adm-note">{a.attended(alert.attendedBy?.name ?? "—", dayLabel(bogotaToday(new Date(alert.attendedAt)), copy.months))}</span>
        ) : (
          <SmallButton ink onClick={onAttend} disabled={busy} testId={`admin-alert-${alert.id}-attend`}>
            {busy ? a.attending : a.attend}
          </SmallButton>
        )}
        <SmallButton onClick={() => navigate(`/admin/clientes/${alert.memberId}`)} testId={`admin-alert-${alert.id}-profile`}>
          {a.profile}
        </SmallButton>
      </div>
    </div>
  );
}
