import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";

import { REDEMPTION_VOID_REASONS, REVERSAL_REASONS, type AdminAiProfileView, type AdminMemberProfile, type PurchaseView, type RedemptionView } from "@/src/contract/api";

import type { ApiFailure, ApiResult } from "../../core/api";
import { useStaffNotice } from "../../staff/shell";
import { useStaff } from "../../staff/session";
import { staffErrorText, useStaffCopy } from "../../staff/i18n/es";
import { StaffField } from "../../staff/ui/field";
import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { Sheet } from "../../ui/sheet";
import { count, money, withSignCount } from "../core/numbers";
import { bogotaToday, dayLabel } from "../core/range";
import { SheetHead } from "../manage/ui";
import { AdminPage, Card, ErrorCard, SmallButton } from "../ui/kit";
import { useStoreName } from "../ui/stores";
import { DataTable } from "../ui/table";
import { useLoad } from "../ui/use-load";

type Tab = "ledger" | "purchases" | "redemptions" | "consents";
type SheetState =
  | { kind: "adjust"; key: string }
  | { kind: "status"; status: "active" | "suspended" | "deleted" }
  | { kind: "void"; redemption: RedemptionView }
  | { kind: "reverse"; purchase: PurchaseView }
  | null;

/**
 * One member (`/admin/clientes/:id`): the existing data and actions of `admin.getMember`.
 * Contacts stay masked. No gender, no birth year (design D 5.2).
 */
