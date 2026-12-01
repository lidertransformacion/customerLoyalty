import { useNavigate } from "react-router";

import type { TierMemberRow } from "@/src/contract/api";

import { useStaff } from "../../staff/session";
import { useStaffCopy } from "../../staff/i18n/es";
import { Press } from "../../ui/press";
import { TierCardFace } from "../../ui/tier-card";
import { money, percent } from "../core/numbers";
import { Card, ErrorCard, SmallButton } from "../ui/kit";
import { useLoad } from "../ui/use-load";

/**
 * Clientes (schema 7): beside the cards held now (the «Tarjetas» bars of the composition below), the two lists the owner asked for, «Cerca de subir»
 * (every condition of the next card at 80 % or more) and «En riesgo de bajar» (in grace, the date
 * they keep the card until). `GET /admin/tiers/overview`, audited because the lists name people.
 */
export function TierWatch() {
  const copy = useStaffCopy().admin;
  const m = copy.members;
  const w = m.tierWatch;
  const { api } = useStaff();
  const navigate = useNavigate();
  const load = useLoad((signal) => api.call("tiers.overview", { signal }), "tiers");
  if (load.status === "error" && !load.data) return <ErrorCard error={load.error} onRetry={load.retry} testId="admin-tiers-error" />;
  if (!load.data) return <div className="adm-skeleton adm-full" style={{ minHeight: 200 }} />;
  const d = load.data;
  const row = (item: TierMemberRow, kind: "near" | "risk") => (
    <Press key={item.id} type="button" quiet className="adm-tier-row" onClick={() => navigate(`/admin/clientes/${item.id}`)} data-testid={`admin-tier-${kind}-${item.id}`}>
      <span className="adm-tier-face">
        <TierCardFace tier={item.tier} side="front" size="mini" testId={`admin-tier-face-${kind}-${item.id}`} />
      </span>
      <span className="adm-tier-who">
        <strong>{item.name || item.cedulaMasked}</strong>
        <span>
          {item.cedulaMasked} · {w.activity(item.activity.visits, money(item.activity.spendCop))}
        </span>
      </span>
      <span className="adm-tier-what">
        {kind === "near" && item.target ? (
          <>
            <strong>{w.toward(m.tiers[item.tier], m.tiers[item.target])}</strong>
            <span>{w.closeness(percent(item.closeness ?? 0))}</span>
          </>
        ) : (
          <>
            <strong>{m.tiers[item.tier]}</strong>
            <span>{w.until(item.graceUntil ?? "")}</span>
          </>
        )}
        {item.isTest ? <em className="adm-tier-test">{w.test}</em> : null}
      </span>
    </Press>
  );
  return (
    <div className="adm-grid" data-testid="admin-tiers">
      <Card title={w.near} sub={w.nearSub} span="half" testId="admin-tiers-near" actions={<SmallButton onClick={() => navigate("/admin/gestion/tarjetas")} testId="admin-tiers-configure">{w.configure}</SmallButton>}>
        <div className="adm-tier-list">{d.near.length ? d.near.map((item) => row(item, "near")) : <p className="adm-card-sub">{w.nearEmpty}</p>}</div>
      </Card>
      <Card title={w.atRisk} sub={w.atRiskSub} span="half" testId="admin-tiers-risk">
        <div className="adm-tier-list">{d.atRisk.length ? d.atRisk.map((item) => row(item, "risk")) : <p className="adm-card-sub">{w.atRiskEmpty}</p>}</div>
      </Card>
    </div>
  );
}
