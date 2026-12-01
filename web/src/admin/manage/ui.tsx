import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { dateFromKey } from "@/src/format";

import type { ApiFailure, ApiResult } from "../../core/api";
import { haptics } from "../../core/haptics";
import { staffErrorText, useStaffCopy } from "../../staff/i18n/es";
import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { Sheet } from "../../ui/sheet";
import { bogotaParts } from "./core/dates";
import type { FieldIssue, Issues } from "./core/forms";

/**
 * The pieces every Gestión screen is built from: the heading, a list that loads, tags, choice
 * pills, a sheet with a form, a sheet that asks before something is undone, and the date fields.
 * Built on the app's own `Glass`, `Press` and `Sheet`; no copy lives here.
 */

export function useManageCopy() {
  return useStaffCopy().admin.manage;
}

/* ------------------------------------------------------------------ */
/* Dates as people read them (Bogotá)                                  */
/* ------------------------------------------------------------------ */

/** `30 nov 2026`. */
export function formatDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const parts = bogotaParts(iso);
  return parts ? dateFromKey(parts.dateKey) : "";
}

/** `30 nov 2026, 14:05`. */
export function useFormatDayTime(): (iso: string | null | undefined) => string {
  const copy = useManageCopy().common;
  return useCallback(
    (iso) => {
      if (!iso) return "";
      const parts = bogotaParts(iso);
      return parts ? copy.dayTime(dateFromKey(parts.dateKey), parts.time) : "";
    },
    [copy],
  );
}

/* ------------------------------------------------------------------ */
/* Loading a list                                                      */
/* ------------------------------------------------------------------ */

export type Load<T> = { status: "loading" } | { status: "error"; error: ApiFailure } | { status: "ready"; data: T };

/**
 * Loads once on mount and again on `reload()`. `set` replaces what is on screen after a write,
 * so a saved row shows without asking the server for the whole list again.
 */
export function useLoad<T>(fetcher: (signal: AbortSignal) => Promise<ApiResult<T>>): {
  load: Load<T>;
  reload: () => void;
  set: (update: (data: T) => T) => void;
} {
  const [load, setLoad] = useState<Load<T>>({ status: "loading" });
  const [round, setRound] = useState(0);
  const ref = useRef(fetcher);
  ref.current = fetcher;

  useEffect(() => {
    const controller = new AbortController();
    setLoad((current) => (current.status === "ready" ? current : { status: "loading" }));
    void ref.current(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setLoad(result.ok ? { status: "ready", data: result.data } : { status: "error", error: result.error });
    });
    return () => controller.abort();
  }, [round]);

  const reload = useCallback(() => setRound((value) => value + 1), []);
  const set = useCallback((update: (data: T) => T) => {
    setLoad((current) => (current.status === "ready" ? { status: "ready", data: update(current.data) } : current));
  }, []);
  return { load, reload, set };
}

/** Skeleton while loading, the error with a retry, or the list. */
export function LoadView<T>({ load, onRetry, testId, children }: { load: Load<T>; onRetry: () => void; testId: string; children: (data: T) => ReactNode }) {
  const copy = useManageCopy().common;
  if (load.status === "loading") {
    return (
      <div className="manage-list" aria-busy="true" data-testid={`${testId}-loading`}>
        {[0, 1, 2].map((index) => (
          <Glass key={index} flat className="manage-card manage-skeleton">
            <span className="sr-only">{copy.loading}</span>
          </Glass>
        ))}
      </div>
    );
  }
  if (load.status === "error") {
    return (
      <Glass flat className="manage-card manage-error" role="alert" data-testid={`${testId}-error`}>
        <p>{staffErrorText(load.error)}</p>
        <Press type="button" className="ghost-button manage-small-button" onClick={onRetry} data-testid={`${testId}-retry`}>
          {copy.retry}
        </Press>
      </Glass>
    );
  }
  return <>{children(load.data)}</>;
}

/* ------------------------------------------------------------------ */
/* Heading, tags, rows                                                 */
/* ------------------------------------------------------------------ */

export function ManageHeader({ title, lead, action }: { title: string; lead: string; action?: { label: string; onClick: () => void; testId: string; disabled?: boolean } }) {
  return (
    <header className="manage-header">
      <div className="grow">
        <h1 className="serif manage-title">{title}</h1>
        <p className="manage-lead">{lead}</p>
      </div>
      {action ? (
        <Press type="button" className="ink-button manage-add" disabled={action.disabled} onClick={action.onClick} data-testid={action.testId}>
          {action.label}
        </Press>
      ) : null}
    </header>
  );
}

export type Tone = "ok" | "warn" | "muted" | "ink" | "roast";

export function Tag({ tone = "muted", children, testId }: { tone?: Tone; children: ReactNode; testId?: string }) {
  return (
    <span className={`manage-tag ${tone}`} data-testid={testId}>
      {children}
    </span>
  );
}