export function MemberProfile() {
  const copy = useStaffCopy().admin;
  const p = copy.profile;
  const { id = "" } = useParams();
  const { api } = useStaff();
  const navigate = useNavigate();
  const notify = useStaffNotice();
  const storeName = useStoreName();
  const today = useMemo(() => bogotaToday(new Date()), []);
  const year = Number(today.slice(0, 4));
  const [tab, setTab] = useState<Tab>("ledger");
  const [sheet, setSheet] = useState<SheetState>(null);
  const load = useLoad((signal) => api.call("admin.getMember", { params: { id }, signal }), id);

  const back = (
    <SmallButton onClick={() => navigate("/admin/clientes")} testId="profile-back">
      {p.back}
    </SmallButton>
  );

  if (load.status === "error" && !load.data) {
    return (
      <AdminPage kicker={p.kicker} title={load.error.code === "member_not_found" || load.error.code === "not_found" ? p.notFound : "—"} actions={back} testId="admin-profile">
        {load.error.code === "member_not_found" || load.error.code === "not_found" ? null : <ErrorCard error={load.error} onRetry={load.retry} />}
      </AdminPage>
    );
  }
  if (!load.data) {
    return (
      <AdminPage kicker={p.kicker} title={copy.state.loading} actions={back} testId="admin-profile">
        <div className="adm-skeleton" style={{ minHeight: 280 }} data-testid="admin-loading" />
      </AdminPage>
    );
  }

  const data: AdminMemberProfile = load.data;
  const m = data.member;
  const at = (iso: string | null) => (iso ? dayLabel(bogotaToday(new Date(iso)), copy.months, year) : "—");
  const time = (iso: string) => new Date(iso).toLocaleTimeString("es-CO", { timeZone: "America/Bogota", hour: "numeric", minute: "2-digit" });

  const done = (text: string) => {
    setSheet(null);
    notify(text);
    load.retry();
  };

  const runMarks = async (patch: { isTest?: boolean; controlGroup?: boolean }) => {
    const result = await api.call("admin.updateMember", { params: { id }, body: patch });
    if (!result.ok) notify(fieldError(result.error, p.ownAccount));
    else done(p.marksDone);
  };

  const tabs: Tab[] = ["ledger", "purchases", "redemptions", "consents"];

  return (
    <AdminPage kicker={p.kicker} title={m.name} actions={back} testId="admin-profile">
      <div className="adm-grid adm-profile">
        <div className="adm-profile-side">
          <Card title={m.cedulaMasked} sub={p.since(at(m.createdAt))} testId="profile-facts" span="twoThirds">
            <div className="adm-facts">
              <Fact label={p.facts.cerezas} value={count(m.cerezas)} />
              <Fact label={p.facts.level} value={copy.members.tiers[m.tier ?? "cafe"]} />
              <Fact label={p.facts.verification} value={copy.members.verification[m.verificationLevel]} />
              <Fact label={p.facts.store} value={storeName(m.homeStoreId)} />
              <Fact label={p.facts.visits} value={count(m.visits)} />
              <Fact label={p.facts.lastPurchase} value={m.lastPurchaseAt ? at(m.lastPurchaseAt) : copy.members.never} />
              <Fact label={p.facts.contacts} value={m.contacts.length ? m.contacts.map((c) => c.masked).join(" · ") : p.facts.noContacts} />
              <Fact label={copy.members.columns.status} value={copy.members.statuses[m.status]} />
            </div>
            <div className="adm-flags" style={{ marginTop: 14 }}>
              <span className="adm-tag quiet">{m.idSeenAt && m.idSeenBy ? p.facts.idSeen(at(m.idSeenAt), m.idSeenBy.name) : p.facts.idNotSeen}</span>
              {m.redemptionsFrozenUntil ? <span className="adm-tag alert">{p.facts.frozen(at(m.redemptionsFrozenUntil))}</span> : null}
              {m.isTest ? <span className="adm-tag">{p.facts.testMark}</span> : null}
              {m.controlGroup ? <span className="adm-tag">{p.facts.controlMark}</span> : null}
              {m.activeSessions > 0 ? <span className="adm-tag quiet">{p.facts.sessions(count(m.activeSessions))}</span> : null}
            </div>
          </Card>
          <Card title={p.actions.title} testId="profile-actions" span="third">
            <div className="adm-sheet-actions">
              <Press type="button" className="ink-button" disabled={m.status === "deleted"} onClick={() => setSheet({ kind: "adjust", key: api.newKey() })} data-testid="profile-adjust">
                {p.actions.adjust}
              </Press>
              {m.status === "suspended" ? (
                <Press type="button" className="ghost-button" onClick={() => setSheet({ kind: "status", status: "active" })} data-testid="profile-resume">
                  {p.actions.resume}
                </Press>
              ) : (
                <Press type="button" className="ghost-button" disabled={m.status === "deleted"} onClick={() => setSheet({ kind: "status", status: "suspended" })} data-testid="profile-pause">
                  {p.actions.pause}
                </Press>
              )}
              <div className="adm-chips">
                <SmallButton onClick={() => runMarks({ isTest: !m.isTest })} disabled={m.status === "deleted"} testId="profile-mark-test">
                  {m.isTest ? p.actions.unmarkTest : p.actions.markTest}
                </SmallButton>
                <SmallButton onClick={() => runMarks({ controlGroup: !m.controlGroup })} disabled={m.status === "deleted"} testId="profile-mark-control">
                  {m.controlGroup ? p.actions.unmarkControl : p.actions.markControl}
                </SmallButton>
              </div>
              <Press type="button" quiet className="staff-link" disabled={m.status === "deleted"} onClick={() => setSheet({ kind: "status", status: "deleted" })} data-testid="profile-delete">
                {p.actions.delete}
              </Press>
            </div>
          </Card>
          {/* schema 6: the member's AI recommendations, and «Recalcular ahora» for testing */}
          <AiProfileCard memberId={m.id} profile={data.aiProfile ?? null} disabled={m.status === "deleted"} onDone={(text) => done(text)} at={at} />
        </div>

        <div className="adm-profile-main">
          <Glass flat className="adm-card adm-full" data-testid="profile-history">
            <div className="adm-tabs" role="tablist" style={{ marginBottom: 12 }}>
              {tabs.map((t) => (
                <Press key={t} type="button" quiet role="tab" className="adm-pill" aria-pressed={tab === t} aria-selected={tab === t} onClick={() => setTab(t)} data-testid={`profile-tab-${t}`}>
                  {p.tabs[t]}
                </Press>
              ))}
            </div>
            {tab === "ledger" ? (
              data.ledger.length === 0 ? (
                <div className="adm-note">{p.empty.ledger}</div>
              ) : (
                <DataTable
                  testId="profile-ledger"
                  rows={data.ledger}
                  rowKey={(r) => r.id}
                  columns={[
                    { key: "when", label: p.cols.when, primary: true, render: (r) => `${at(r.at)} · ${time(r.at)}` },
                    { key: "kind", label: p.cols.kind, render: (r) => p.ledgerKinds[r.kind] ?? r.kind },
                    { key: "store", label: p.cols.store, render: (r) => (r.storeId ? storeName(r.storeId) : "—") },
                    { key: "delta", label: p.cols.delta, num: true, render: (r) => <strong>{withSignCount(r.delta)}</strong> },
                    { key: "after", label: p.cols.balance, num: true, render: (r) => count(r.balanceAfter) },
                    { key: "who", label: p.cols.by, render: (r) => (r.actor ? r.actor.name : "—") + (r.note ? ` · ${r.note}` : "") },
                  ]}
                />
              )
            ) : null}
            {tab === "purchases" ? (
              data.purchases.length === 0 ? (
                <div className="adm-note">{p.empty.purchases}</div>
              ) : (
                <DataTable
                  testId="profile-purchases"
                  rows={data.purchases}
                  rowKey={(r) => r.id}
                  columns={[
                    { key: "when", label: copy.operations.purchaseCols.when, primary: true, render: (r) => `${dayLabel(r.businessDate, copy.months, year)} · ${p.purchase.receipt(r.receiptRef)}` },
                    { key: "store", label: copy.operations.purchaseCols.store, render: (r) => storeName(r.storeId) },
                    { key: "amount", label: copy.operations.purchaseCols.amount, num: true, render: (r) => money(r.amountCop) },
                    { key: "cerezas", label: copy.members.columns.cerezas, num: true, render: (r) => count(r.cerezasEarned) },
                    { key: "by", label: copy.operations.purchaseCols.by, render: (r) => `${r.staff.name} · ${r.identifiedBy === "qr" ? p.purchase.byQr : p.purchase.byCedula}` },
                    {
                      key: "status",
                      label: copy.operations.purchaseCols.status,
                      num: true,
                      render: (r) =>
                        r.status === "reversed" ? (
                          <span className="adm-tag quiet">{p.purchase.reversed}</span>
                        ) : r.reversible ? (
                          <SmallButton onClick={() => setSheet({ kind: "reverse", purchase: r })} testId={`profile-reverse-${r.id}`}>
                            {p.actions.reversePurchase}
                          </SmallButton>
                        ) : (
                          "—"
                        ),
                    },
                  ]}
                />
              )
            ) : null}
            {tab === "redemptions" ? (
              data.redemptions.length === 0 ? (
                <div className="adm-note">{p.empty.redemptions}</div>
              ) : (
                <DataTable
                  testId="profile-redemptions"
                  rows={data.redemptions}
                  rowKey={(r) => r.id}
                  columns={[
                    { key: "when", label: copy.operations.redemptionCols.when, primary: true, render: (r) => `${at(r.consumedAt ?? r.createdAt)} · ${copy.rewards[r.rewardId]}` },
                    { key: "cost", label: copy.members.columns.cerezas, num: true, render: (r) => count(r.cost) },
                    { key: "store", label: copy.operations.redemptionCols.store, render: (r) => (r.consumedStoreId ? storeName(r.consumedStoreId) : "—") },
                    { key: "origin", label: copy.operations.redemptionCols.origin, render: (r) => (r.initiatedBy === "counter" ? p.redemption.counter : p.redemption.app) },
                    {
                      key: "status",
                      label: copy.operations.redemptionCols.status,
                      num: true,
                      render: (r) =>
                        r.voidedAt ? (
                          <span className="adm-tag quiet">{p.redemption.voided}</span>
                        ) : r.status === "consumed" ? (
                          <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                            {p.redemption.statuses.consumed}
                            <SmallButton onClick={() => setSheet({ kind: "void", redemption: r })} testId={`profile-void-${r.id}`}>
                              {p.actions.voidRedemption}
                            </SmallButton>
                          </span>
                        ) : (
                          (p.redemption.statuses[r.status] ?? r.status)
                        ),
                    },
                  ]}
                />
              )
            ) : null}
            {tab === "consents" ? (
              data.consents.length === 0 ? (
                <div className="adm-note">{p.empty.consents}</div>
              ) : (
                <DataTable
                  testId="profile-consents"
                  rows={data.consents}
                  rowKey={(r) => r.id}
                  columns={[
                    { key: "purpose", label: p.cols.purpose, primary: true, render: (r) => p.consentPurposes[r.purpose] ?? r.purpose },
                    { key: "granted", label: p.cols.answer, render: (r) => (r.granted ? p.granted : p.revoked) },
                    { key: "when", label: p.cols.when, render: (r) => at(r.at) },
                    { key: "version", label: p.cols.version, render: (r) => r.policyVersion },
                  ]}
                />
              )
            ) : null}
          </Glass>
        </div>
      </div>

      <AdjustSheet
        state={sheet?.kind === "adjust" ? sheet : null}
        onClose={() => setSheet(null)}
        run={(delta, reason, key) => api.call("admin.adjustMember", { params: { id }, body: { delta, reason }, idempotencyKey: key })}
        onDone={() => done(p.adjust.done)}
      />
      <StatusSheet
        status={sheet?.kind === "status" ? sheet.status : null}
        onClose={() => setSheet(null)}
        run={(status, reason) => api.call("admin.setMemberStatus", { params: { id }, body: { status, reason } })}
        onDone={(status) => {
          if (status === "deleted") {
            notify(p.status.deleted);
            navigate("/admin/clientes");
          } else done(p.status.done);
        }}
      />
      <ReasonSheet
        open={sheet?.kind === "void"}
        kind="void"
        onClose={() => setSheet(null)}
        run={(reason, note) => (sheet?.kind === "void" ? api.call("admin.voidRedemption", { params: { id: sheet.redemption.id }, body: { reason: reason as (typeof REDEMPTION_VOID_REASONS)[number], ...(note ? { note } : {}) } }) : Promise.resolve(null))}
        onDone={() => done(p.voided)}
      />
      <ReasonSheet
        open={sheet?.kind === "reverse"}
        kind="reverse"
        onClose={() => setSheet(null)}
        run={(reason, note) => (sheet?.kind === "reverse" ? api.call("admin.reversePurchase", { params: { id: sheet.purchase.id }, body: { reason: reason as (typeof REVERSAL_REASONS)[number], ...(note ? { note } : {}) } }) : Promise.resolve(null))}
        onDone={() => done(p.reversed)}
      />
    </AdminPage>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="adm-fact-label">{label}</div>
      <div className="adm-fact-value">{value}</div>
    </div>
  );
}

