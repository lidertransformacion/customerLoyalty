import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";

import type { IdentityReason, IdentitySessionView, IdentityView } from "@/src/contract/api";

import { errorText } from "../core/api";
import { haptics } from "../core/haptics";
import { useCopy } from "../i18n";
import { api, useConfig } from "../state/config";
import { Check } from "../ui/check";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { HomePage } from "./home-pages";
import "./topup.css";
import "./identity.css";

/**
 * «Verifica tu identidad» (schema 11): verification level 2 with the member's document and a
 * liveness check, done on the provider's own page. Before starting, a separate and optional consent
 * for biometric data (Ley 1581: datos sensibles), with the provider named and the promise that
 * Libertario keeps only the result. Everything comes from the server (`identity.*`); in development
 * the `sandbox` provider sends the member to `/home/verificar/sandbox`.
 */

type Load = { status: "loading" } | { status: "ready"; identity: IdentityView } | { status: "off" } | { status: "error"; message: string };

const PROVIDER_NAMES: Record<string, string> = { sandbox: "un proveedor de prueba" };

/** `/home/verificar` */
export function IdentityScreen() {
  const copy = useCopy();
  const t = copy.identity;
  const navigate = useNavigate();
  const { policy } = useConfig();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [accepted, setAccepted] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const key = useRef<string>(crypto.randomUUID());

  useEffect(() => {
    const controller = new AbortController();
    void api.call("identity.get", { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) setLoad({ status: "ready", identity: result.data.identity });
      else if (result.error.code === "feature_off") setLoad({ status: "off" });
      else setLoad({ status: "error", message: errorText(copy.errors, result.error) });
    });
    return () => controller.abort();
  }, [copy.errors]);

  const identity = load.status === "ready" ? load.identity : null;
  const provider = identity?.provider ? PROVIDER_NAMES[identity.provider] ?? identity.provider : t.consentProvider;
  const canStart = !!identity?.enabled && identity.attemptsLeftToday > 0 && accepted && !sending;

  const start = async () => {
    if (!canStart || !identity) return;
    haptics.select();
    setSending(true);
    setProblem(null);
    const result = await api.call("identity.start", { body: { acceptBiometrics: true, consentVersion: identity.consentVersion }, idempotencyKey: key.current });
    if (!result.ok) {
      setSending(false);
      haptics.warn();
      setProblem(errorText(copy.errors, result.error));
      key.current = crypto.randomUUID();
      return;
    }
    const next = result.data.next;
    if (next.kind === "redirect") {
      if (next.url.startsWith("/")) navigate(next.url);
      else window.location.assign(next.url);
      return;
    }
    navigate(`/home/verificar/${result.data.session.id}`);
  };

  if (load.status === "loading") {
    return (
      <HomePage testId="identity-page" title={t.title}>
        <p className="tp-hint">…</p>
      </HomePage>
    );
  }

  if (identity && identity.verificationLevel >= 2) {
    return (
      <HomePage testId="identity-page" title={t.title}>
        <div className="tp-result" data-status="approved" data-testid="identity-verified">
          <span className="tp-result-icon" aria-hidden="true">
            <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
          </span>
          <div className="serif tp-result-title">{t.verified}</div>
          <div className="tp-result-body">{t.verifiedBody}</div>
        </div>
      </HomePage>
    );
  }

  const pending = identity?.latest && identity.latest.status === "pending" ? identity.latest : null;

  return (
    <HomePage testId="identity-page" title={t.title} note={t.lead}>
      {pending ? (
        <Press quiet className="tp-pending" onClick={() => navigate(`/home/verificar/${pending.id}`)} data-testid="identity-pending">
          <span className="tp-pending-title">{t.pendingTitle}</span>
          <span className="tp-pending-ref">{t.pendingBody} ›</span>
        </Press>
      ) : null}

      <section className="tp-section">
        <h2 className="tp-h">{t.unlocks}</h2>
        <ul className="id-list" data-testid="identity-unlocks">
          {t.unlockList.map((line) => (
            <li key={line}>
              <span className="id-tick" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
              </span>
              {line}
            </li>
          ))}
        </ul>
      </section>

      <section className="tp-section">
        <h2 className="tp-h">{t.steps}</h2>
        <ol className="id-steps">
          {t.stepList.map((line, index) => (
            <li key={line}>
              <span className="rw-step-n">{index + 1}</span>
              <span>{line}</span>
            </li>
          ))}
        </ol>
      </section>

      {/* the alternative without biometrics (Decreto 1377 art. 6): in person, with the physical cédula */}
      <div className="id-alt" data-testid="identity-in-person">
        <div className="id-consent-title">{t.inPersonTitle}</div>
        <div className="tp-hint" style={{ marginTop: 4 }}>{t.inPersonBody}</div>
      </div>

      {load.status === "off" || !identity?.enabled ? (
        <Glass flat className="tp-off" data-testid="identity-off">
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
      ) : load.status === "error" ? (
        <div className="tp-hint bad">{load.message}</div>
      ) : (
        <section className="tp-summary" data-testid="identity-consent">
          <div className="id-consent-title">{t.consentTitle}</div>
          <p className="id-consent-text">{t.consentText(provider)}</p>
          {policy ? (
            <a className="id-policy" href={policy.dataPolicyUrl} target="_blank" rel="noreferrer" data-testid="identity-policy">{t.policy} ›</a>
          ) : null}
          <Check checked={accepted} onChange={setAccepted} label={t.consentCheck} testId="identity-accept" />
          {problem ? <div className="tp-hint bad">{problem}</div> : null}
          <Press className="ink-button" style={{ marginTop: 10 }} disabled={!canStart} onClick={() => void start()} data-testid="identity-start">
            {sending ? t.starting : t.start}
          </Press>
          <div className="tp-hint" style={{ textAlign: "center" }}>
            {identity.attemptsLeftToday > 0 ? `${t.secure} ${t.attemptsLeft(identity.attemptsLeftToday)}` : t.noAttempts}
          </div>
        </section>
      )}
    </HomePage>
  );
}