/** A quiet action under a card. */
export function RowAction({ children, onClick, testId, danger, disabled }: { children: ReactNode; onClick: () => void; testId: string; danger?: boolean; disabled?: boolean }) {
  return (
    <Press type="button" quiet className={danger ? "manage-action danger" : "manage-action"} onClick={onClick} disabled={disabled} data-testid={testId}>
      {children}
    </Press>
  );
}

export function Empty({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <Glass flat className="manage-card manage-empty" data-testid={testId}>
      {children}
    </Glass>
  );
}

/* ------------------------------------------------------------------ */
/* Choices                                                             */
/* ------------------------------------------------------------------ */

type Option<T extends string | number> = { value: T; label: string; hint?: string };

/** One of several, as pills that stay pressed. */
export function ChoicePills<T extends string | number>({
  label,
  options,
  value,
  onChange,
  testId,
  error,
  hint,
}: {
  label: string;
  options: readonly Option<T>[];
  value: T | null;
  onChange: (value: T) => void;
  testId: string;
  error?: string;
  hint?: string;
}) {
  const chosen = options.find((option) => option.value === value);
  return (
    <fieldset className="manage-fieldset" data-testid={testId}>
      <legend className="manage-legend">{label}</legend>
      <div className="manage-pills" role="radiogroup" aria-label={label}>
        {options.map((option) => (
          <Press
            key={String(option.value)}
            type="button"
            quiet
            role="radio"
            aria-checked={option.value === value}
            className="manage-pill"
            onClick={() => onChange(option.value)}
            data-testid={`${testId}-${option.value}`}
          >
            {option.label}
          </Press>
        ))}
      </div>
      {error ? <div className="staff-error manage-under" data-testid={`${testId}-error`}>{error}</div> : chosen?.hint || hint ? <div className="staff-hint manage-under">{chosen?.hint ?? hint}</div> : null}
    </fieldset>
  );
}

/** Any number of several. */
export function MultiPills<T extends string>({
  label,
  options,
  value,
  onChange,
  testId,
  error,
  hint,
}: {
  label: string;
  options: readonly Option<T>[];
  value: readonly T[];
  onChange: (value: T[]) => void;
  testId: string;
  error?: string;
  hint?: string;
}) {
  return (
    <fieldset className="manage-fieldset" data-testid={testId}>
      <legend className="manage-legend">{label}</legend>
      <div className="manage-pills">
        {options.map((option) => {
          const on = value.includes(option.value);
          return (
            <Press
              key={option.value}
              type="button"
              quiet
              aria-pressed={on}
              className="manage-pill"
              onClick={() => onChange(on ? value.filter((item) => item !== option.value) : [...value, option.value])}
              data-testid={`${testId}-${option.value}`}
            >
              {option.label}
            </Press>
          );
        })}
      </div>
      {error ? <div className="staff-error manage-under" data-testid={`${testId}-error`}>{error}</div> : hint ? <div className="staff-hint manage-under">{hint}</div> : null}
    </fieldset>
  );
}

/* ------------------------------------------------------------------ */
/* Fields the staff field does not cover                               */
/* ------------------------------------------------------------------ */

/** A day, or a day and an hour, as the browser's own picker. */
export function DateField({
  label,
  value,
  onChange,
  testId,
  withTime,
  hint,
  error,
  min,
  clearLabel,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  testId: string;
  withTime?: boolean;
  hint?: string;
  error?: string;
  min?: string;
  clearLabel?: string;
}) {
  return (
    <div>
      <div className="staff-field-row">
        <Glass flat className="glass-field staff-field grow manage-date" style={{ borderRadius: 18, background: "rgba(246,241,234,0.7)", outline: error ? "1.5px solid var(--roast)" : "none" }}>
          <label htmlFor={testId}>{label}</label>
          <input id={testId} type={withTime ? "datetime-local" : "date"} value={value} min={min} onChange={(event) => onChange(event.target.value)} aria-invalid={error ? true : undefined} data-testid={testId} />
        </Glass>
        {clearLabel && value ? (
          <Press type="button" quiet className="staff-chip" style={{ minHeight: 54 }} onClick={() => onChange("")} data-testid={`${testId}-clear`}>
            {clearLabel}
          </Press>
        ) : null}
      </div>
      {hint && !error ? <div className="staff-hint manage-under">{hint}</div> : null}
      {error ? <div className="staff-error manage-under" data-testid={`${testId}-error`}>{error}</div> : null}
    </div>
  );
}