/**
 * The sentence for a refused adjust, pause, delete, void or reversal. An admin acting on the
 * member account that carries their own cedula is refused (`self_redemption_blocked`): the panel
 * says so in its own words, the rest is the staff sentence for the code.
 */
function fieldError(error: ApiFailure, own: string): string {
  if (error.code === "self_redemption_blocked" || error.code === "self_accrual_blocked") return own;
  return staffErrorText(error);
}

function AdjustSheet({ state, onClose, run, onDone }: { state: { key: string } | null; onClose: () => void; run: (delta: number, reason: string, key: string) => Promise<ApiResult<unknown>>; onDone: () => void }) {
  const p = useStaffCopy().admin.profile;
  const [delta, setDelta] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (state) {
      setDelta("");
      setReason("");
      setError(null);
    }
  }, [state]);
  const submit = async () => {
    const n = Number(delta.replace(/[.\s]/g, "").replace("−", "-"));
    if (!Number.isInteger(n) || n === 0) return setError(p.adjust.invalid);
    if (reason.trim().length < 5) return setError(p.reasonRequired);
    if (!state) return;
    setBusy(true);
    const result = await run(n, reason.trim(), state.key);
    setBusy(false);
    if (!result.ok) setError(fieldError(result.error, p.ownAccount));
    else onDone();
  };
  return (
    <Sheet open={state !== null} onClose={onClose}>
      <div className="adm-form adm-sheet-form" data-testid="profile-adjust-sheet">
        <SheetHead kicker={p.kicker} title={p.adjust.title} />
        <StaffField label={p.adjust.delta} hint={p.adjust.deltaHint} value={delta} onChange={setDelta} inputMode="text" plain testId="profile-adjust-delta" />
        <label className="adm-form-group">
          <span className="adm-form-label">{p.adjust.reason}</span>
          <textarea className="adm-textarea" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} data-testid="profile-adjust-reason" />
          <span className="adm-note">{p.adjust.reasonHint}</span>
        </label>
        {error ? (
          <div className="staff-error" role="alert" data-testid="profile-adjust-error">
            {error}
          </div>
        ) : null}
        <Press type="button" className="ink-button" disabled={busy} onClick={submit} data-testid="profile-adjust-go">
          {p.adjust.go}
        </Press>
      </div>
    </Sheet>
  );
}

