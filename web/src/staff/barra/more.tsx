import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import type { CounterPasswordResetResponse, FeedbackAlertView, ResetChecks } from "@/src/contract/api";

import { normaliseCedula } from "../../core/forms";
import { haptics } from "../../core/haptics";
import { Check } from "../../ui/check";
import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { useFlag } from "../../state/config";
import { mayCall } from "../core/access";
import { barra } from "../i18n/barra";
import { useStaff } from "../session";
import { clockTime } from "./core/member";
import { isStaffCedulaMissing, refusalText } from "./core/refusal";
import { useStaffCedulaMissing } from "./staff-cedula";
import { BarraField, Note } from "./ui";

const NO_CHECKS: ResetChecks = { originalDocument: false, photoMatches: false, nameMatches: false };

/** "Más" (lead and admin): the single-use code for a member who forgot their password. */
export function MorePage() {
  const { api, staff } = useStaff();
  const navigate = useNavigate();
  const copy = barra.more;
  const allowed = mayCall("counter.passwordReset", staff.role);
  const [cedula, setCedula] = useState("");
  const [checks, setChecks] = useState<ResetChecks>(NO_CHECKS);
  const [problem, setProblem] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<CounterPasswordResetResponse | null>(null);
  const cedulaMissing = useStaffCedulaMissing();
  const feedbackOn = useFlag("feedback");

  const submit = async () => {
    const digits = normaliseCedula(cedula);
    if (!digits) {
      setProblem(barra.idSeen.invalid);
      return;
    }
    if (!checks.originalDocument || !checks.photoMatches || !checks.nameMatches) {
      setRefusal(copy.checksMissing);
      return;
    }
    setBusy(true);
    setRefusal(null);
    const result = await api.call("counter.passwordReset", { body: { cedula: digits, checks } });
    setBusy(false);
    if (result.ok) {
      haptics.success();
      setCedula("");
      setChecks(NO_CHECKS);
      setIssued(result.data);
      return;
    }
    haptics.warn();
    if (isStaffCedulaMissing(result.error)) {
      cedulaMissing();
      return;
    }
    setRefusal(refusalText("reset", result.error, { role: staff.role, now: Date.now() }));
  };

  return (
    <div className="barra-page" data-testid="barra-more">
      <div className="barra-page-head">
        <Press type="button" quiet className="staff-chip" onClick={() => navigate("/barra")} data-testid="barra-more-back">
          <span>‹ {barra.links.search}</span>
        </Press>
      </div>
      <h1 className="serif barra-page-title">{copy.title}</h1>

      {!allowed ? (
        <Note text={copy.cashier} tone="info" testId="barra-more-cashier" />
      ) : issued ? (
        <Glass strong className="barra-member-card" data-testid="barra-reset-code">
          <div className="kicker">{copy.codeFor(issued.memberFirstName)}</div>
          <div className="serif barra-code" data-testid="barra-reset-code-value">{issued.code}</div>
          <p className="staff-lead">{copy.codeLead}</p>
          <p className="staff-hint">{copy.until(clockTime(issued.expiresAt))}</p>
          <Press type="button" className="ghost-button" onClick={() => setIssued(null)} data-testid="barra-reset-again" style={{ marginTop: 12 }}>
            {copy.again}
          </Press>
        </Glass>
      ) : (
        <form
          className="staff-form"
          style={{ maxWidth: 560, margin: 0 }}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
          data-testid="barra-reset-form"
        >
          <div className="kicker">{copy.resetTitle}</div>
          <p className="staff-lead" style={{ margin: 0 }}>{copy.resetLead}</p>
          <BarraField
            label={copy.cedula}
            value={cedula}
            onChange={(value) => {
              setProblem(null);
              setCedula(value);
            }}
            testId="barra-reset-cedula"
            inputMode="numeric"
            maxLength={20}
            error={problem}
          />
          {(Object.keys(copy.checks) as (keyof ResetChecks)[]).map((key) => (
            <Check
              key={key}
              label={copy.checks[key]}
              checked={checks[key]}
              onChange={(value) => {
                setRefusal(null);
                setChecks((current) => ({ ...current, [key]: value }));
              }}
              testId={`barra-reset-check-${key}`}
            />
          ))}
          <Note text={refusal} testId="barra-reset-refusal" />
          <Press type="submit" className="ink-button" disabled={busy} data-testid="barra-reset-submit">
            {busy ? copy.busy : copy.submit}
          </Press>
        </form>
      )}

      {allowed && feedbackOn ? <StoreAlerts /> : null}
    </div>
  );
}

/** Schema 6: the store's «¿Cómo estuvo?» alerts, for the lead: who, the stars, the comment, «Marcar atendido». */
function StoreAlerts() {
  const { api } = useStaff();
  const words = barra.alerts;
  const [items, setItems] = useState<FeedbackAlertView[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void api.call("feedback.storeAlerts", { query: { status: "open" }, signal: controller.signal }).then((result) => {
      if (result.ok) setItems(result.data.items);
    });
    return () => controller.abort();
  }, [api, version]);
  const attend = async (id: string) => {
    setBusy(id);
    const result = await api.call("feedback.attendStoreAlert", { params: { id } });
    setBusy(null);
    if (result.ok) {
      haptics.success();
      setVersion((n) => n + 1);
    } else haptics.warn();
  };
  return (
    <section style={{ marginTop: 28, maxWidth: 560 }} data-testid="barra-alerts">
      <div className="kicker">{words.title}{items && items.length ? ` · ${items.length}` : ""}</div>
      <p className="staff-lead" style={{ margin: "4px 0 10px" }}>{words.lead}</p>
      {items && items.length === 0 ? <Note text={words.empty} tone="ok" testId="barra-alerts-empty" /> : null}
      {(items ?? []).map((alert) => (
        <Glass key={alert.id} className="barra-member-card" style={{ marginBottom: 10 }} data-testid={`barra-alert-${alert.id}`}>
          <div className="kicker">
            {alert.memberFirstName} · {alert.rating !== null ? "★".repeat(alert.rating) + "☆".repeat(5 - alert.rating) : "—"} · {clockTime(alert.createdAt)}
          </div>
          <p className="staff-lead" style={{ margin: "6px 0" }}>{alert.comment ? `«${alert.comment}»` : words.noComment}</p>
          {alert.summary ? <p className="staff-hint" style={{ margin: "0 0 8px" }}>{alert.summary}</p> : null}
          <Press type="button" className="ghost-button" disabled={busy === alert.id} onClick={() => void attend(alert.id)} data-testid={`barra-alert-${alert.id}-attend`}>
            {busy === alert.id ? words.attending : words.attend}
          </Press>
        </Glass>
      ))}
    </section>
  );
}
