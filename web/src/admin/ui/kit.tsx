import type { ReactNode } from "react";

import type { Ratio } from "@/src/contract/api";

import { staffErrorText, useStaffCopy } from "../../staff/i18n/es";
import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import type { ApiFailure } from "../../core/api";
import { readRatio, type Change } from "../core/numbers";

/* ------------------------------------------------------------------ */
/* Page and cards                                                      */
/* ------------------------------------------------------------------ */

export function AdminPage({ kicker, title, actions, children, testId }: { kicker: string; title: string; actions?: ReactNode; children: ReactNode; testId: string }) {
  return (
    <div className="adm-page" data-testid={testId}>
      <header className="adm-head">
        <div>
          <div className="kicker">{kicker}</div>
          <h1 className="serif adm-title">{title}</h1>
        </div>
        {actions ? <div className="adm-head-actions">{actions}</div> : null}
      </header>
      {children}
    </div>
  );
}

type CardProps = {
  title?: string;
  sub?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  /** Width in the grid: `full` (default), `half`, `third`, `twoThirds`. */
  span?: "full" | "half" | "third" | "twoThirds";
  testId?: string;
};

export function Card({ title, sub, actions, children, span = "full", testId }: CardProps) {
  const spanClass = span === "half" ? "adm-half" : span === "third" ? "adm-third" : span === "twoThirds" ? "adm-two-thirds" : "adm-full";
  return (
    <Glass flat className={`adm-card ${spanClass}`} data-testid={testId}>
      {title || actions ? (
        <div className="adm-card-head">
          <div>
            {title ? <h2 className="adm-card-title">{title}</h2> : null}
            {sub ? <div className="adm-card-sub">{sub}</div> : null}
          </div>
          {actions ? <div className="adm-card-actions">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </Glass>
  );
}

export function SmallButton({ children, onClick, testId, disabled, ink }: { children: ReactNode; onClick: () => void; testId: string; disabled?: boolean; ink?: boolean }) {
  return (
    <Press type="button" quiet className={ink ? "adm-small-button ink" : "adm-small-button"} onClick={onClick} disabled={disabled} data-testid={testId}>
      {children}
    </Press>
  );
}

/* ------------------------------------------------------------------ */
/* Tiles                                                               */
/* ------------------------------------------------------------------ */

type TileProps = {
  label: string;
  value: string;
  /** A value that is a sentence ("En construcción"), set smaller and grey. */
  muted?: boolean;
  sub?: ReactNode;
  change?: Change;
  changeLabel?: string;
  tags?: string[];
  testId: string;
  /** Three a row on a laptop instead of four. */
  third?: boolean;
};

export function Tile({ label, value, muted, sub, change, changeLabel, tags, testId, third }: TileProps) {
  return (
    <Glass flat className={third ? "adm-tile adm-third adm-tile-third" : "adm-tile adm-tile-cell"} data-testid={testId}>
      <div className="adm-tile-label">{label}</div>
      <div className={muted ? "adm-tile-value muted" : "adm-tile-value"} data-testid={`${testId}-value`}>
        {value}
      </div>
      {sub ? <div className="adm-tile-sub">{sub}</div> : null}
      {change || (tags && tags.length) ? (
        <div className="adm-tile-foot">
          {change ? (
            <span>
              <span className={change.direction === "down" ? "adm-change down" : "adm-change"}>{change.text}</span> {changeLabel}
            </span>
          ) : null}
          {tags?.map((tag) => (
            <span key={tag} className="adm-tag">
              {tag}
            </span>
          ))}
        </div>
      ) : null}
    </Glass>
  );
}

/** A ratio: the percentage and "x de y", or only "x de y" and why there is no percentage yet. */
export function RatioTile({ label, ratio, sub, testId }: { label: string; ratio: Ratio; sub?: ReactNode; testId: string }) {
  const copy = useStaffCopy().admin;
  const reading = readRatio(ratio, copy.of);
  if (reading.kind === "value") {
    return <Tile label={label} value={reading.big} sub={<>{reading.detail}{sub ? <> · {sub}</> : null}</>} testId={testId} />;
  }
  const why = reading.reason === "programme_wide_only" ? copy.state.programmeWideOnly : copy.state.insufficient;
  return (
    <Tile
      label={label}
      value={reading.reason === "programme_wide_only" ? why : reading.detail}
      muted={reading.reason === "programme_wide_only"}
      sub={
        reading.reason === "programme_wide_only" ? undefined : (
          <>
            <span className="adm-insufficient">{why}</span>
            {reading.reason ? <> · {copy.state.reasons[reading.reason]}</> : null}
          </>
        )
      }
      testId={testId}
    />
  );
}

/** A thin bar of one ratio: one number needs no chart. */
export function Proportion({ value, label }: { value: number; label: string }) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  return (
    <div className="adm-proportion" role="img" aria-label={label} style={{ background: "rgba(27,22,18,0.07)" }}>
      <div className="adm-proportion" style={{ width: `${pct > 0 ? Math.max(pct, 1) : 0}%`, background: "var(--roast)" }} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* States                                                              */
/* ------------------------------------------------------------------ */

export function LoadingGrid({ tiles = 8, charts = 2 }: { tiles?: number; charts?: number }) {
  const copy = useStaffCopy().admin.state;
  return (
    <div className="adm-grid" aria-busy="true" aria-label={copy.loading} data-testid="admin-loading">
      {Array.from({ length: tiles }, (_, i) => (
        <div key={`t${i}`} className="adm-skeleton adm-tile-cell" />
      ))}
      {Array.from({ length: charts }, (_, i) => (
        <div key={`c${i}`} className="adm-skeleton adm-half" style={{ minHeight: 260 }} />
      ))}
    </div>
  );
}

export function ErrorCard({ error, onRetry, testId = "admin-error" }: { error: ApiFailure; onRetry: () => void; testId?: string }) {
  const copy = useStaffCopy().admin.state;
  return (
    <Glass flat className="adm-error" data-testid={testId} role="alert">
      <div style={{ fontSize: 15, lineHeight: 1.45 }}>{staffErrorText(error)}</div>
      <SmallButton onClick={onRetry} testId={`${testId}-retry`} ink>
        {copy.retry}
      </SmallButton>
    </Glass>
  );
}

export function Empty({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className="adm-note" style={{ padding: "8px 0" }} data-testid={testId}>
      {children}
    </div>
  );
}

export function LockIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3" y="7" width="10" height="7" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}
