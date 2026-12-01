import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";

import {
  PAYER_DOCUMENT_TYPES,
  PSE_PERSON_TYPES,
  type PayerDocumentType,
  type PseBankView,
  type PsePersonType,
  type TopupMethod,
  type TopupView,
  type WalletView,
} from "@/src/contract/api";

import { errorText } from "../core/api";
import { haptics } from "../core/haptics";
import { useCopy, useLocale } from "../i18n";
import { WALLET_MIN_VERIFICATION_LEVEL } from "@/src/data/rules";

import { useAccount } from "../state/account";
import { api } from "../state/config";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { HomePage } from "./home-pages";
import "./topup.css";

/**
 * «Recargar»: the prepaid balance in pesos, topped up from the phone the way Colombian parking and
 * EV-charging apps do it: the balance on top, a few preset amounts and «otro valor», PSE or a card,
 * a summary, then the bank's or the provider's own secure page, and back here to see the result.
 *
 * Everything comes from the server (`wallet.*` routes): limits, whether top-ups are on, the bank
 * list. The card is never typed in the app: it goes on the provider's page. With no provider
 * configured the screen says top-ups are coming; in development the `sandbox` provider sends the
 * member to `/home/recargar/sandbox`, where they decide what the «bank» answers.
 */

type Load = { status: "loading" } | { status: "ready"; wallet: WalletView } | { status: "off" } | { status: "error"; message: string };

function useWallet(attempt: number): Load {
  const copy = useCopy();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    void api.call("wallet.get", { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setLoad({ status: "ready", wallet: result.data.wallet });
      else if (result.error.code === "feature_off") setLoad({ status: "off" });
      else setLoad({ status: "error", message: errorText(copy.errors, result.error) });
    });
    return () => controller.abort();
  }, [attempt, copy.errors]);
  return load;
}

function digitsOf(value: string): number {
  const digits = value.replace(/\D/g, "").slice(0, 8);
  return digits ? Number(digits) : 0;
}