/** A paragraph, with how much is left. */
export function TextArea({ label, value, onChange, testId, max, error, hint, count }: { label: string; value: string; onChange: (value: string) => void; testId: string; max: number; error?: string; hint?: string; count: string }) {
  return (
    <div>
      <Glass flat className="glass-field staff-field" style={{ borderRadius: 18, background: "rgba(246,241,234,0.7)", outline: error ? "1.5px solid var(--roast)" : "none" }}>
        <label htmlFor={testId}>{label}</label>
        <textarea id={testId} value={value} rows={3} maxLength={max * 2} onChange={(event) => onChange(event.target.value)} aria-invalid={error ? true : undefined} data-testid={testId} className="manage-textarea" />
      </Glass>
      <div className="manage-under manage-count-row">
        {error ? <span className="staff-error" data-testid={`${testId}-error`}>{error}</span> : <span className="staff-hint">{hint}</span>}
        <span className={value.length > max ? "staff-error" : "staff-hint"}>{count}</span>
      </div>
    </div>
  );
}

/** An on/off inside a form (not a flag): the same slide as the member's settings. */
export { Toggle } from "../../ui/toggle";

/* ------------------------------------------------------------------ */
/* Issues                                                              */
/* ------------------------------------------------------------------ */

type IssueTexts = Partial<Record<string, Partial<Record<FieldIssue, string>>>>;

/** The sentence for one refused field: the form's own, or the general one. */
export function useIssueText<F extends string>(issues: Issues<F>, own?: IssueTexts): (field: F) => string | undefined {
  const general = useManageCopy().issues;
  return (field: F) => {
    const issue = issues[field];
    if (!issue) return undefined;
    return own?.[field]?.[issue] ?? general[issue];
  };
}

/* ------------------------------------------------------------------ */
/* Sheets                                                              */
/* ------------------------------------------------------------------ */

/**
 * The kicker and title of a sheet, inside the same column as its content: on a laptop the sheet
 * spans the canvas and its body is centred, so the heading goes with the body.
 */
export function SheetHead({ kicker, title }: { kicker?: string; title: string }) {
  return (
    <div className="manage-sheet-head">
      {kicker ? <div className="kicker">{kicker}</div> : null}
      <h2 className="serif">{title}</h2>
    </div>
  );
}

/** A sheet holding one form: the fields, the general error and the button that sends it. */
export function FormSheet({
  open,
  onClose,
  kicker,
  title,
  children,
  error,
  submitLabel,
  busy,
  onSubmit,
  testId,
  wide,
  hideSubmit,
}: {
  open: boolean;
  onClose: () => void;
  kicker: string;
  title: string;
  children: ReactNode;
  error: string | null;
  submitLabel: string;
  busy: boolean;
  onSubmit: () => void;
  testId: string;
  /** Room for a second column (the campaign preview). */
  wide?: boolean;
  hideSubmit?: boolean;
}) {
  const copy = useManageCopy().common;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) onSubmit();
  };
  return (
    <Sheet open={open} onClose={busy ? () => {} : onClose}>
      <form className={wide ? "manage-sheet wide" : "manage-sheet"} onSubmit={submit} noValidate data-testid={testId}>
        <SheetHead kicker={kicker} title={title} />
        {children}
        {error ? (
          <div className="staff-error" role="alert" data-testid={`${testId}-error`}>
            {error}
          </div>
        ) : null}
        <div className="manage-sheet-actions">
          <Press type="button" className="ghost-button" onClick={onClose} disabled={busy} data-testid={`${testId}-cancel`}>
            {copy.cancel}
          </Press>
          {hideSubmit ? null : (
            <Press type="submit" className="ink-button" disabled={busy} data-testid={`${testId}-submit`}>
              {busy ? copy.saving : submitLabel}
            </Press>
          )}
        </div>
      </form>
    </Sheet>
  );
}

/** Asks before a change that cannot be taken back at once, or that reaches everyone. */
export function ConfirmSheet({
  open,
  onClose,
  kicker,
  title,
  body,
  confirmLabel,
  onConfirm,
  busy,
  error,
  danger,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  kicker?: string;
  title: string;
  body: string;
  confirmLabel: string;
  onConfirm: () => void;
  busy: boolean;
  error: string | null;
  danger?: boolean;
  testId: string;
}) {
  const copy = useManageCopy().common;
  return (
    <Sheet open={open} onClose={busy ? () => {} : onClose}>
      <div className="manage-sheet" data-testid={testId}>
        <SheetHead kicker={kicker} title={title} />
        <p className="manage-confirm-body">{body}</p>
        {error ? (
          <div className="staff-error" role="alert" data-testid={`${testId}-error`}>
            {error}
          </div>
        ) : null}
        <div className="manage-sheet-actions">
          <Press type="button" className="ghost-button" onClick={onClose} disabled={busy} data-testid={`${testId}-cancel`}>
            {copy.cancel}
          </Press>
          <Press
            type="button"
            className={danger ? "ink-button manage-danger" : "ink-button"}
            disabled={busy}
            onClick={() => {
              if (danger) haptics.warn();
              onConfirm();
            }}
            data-testid={`${testId}-confirm`}
          >
            {busy ? copy.busy : confirmLabel}
          </Press>
        </div>
      </div>
    </Sheet>
  );
}

/** Copies to the clipboard; false when the browser refused (no permission, not a secure page). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