function StatusSheet({
  status,
  onClose,
  run,
  onDone,
}: {
  status: "active" | "suspended" | "deleted" | null;
  onClose: () => void;
  run: (status: "active" | "suspended" | "deleted", reason: string) => Promise<ApiResult<unknown>>;
  onDone: (status: "active" | "suspended" | "deleted") => void;
}) {
  const p = useStaffCopy().admin.profile;
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (status) {
      setReason("");
      setError(null);
    }
  }, [status]);
  const title = status === "deleted" ? p.status.deleteTitle : status === "active" ? p.status.resumeTitle : p.status.pauseTitle;
  const lead = status === "deleted" ? p.status.deleteLead : status === "active" ? p.status.resumeLead : p.status.pauseLead;
  const submit = async () => {
    if (!status) return;
    if (reason.trim().length < 5) return setError(p.reasonRequired);
    setBusy(true);
    const result = await run(status, reason.trim());
    setBusy(false);
    if (!result.ok) setError(fieldError(result.error, p.ownAccount));
    else onDone(status);
  };
  return (
    <Sheet open={status !== null} onClose={onClose}>
      <div className="adm-form adm-sheet-form" data-testid="profile-status-sheet">
        <SheetHead kicker={p.kicker} title={title} />
        <p className="staff-lead" style={{ margin: 0 }}>
          {lead}
        </p>
        <label className="adm-form-group">
          <span className="adm-form-label">{p.status.reason}</span>
          <textarea className="adm-textarea" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} data-testid="profile-status-reason" />
        </label>
        {error ? (
          <div className="staff-error" role="alert" data-testid="profile-status-error">
            {error}
          </div>
        ) : null}
        <Press type="button" className="ink-button" disabled={busy} onClick={submit} data-testid="profile-status-go">
          {p.status.go}
        </Press>
      </div>
    </Sheet>
  );
}