/** `/home/recargar`: amount, method, payer, summary, pay. */
export function TopupScreen() {
  const copy = useCopy();
  const t = copy.topup;
  const { money, date } = useLocale();
  const navigate = useNavigate();
  const [attempt, setAttempt] = useState(0);
  const load = useWallet(attempt);
  const { account } = useAccount();
  // money only goes into an account whose owner is verified (level 2: provider or in person)
  const verified = (account?.verificationLevel ?? 0) >= WALLET_MIN_VERIFICATION_LEVEL;

  const [preset, setPreset] = useState<number | null>(null);
  const [custom, setCustom] = useState("");
  const [method, setMethod] = useState<TopupMethod>("pse");
  const [personType, setPersonType] = useState<PsePersonType>("natural");
  const [documentType, setDocumentType] = useState<PayerDocumentType>("CC");
  const [documentNumber, setDocumentNumber] = useState("");
  const [bankCode, setBankCode] = useState("");
  const [email, setEmail] = useState("");
  const [banks, setBanks] = useState<PseBankView[] | null>(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // one key per attempt: a double tap or a retry after a lost answer starts the same top-up once
  const key = useRef<string>(crypto.randomUUID());

  const wallet = load.status === "ready" ? load.wallet : null;
  const limits = wallet?.limits;
  const amount = preset ?? digitsOf(custom);

  // the banks, once PSE is the method and top-ups are on
  useEffect(() => {
    if (!wallet?.topupsEnabled || method !== "pse" || banks) return;
    const controller = new AbortController();
    void api.call("wallet.pseBanks", { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted && result.ok) setBanks(result.data.banks);
    });
    return () => controller.abort();
  }, [wallet?.topupsEnabled, method, banks]);

  const amountProblem = useMemo(() => {
    if (!wallet || !limits || amount === 0) return null;
    if (amount < limits.minTopupCop) return t.tooLow(money(limits.minTopupCop));
    if (amount > limits.maxTopupCop) return t.tooHigh(money(limits.maxTopupCop));
    if (amount > wallet.remainingTodayCop) return t.overDaily(money(wallet.remainingTodayCop));
    if (wallet.balanceCop + amount > limits.maxBalanceCop) return t.overBalance;
    return null;
  }, [wallet, limits, amount, money, t]);

  const payerReady =
    method === "card" ||
    (bankCode !== "" && /^[A-Za-z0-9]{5,15}$/.test(documentNumber.trim()) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()));
  const ready = !!wallet?.topupsEnabled && amount > 0 && !amountProblem && payerReady && !sending;

  const pay = async () => {
    if (!ready || !wallet) return;
    haptics.select();
    setSending(true);
    setProblem(null);
    const result = await api.call("wallet.createTopup", {
      body: {
        amountCop: amount,
        method,
        ...(method === "pse" ? { pse: { bankCode, personType, documentType, documentNumber: documentNumber.trim(), email: email.trim() } } : {}),
      },
      idempotencyKey: key.current,
    });
    if (!result.ok) {
      setSending(false);
      haptics.warn();
      setProblem(errorText(copy.errors, result.error));
      // a refused attempt is over: the next one is a new top-up
      key.current = crypto.randomUUID();
      return;
    }
    const next = result.data.next;
    if (next.kind === "redirect") {
      // our own page (the sandbox, a result) stays in the app; the bank's or the provider's page is a full navigation
      if (next.url.startsWith("/")) navigate(next.url);
      else window.location.assign(next.url);
      return;
    }
    navigate(`/home/recargar/${result.data.topup.id}`);
  };

  if (load.status === "loading") {
    return (
      <HomePage testId="topup-page" title={t.title}>
        <p className="tq-muted" data-testid="topup-loading">…</p>
      </HomePage>
    );
  }

  if (load.status === "error") {
    return (
      <HomePage testId="topup-page" title={t.title}>
        <Glass flat style={{ padding: 16 }} data-testid="topup-error">
          <div style={{ fontSize: 14 }}>{load.message}</div>
          <Press className="ghost-button" style={{ marginTop: 12 }} onClick={() => setAttempt((n) => n + 1)} data-testid="topup-retry">{copy.homeSections.usuals.retry}</Press>
        </Glass>
      </HomePage>
    );
  }

  return (
    <HomePage testId="topup-page" title={t.title} note={t.lead}>
      {/* the balance, as on the card */}
      <div className="tp-balance" data-testid="topup-balance">
        <span className="kicker" style={{ color: "rgba(255,255,255,0.72)" }}>{t.balance}</span>
        <span className="serif tp-balance-number">{money(wallet?.balanceCop ?? 0)}</span>
      </div>

      {/* a top-up the bank has not answered yet */}
      {wallet?.pendingTopup ? (
        <Press quiet className="tp-pending" onClick={() => navigate(`/home/recargar/${wallet.pendingTopup!.id}`)} data-testid="topup-pending">
          <span className="kicker" style={{ color: "var(--roast)" }}>{t.pendingKicker}</span>
          <span className="tp-pending-title">{t.pendingTitle(money(wallet.pendingTopup.amountCop))}</span>
          <span className="tp-pending-ref">{t.reference(wallet.pendingTopup.reference)} ›</span>
        </Press>
      ) : null}

      {load.status === "off" || !wallet?.topupsEnabled ? (
        <Glass flat className="tp-off" data-testid="topup-off">
          <span className="tp-off-icon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <rect x="5.5" y="10.5" width="13" height="9.5" rx="2.4" />
              <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
            </svg>
          </span>
          <div>
            <div className="tp-off-title">{t.off}</div>
            <div className="tp-off-body">{t.offBody}</div>
          </div>
        </Glass>
      ) : !verified ? (
        <Glass flat className="tp-off" data-testid="topup-needs-identity">
          <span className="tp-off-icon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3.5 5 6.5v5c0 4.2 3 7.6 7 9 4-1.4 7-4.8 7-9v-5l-7-3Z" />
              <path d="M9 12l2.2 2.2L15.5 10" />
            </svg>
          </span>
          <div>
            <div className="tp-off-title">{t.needsIdentity}</div>
            <div className="tp-off-body">{t.needsIdentityBody}</div>
            <Press className="ink-button" style={{ marginTop: 12, minHeight: 44 }} onClick={() => navigate("/home/verificar")} data-testid="topup-verify">{t.verifyCta}</Press>
          </div>
        </Glass>
      ) : (
        <>
          {/* how much */}
          <section className="tp-section">
            <h2 className="tp-h">{t.amount}</h2>
            <div className="tp-presets" role="group" aria-label={t.amount}>
              {wallet.limits.presetsCop.map((value) => (
                <Press
                  key={value}
                  quiet
                  className={preset === value ? "tp-preset on" : "tp-preset"}
                  aria-pressed={preset === value}
                  onClick={() => {
                    setPreset(value);
                    setCustom("");
                  }}
                  data-testid={`topup-preset-${value}`}
                >
                  {money(value)}
                </Press>
              ))}
            </div>
            <label className="tp-field">
              <span>{t.other}</span>
              <input
                inputMode="numeric"
                placeholder={t.otherPlaceholder}
                value={custom ? money(digitsOf(custom)) : ""}
                onChange={(event) => {
                  setCustom(event.target.value);
                  setPreset(null);
                }}
                data-testid="topup-custom"
              />
            </label>
            <div className={amountProblem ? "tp-hint bad" : "tp-hint"} data-testid="topup-amount-hint">
              {amountProblem ?? t.range(money(wallet.limits.minTopupCop), money(wallet.limits.maxTopupCop))}
            </div>
          </section>

          {/* how */}
          <section className="tp-section">
            <h2 className="tp-h">{t.method}</h2>
            <div className="tp-methods" role="radiogroup" aria-label={t.method}>
              {wallet.methods.map((id) => (
                <Press key={id} quiet role="radio" aria-checked={method === id} className={method === id ? "tp-method on" : "tp-method"} onClick={() => setMethod(id)} data-testid={`topup-method-${id}`}>
                  <span className="tp-method-icon" aria-hidden="true">
                    {id === "pse" ? (
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M3.5 9.5 12 4.5l8.5 5M5.5 10v7M10 10v7M14 10v7M18.5 10v7M3.5 19.5h17" />
                      </svg>
                    ) : (
                      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="2.8" y="5.5" width="18.4" height="13" rx="2.4" />
                        <path d="M2.8 9.6h18.4M6.4 15h4.2" />
                      </svg>
                    )}
                  </span>
                  <span className="grow">
                    <span className="tp-method-name">{id === "pse" ? t.pse : t.card}</span>
                    <span className="tp-method-hint">{id === "pse" ? t.pseHint : t.cardHint}</span>
                  </span>
                  <span className={method === id ? "tp-radio on" : "tp-radio"} aria-hidden="true" />
                </Press>
              ))}
            </div>
          </section>

          {/* the payer, for PSE */}
          {method === "pse" ? (
            <section className="tp-section" data-testid="topup-payer">
              <h2 className="tp-h">{t.payer}</h2>
              <div className="tp-segment" role="radiogroup" aria-label={t.personType}>
                {PSE_PERSON_TYPES.map((id) => (
                  <Press key={id} quiet role="radio" aria-checked={personType === id} className={personType === id ? "on" : ""} onClick={() => setPersonType(id)} data-testid={`topup-person-${id}`}>
                    {t.persons[id]}
                  </Press>
                ))}
              </div>
              <label className="tp-field">
                <span>{t.documentType}</span>
                <select value={documentType} onChange={(event) => setDocumentType(event.target.value as PayerDocumentType)} data-testid="topup-doc-type">
                  {PAYER_DOCUMENT_TYPES.map((id) => (
                    <option key={id} value={id}>{t.documents[id]}</option>
                  ))}
                </select>
              </label>
              <label className="tp-field">
                <span>{t.documentNumber}</span>
                <input inputMode={documentType === "PP" ? "text" : "numeric"} autoComplete="off" value={documentNumber} onChange={(event) => setDocumentNumber(event.target.value.replace(/[^A-Za-z0-9]/g, "").slice(0, 15))} data-testid="topup-doc-number" />
              </label>
              <label className="tp-field">
                <span>{t.bank}</span>
                <select value={bankCode} onChange={(event) => setBankCode(event.target.value)} disabled={!banks} data-testid="topup-bank">
                  <option value="">{banks ? t.chooseBank : t.loadingBanks}</option>
                  {(banks ?? []).map((bank) => (
                    <option key={bank.code} value={bank.code}>{bank.name}</option>
                  ))}
                </select>
              </label>
              <label className="tp-field">
                <span>{t.email}</span>
                <input type="email" inputMode="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} data-testid="topup-email" />
              </label>
              <div className="tp-hint">{t.payerNote}</div>
            </section>
          ) : null}

          {/* the summary and the button */}
          <section className="tp-summary" data-testid="topup-summary">
            <div className="tp-summary-row">
              <span>{t.youTopUp}</span>
              <span className="serif">{amount > 0 ? money(amount) : "—"}</span>
            </div>
            <div className="tp-summary-row">
              <span>{t.via}</span>
              <span>{method === "pse" ? `${t.pse}${bankCode && banks ? ` · ${banks.find((bank) => bank.code === bankCode)?.name ?? ""}` : ""}` : t.card}</span>
            </div>
            <div className="tp-summary-note">{copy.wallet.earnsDouble}</div>
            {problem ? <div className="tp-hint bad" data-testid="topup-problem">{problem}</div> : null}
            <Press className="ink-button" style={{ marginTop: 14 }} disabled={!ready} onClick={() => void pay()} data-testid="topup-pay">
              {sending ? t.paying : t.pay(amount > 0 ? money(amount) : money(0))}
            </Press>
            <div className="tp-hint" style={{ textAlign: "center" }}>{t.secure}</div>
          </section>
        </>
      )}

      {/* the balance's own statement */}
      {wallet ? (
        <section className="tp-section" data-testid="topup-movements">
          <h2 className="tp-h">{t.movements}</h2>
          {wallet.movements.length === 0 ? (
            <div className="tp-hint">{t.noMovements}</div>
          ) : (
            wallet.movements.map((movement) => (
              <div key={movement.id} className="tp-move">
                <span className="grow">
                  <span className="tp-move-kind">{t.kinds[movement.kind]}</span>
                  <span className="tp-move-when">{date(movement.at)}{movement.reference ? ` · ${movement.reference}` : ""}</span>
                </span>
                <span className={movement.deltaCop > 0 ? "tp-move-amount plus" : "tp-move-amount"}>
                  {movement.deltaCop > 0 ? "+" : "−"}
                  {money(Math.abs(movement.deltaCop))}
                </span>
              </div>
            ))
          )}
        </section>
      ) : null}
    </HomePage>
  );
}

