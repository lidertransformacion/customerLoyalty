import { useEffect, useState } from "react";
import { useNavigate } from "react-router";

import type { FeedbackAlertView } from "@/src/contract/api";

import { haptics } from "../../core/haptics";
import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { useFlag } from "../../state/config";
import { barra } from "../i18n/barra";
import { useStaff } from "../session";
import { clockTime } from "./core/member";
import { Note } from "./ui";

/**
 * "Más" (lead and admin): the store's «¿Cómo estuvo?» alerts. The password code that lived here
 * left on 29-Dec: a member's door is the code sent to their mobile, and there is nothing a lead
 * can hand them for it.
 */
export function MorePage() {
  const { staff } = useStaff();
  const navigate = useNavigate();
  const copy = barra.more;
  const lead = staff.role === "store_lead" || staff.role === "admin";
  const feedbackOn = useFlag("feedback");

  return (
    <div className="barra-page" data-testid="barra-more">
      <div className="barra-page-head">
        <Press type="button" quiet className="staff-chip" onClick={() => navigate("/barra")} data-testid="barra-more-back">
          <span>‹ {barra.links.search}</span>
        </Press>
      </div>
      <h1 className="serif barra-page-title">{copy.title}</h1>

      {!lead ? <Note text={copy.cashier} tone="info" testId="barra-more-cashier" /> : null}
      {lead ? <p className="staff-lead" style={{ margin: 0, maxWidth: 560 }} data-testid="barra-more-door">{copy.door}</p> : null}
      {lead && feedbackOn ? <StoreAlerts /> : null}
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