/** Void a redemption or reverse a purchase: a reason from the list, and a detail with "Otro motivo". */
export function ReasonSheet({ open, kind, onClose, run, onDone }: { open: boolean; kind: "void" | "reverse"; onClose: () => void; run: (reason: string, note: string) => Promise<ApiResult<unknown> | null>; onDone: () => void }) {
  const copy = useStaffCopy().admin;
  const p = copy.profile;
  const reasons: readonly string[] = kind === "void" ? REDEMPTION_VOID_REASONS : REVERSAL_REASONS;
  const labels: Record<string, string> = kind === "void" ? copy.voidReasons : copy.reversalReasons;
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setReason(null);
      setNote("");
      setError(null);
    }
  }, [open]);
  const submit = async () => {
    if (!reason) return setError(p.reasonRequired);
    if (reason === "other" && note.trim().length < 5) return setError(p.noteRequired);
    setBusy(true);
    const result = await run(reason, note.trim());
    setBusy(false);
    if (result && !result.ok) setError(fieldError(result.error, p.ownAccount));
    else if (result) onDone();
  };
  return (
    <Sheet open={open} onClose={onClose}>
      <div className="adm-form adm-sheet-form" data-testid={`${kind}-sheet`}>
        <SheetHead kicker={p.kicker} title={kind === "void" ? p.voidTitle : p.reverseTitle} />
        <p className="staff-lead" style={{ margin: 0 }}>
          {kind === "void" ? p.voidLead : p.reverseLead}
        </p>
        <div className="adm-form-group">
          <span className="adm-form-label">{p.reasonLabel}</span>
          <div className="adm-chips">
            {reasons.map((r) => (
              <Press key={r} type="button" quiet className="adm-choice" aria-pressed={reason === r} onClick={() => setReason(r)} data-testid={`${kind}-reason-${r}`}>
                {labels[r]}
              </Press>
            ))}
          </div>
        </div>
        {reason === "other" ? (
          <label className="adm-form-group">
            <span className="adm-form-label">{p.noteLabel}</span>
            <textarea className="adm-textarea" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} data-testid={`${kind}-note`} />
          </label>
        ) : null}
        {error ? (
          <div className="staff-error" role="alert" data-testid={`${kind}-error`}>
            {error}
          </div>
        ) : null}
        <Press type="button" className="ink-button" disabled={busy} onClick={submit} data-testid={`${kind}-go`}>
          {kind === "void" ? p.voidGo : p.reverseGo}
        </Press>
      </div>
    </Sheet>
  );
}