/** `/home/recargar/:id`: where the bank or the provider sends the member back. Asks again while it is pending. */
export function TopupResultScreen() {
  const copy = useCopy();
  const t = copy.topup;
  const { money } = useLocale();
  const navigate = useNavigate();
  const { id = "" } = useParams();
  const [topup, setTopup] = useState<TopupView | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    const ask = async () => {
      const result = await api.call("wallet.topup", { params: { id } });
      if (!alive) return;
      if (!result.ok) {
        setProblem(errorText(copy.errors, result.error));
        return;
      }
      setTopup(result.data.topup);
      setBalance(result.data.balanceCop);
      if (result.data.topup.status === "pending" || result.data.topup.status === "created") timer = window.setTimeout(() => void ask(), 3000);
      else if (result.data.topup.status === "approved") haptics.success();
    };
    void ask();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [id, copy.errors]);

  const status = topup?.status;
  const [title, body] =
    status === "approved"
      ? [t.approvedTitle(money(topup!.amountCop)), t.approvedBody(money(balance ?? 0))]
      : status === "declined"
        ? [t.declinedTitle, t.declinedBody]
        : status === "expired"
          ? [t.expiredTitle, t.expiredBody]
          : status === "error"
            ? [t.errorTitle, t.errorBody]
            : topup
              ? [t.pendingTitle(money(topup.amountCop)), t.pendingBody]
              : [t.pendingKicker, ""];

  return (
    <HomePage testId="topup-result" title={t.title}>
      {problem ? (
        <Glass flat style={{ padding: 16 }} data-testid="topup-result-error">{problem}</Glass>
      ) : (
        <motion.div className="tp-result" data-status={status ?? "loading"} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} data-testid="topup-result-card">
          <span className="tp-result-icon" aria-hidden="true">
            {status === "approved" ? (
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            ) : status === "declined" || status === "expired" || status === "error" ? (
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M7 7l10 10M17 7L7 17" /></svg>
            ) : (
              <span className="tp-spinner" />
            )}
          </span>
          <div className="serif tp-result-title" data-testid="topup-result-title">{title}</div>
          {body ? <div className="tp-result-body">{body}</div> : null}
          {topup ? <div className="tp-result-ref">{t.reference(topup.reference)}</div> : null}
          <div className="tp-result-actions">
            {status && status !== "pending" && status !== "created" && status !== "approved" ? (
              <Press className="ink-button" onClick={() => navigate("/home/recargar")} data-testid="topup-again">{t.again}</Press>
            ) : null}
            <Press className="ghost-button" onClick={() => navigate("/home")} data-testid="topup-done">{t.done}</Press>
          </div>
        </motion.div>
      )}
    </HomePage>
  );
}

