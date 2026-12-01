import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router";

import type { CounterTodayResponse } from "@/src/contract/api";

import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { Sheet } from "../../ui/sheet";
import { mayCall } from "../core/access";
import { barra } from "../i18n/barra";
import { useStaff } from "../session";
import { useStaffNotice } from "../shell";
import { clockTime } from "./core/member";
import { isStaffCedulaMissing, refusalText, voidBlockedText } from "./core/refusal";
import { useStaffCedulaMissing } from "./staff-cedula";
import { personOf, VoidSheetBody, type VoidTarget } from "./small-sheets";
import { Choices, Note } from "./ui";

type Scope = "mine" | "store";

/**
 * "Hoy": the purchases and redemptions of this cashier today; a lead or an admin can switch to
 * the whole store and void a redemption (or reverse a purchase) where the server allows it.
 */
export function TodayPage() {
  const { api, staff } = useStaff();
  const notify = useStaffNotice();
  const navigate = useNavigate();
  const copy = barra.today;
  const canSeeStore = mayCall("counter.voidRedemption", staff.role);
  const [scope, setScope] = useState<Scope>("mine");
  const [data, setData] = useState<CounterTodayResponse | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [target, setTarget] = useState<VoidTarget | null>(null);
  const cedulaMissing = useStaffCedulaMissing();

  const load = useCallback(async () => {
    setLoading(true);
    setFailure(null);
    const result = await api.call("counter.today", { query: scope === "store" ? { scope: "store" } : {} });
    setLoading(false);
    if (result.ok) setData(result.data);
    else if (isStaffCedulaMissing(result.error)) cedulaMissing();
    else setFailure(refusalText("today", result.error, { role: staff.role }));
  }, [api, cedulaMissing, scope, staff.role]);

  useEffect(() => {
    void load();
  }, [load]);

  const redemptions = data?.redemptions ?? [];
  const purchases = data?.entries ?? [];

  return (
    <div className="barra-page" data-testid="barra-today">
      <div className="barra-page-head">
        <Press type="button" quiet className="staff-chip" onClick={() => navigate("/barra")} data-testid="barra-today-back">
          <span>‹ {barra.links.search}</span>
        </Press>
      </div>
      <h1 className="serif barra-page-title">{copy.title}</h1>
      {canSeeStore ? (
        <Choices
          options={[
            { id: "mine", label: copy.mine },
            { id: "store", label: copy.store },
          ]}
          value={scope}
          onChange={setScope}
          testId="barra-today-scope"
        />
      ) : null}

      {data ? (
        <div className="barra-totals" data-testid="barra-today-totals">
          <Glass flat className="barra-total">
            <span className="kicker">{copy.purchases}</span>
            <span className="serif">{data.totals.purchases}</span>
          </Glass>
          <Glass flat className="barra-total">
            <span className="kicker">{copy.amount}</span>
            <span className="serif">{`$${data.totals.amountCop.toLocaleString("es-CO")}`}</span>
          </Glass>
          <Glass flat className="barra-total">
            <span className="kicker">{copy.cerezas}</span>
            <span className="serif">{data.totals.cerezas.toLocaleString("es-CO")}</span>
          </Glass>
          <Glass flat className="barra-total">
            <span className="kicker">{copy.redemptions}</span>
            <span className="serif">{data.totals.redemptions ?? redemptions.filter((item) => !item.voidedAt).length}</span>
          </Glass>
        </div>
      ) : null}

      {loading && !data ? <Note text={copy.loading} tone="info" testId="barra-today-loading" /> : null}
      {failure ? (
        <div>
          <Note text={`${copy.failed} ${failure}`} testId="barra-today-failed" />
          <Press type="button" className="ghost-button" onClick={() => void load()} data-testid="barra-today-retry">
            {copy.retry}
          </Press>
        </div>
      ) : null}

      {data ? (
        <>
          <div className="kicker barra-section">{copy.redemptions}</div>
          {redemptions.length === 0 ? <p className="staff-hint barra-empty">{copy.emptyRedemptions}</p> : null}
          {redemptions.map((item) => {
            const name = personOf(item);
            const reward = barra.rewards[item.rewardId];
            // who can void it when this person cannot (review S1)
            const blocked = !item.voidedAt && !item.voidable ? voidBlockedText(item.voidBlockedReason) : null;
            return (
              <Glass flat key={item.id} className={`barra-row${item.voidedAt ? " voided" : ""}`} data-testid={`barra-today-redemption-${item.id}`}>
                <div className="grow">
                  <div className="barra-row-title">{`${name} · •••• ${item.memberCedulaLast4}`}</div>
                  <div className="barra-row-line">
                    {copy.redemptionLine(reward.name, clockTime(item.at))}
                    {" · "}
                    {item.initiatedBy === "member" ? copy.fromApp : copy.atCounter}
                    {scope === "store" ? ` · ${copy.by(item.staff.name)}` : ""}
                  </div>
                  {blocked ? (
                    <div className="barra-row-why" data-testid={`barra-today-void-why-${item.id}`} data-reason={item.voidBlockedReason ?? ""}>
                      {blocked}
                    </div>
                  ) : null}
                </div>
                {item.voidedAt ? (
                  <span className="barra-tag" data-testid="barra-today-voided">{copy.voided}</span>
                ) : item.voidable ? (
                  <Press
                    type="button"
                    quiet
                    className="staff-chip"
                    onClick={() => setTarget({ kind: "redemption", id: item.id, rewardId: item.rewardId, cost: item.cost, name })}
                    data-testid={`barra-today-void-${item.id}`}
                  >
                    <span>{copy.void}</span>
                  </Press>
                ) : null}
              </Glass>
            );
          })}

          <div className="kicker barra-section">{copy.purchases}</div>
          {purchases.length === 0 ? <p className="staff-hint barra-empty">{copy.empty}</p> : null}
          {purchases.map((item) => {
            const name = personOf(item);
            const cerezas = item.cerezasEarned + item.stampBonus;
            return (
              <Glass flat key={item.id} className={`barra-row${item.status === "reversed" ? " voided" : ""}`} data-testid={`barra-today-purchase-${item.id}`}>
                <div className="grow">
                  <div className="barra-row-title">{`${name} · •••• ${item.memberCedulaLast4}`}</div>
                  <div className="barra-row-line">
                    {copy.purchaseLine(item.amountCop, cerezas, clockTime(item.createdAt))}
                    {" · "}
                    {item.identifiedBy === "qr" ? copy.byQr : copy.byCedula}
                    {scope === "store" ? ` · ${copy.by(item.staff.name)}` : ""}
                  </div>
                </div>
                {item.status === "reversed" ? (
                  <span className="barra-tag">{copy.reversed}</span>
                ) : item.reversible ? (
                  <Press
                    type="button"
                    quiet
                    className="staff-chip"
                    onClick={() => setTarget({ kind: "purchase", id: item.id, amountCop: item.amountCop, cerezas, name })}
                    data-testid={`barra-today-reverse-${item.id}`}
                  >
                    <span>{copy.void}</span>
                  </Press>
                ) : null}
              </Glass>
            );
          })}
        </>
      ) : null}

      <Sheet
        open={target !== null}
        onClose={() => setTarget(null)}
        kicker={copy.title}
        title={target?.kind === "purchase" ? barra.void.purchaseTitle : barra.void.redemptionTitle}
      >
        {target ? (
          <VoidSheetBody
            target={target}
            onCancel={() => setTarget(null)}
            onDone={(text) => {
              setTarget(null);
              notify(text);
              void load();
            }}
          />
        ) : null}
      </Sheet>
    </div>
  );
}