/** `/home/verificar/:id`: where the provider sends the member back. Asks again while it is pending. */
export function IdentityResultScreen() {
  const copy = useCopy();
  const t = copy.identity;
  const navigate = useNavigate();
  const { id = "" } = useParams();
  const [session, setSession] = useState<IdentitySessionView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    const ask = async () => {
      const result = await api.call("identity.session", { params: { id } });
      if (!alive) return;
      if (!result.ok) {
        setProblem(errorText(copy.errors, result.error));
        return;
      }
      setSession(result.data.session);
      if (result.data.session.status === "pending") timer = window.setTimeout(() => void ask(), 4000);
      else if (result.data.session.status === "approved") haptics.success();
    };
    void ask();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [id, copy.errors]);

  const status = session?.status;
  const reason = (session?.reason ?? null) as IdentityReason | null;
  const [title, body] =
    status === "approved"
      ? [t.approvedTitle, t.approvedBody]
      : status === "declined"
        ? [t.declinedTitle, reason ? t.reasons[reason] : ""]
        : status === "resubmission"
          ? [t.resubmissionTitle, reason ? t.reasons[reason] : ""]
          : status === "expired"
            ? [t.expiredTitle, t.expiredBody]
            : status === "error"
              ? [t.errorTitle, t.reasons.provider_error]
              : [t.pendingTitle, t.pendingBody];

  return (
    <HomePage testId="identity-result" title={t.title}>
      {problem ? (
        <Glass flat style={{ padding: 16 }}>{problem}</Glass>
      ) : (
        <motion.div className="tp-result" data-status={status ?? "loading"} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} data-testid="identity-result-card">
          <span className="tp-result-icon" aria-hidden="true">
            {status === "approved" ? (
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            ) : status && status !== "pending" ? (
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M7 7l10 10M17 7L7 17" /></svg>
            ) : (
              <span className="tp-spinner" />
            )}
          </span>
          <div className="serif tp-result-title" data-testid="identity-result-title">{title}</div>
          {body ? <div className="tp-result-body">{body}</div> : null}
          <div className="tp-result-actions">
            {status === "declined" || status === "resubmission" || status === "expired" || status === "error" ? (
              <Press className="ink-button" onClick={() => navigate("/home/verificar")} data-testid="identity-again">{t.again}</Press>
            ) : null}
            <Press className="ghost-button" onClick={() => navigate("/home")} data-testid="identity-done">{t.done}</Press>
          </div>
        </motion.div>
      )}
    </HomePage>
  );
}

/** `/home/verificar/sandbox?session=<id>`: development only. The «provider» of the sandbox. */
export function IdentitySandboxScreen() {
  const copy = useCopy();
  const t = copy.identity;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const id = params.get("session") ?? "";
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const decide = async (outcome: "approved" | "declined" | "resubmission") => {
    setBusy(true);
    const result = await api.call("identity.sandboxDecide", {
      params: { id },
      body: outcome === "approved" ? { outcome } : { outcome, reason: outcome === "declined" ? "face_mismatch" : "document_unreadable" },
    });
    setBusy(false);
    if (!result.ok) {
      setProblem(errorText(copy.errors, result.error));
      return;
    }
    navigate(`/home/verificar/${id}`, { replace: true });
  };

  return (
    <HomePage testId="identity-sandbox" title={t.sandboxTitle} note={t.sandboxBody}>
      <div className="kicker" style={{ color: "var(--roast)" }}>{t.sandboxKicker}</div>
      <div className="tp-result-actions" style={{ marginTop: 14 }}>
        <Press className="ink-button" disabled={busy || !id} onClick={() => void decide("approved")} data-testid="identity-sandbox-approve">{t.sandboxApprove}</Press>
        <Press className="ghost-button" disabled={busy || !id} onClick={() => void decide("declined")} data-testid="identity-sandbox-decline">{t.sandboxDecline}</Press>
        <Press className="ghost-button" disabled={busy || !id} onClick={() => void decide("resubmission")} data-testid="identity-sandbox-resubmit">{t.sandboxResubmit}</Press>
      </div>
      {problem ? <div className="tp-hint bad" style={{ marginTop: 12 }}>{problem}</div> : null}
    </HomePage>
  );
}