/** `/home/recargar/sandbox?topup=<id>`: development only. The «bank» of the sandbox provider. */
export function TopupSandboxScreen() {
  const copy = useCopy();
  const t = copy.topup;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const id = params.get("topup") ?? "";
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const decide = async (outcome: "approved" | "declined") => {
    setBusy(true);
    const result = await api.call("wallet.sandboxDecide", { params: { id }, body: { outcome } });
    setBusy(false);
    if (!result.ok) {
      setProblem(errorText(copy.errors, result.error));
      return;
    }
    navigate(`/home/recargar/${id}`, { replace: true });
  };

  return (
    <HomePage testId="topup-sandbox" title={t.sandboxTitle} note={t.sandboxBody}>
      <div className="kicker" style={{ color: "var(--roast)" }}>{t.sandboxKicker}</div>
      <div className="tp-result-actions" style={{ marginTop: 14 }}>
        <Press className="ink-button" disabled={busy || !id} onClick={() => void decide("approved")} data-testid="sandbox-approve">{t.sandboxApprove}</Press>
        <Press className="ghost-button" disabled={busy || !id} onClick={() => void decide("declined")} data-testid="sandbox-decline">{t.sandboxDecline}</Press>
      </div>
      {problem ? <div className="tp-hint bad" style={{ marginTop: 12 }}>{problem}</div> : null}
    </HomePage>
  );
}