/** The AI profile (schema 6): the picks with their reasons, the one-line summary, the segments, and «Recalcular ahora». */
function AiProfileCard({ memberId, profile, disabled, onDone, at }: { memberId: string; profile: AdminAiProfileView | null; disabled: boolean; onDone: (text: string) => void; at: (iso: string | null) => string }) {
  const copy = useStaffCopy().admin;
  const a = copy.aiProfile;
  const { api } = useStaff();
  const notify = useStaffNotice();
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    setBusy(true);
    const result = await api.call("insights.refreshMember", { params: { id: memberId } });
    setBusy(false);
    if (!result.ok) notify(staffErrorText(result.error));
    else onDone(a.outcomes[result.data.outcome] ?? result.data.outcome);
  };
  return (
    <Card title={a.title} span="third" testId="profile-ai">
      {profile ? (
        <div data-testid="profile-ai-profile">
          <div style={{ fontSize: 14, lineHeight: 1.45 }} data-testid="profile-ai-summary">{profile.summary}</div>
          <ol style={{ margin: "10px 0 0", paddingLeft: 18, fontSize: 13, lineHeight: 1.5 }}>
            {profile.picks.map((pick) => (
              <li key={pick.itemId} data-testid={`profile-ai-pick-${pick.itemId}`}>
                <strong>{pick.name ?? pick.itemId}</strong> · <span className="adm-note">{pick.note}</span>
              </li>
            ))}
          </ol>
          <div className="adm-flags" style={{ marginTop: 10 }}>
            {profile.segments.map((segment) => (
              <span key={segment} className="adm-tag quiet">{a.segments[segment] ?? segment}</span>
            ))}
          </div>
          <div className="adm-note" style={{ marginTop: 8 }}>{a.meta(at(profile.generatedAt), a.via[profile.via] ?? profile.via, `US$ ${profile.costUsd.toFixed(4)}`)}</div>
          {!profile.fresh ? <div className="adm-note">{a.stale}</div> : null}
        </div>
      ) : (
        <div className="adm-note" data-testid="profile-ai-none">{a.none}</div>
      )}
      <div style={{ marginTop: 10 }}>
        <SmallButton onClick={() => void refresh()} disabled={busy || disabled} testId="profile-ai-refresh">
          {busy ? a.refreshing : a.refresh}
        </SmallButton>
      </div>
    </Card>
  );
}
