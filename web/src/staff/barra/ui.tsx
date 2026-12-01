import { forwardRef, useEffect, useState, type KeyboardEvent, type ReactNode } from "react";

import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { barra } from "../i18n/barra";

type FieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Also the id of the input and its `data-testid`. */
  testId: string;
  inputMode?: "text" | "numeric" | "email" | "search";
  enterKeyHint?: "search" | "go" | "next" | "done";
  autoFocus?: boolean;
  error?: string | null;
  hint?: string;
  disabled?: boolean;
  maxLength?: number;
  trailing?: ReactNode;
  /** The shape expected, shown while the field is empty (`00367-033-0118`). */
  placeholder?: string;
  /** Every key, before it changes the value: the counter times them to tell a USB scanner from a person. */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
};

/**
 * The glass field of the counter. Never remembered by the browser: what is typed here (a
 * cedula, an email, a name, a code) must not end in the autofill history of a shared till.
 */
export const BarraField = forwardRef<HTMLInputElement, FieldProps>(function BarraField(
  { label, value, onChange, testId, inputMode = "text", enterKeyHint, autoFocus, error, hint, disabled, maxLength, trailing, placeholder, onKeyDown },
  ref,
) {
  return (
    <div>
      <div className="staff-field-row">
        <Glass
          flat
          className="glass-field staff-field grow"
          style={{ borderRadius: 18, background: "rgba(246,241,234,0.7)", outline: error ? "1.5px solid var(--roast)" : "none" }}
        >
          <label htmlFor={testId}>{label}</label>
          <input
            ref={ref}
            id={testId}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            type="text"
            inputMode={inputMode}
            enterKeyHint={enterKeyHint}
            autoComplete="off"
            autoCapitalize={inputMode === "email" ? "none" : "words"}
            autoCorrect="off"
            spellCheck={false}
            autoFocus={autoFocus}
            disabled={disabled}
            maxLength={maxLength}
            placeholder={placeholder}
            onKeyDown={onKeyDown}
            aria-invalid={error ? true : undefined}
            data-testid={testId}
          />
        </Glass>
        {trailing}
      </div>
      {hint && !error ? <div className="staff-hint" style={{ margin: "6px 4px 0" }}>{hint}</div> : null}
      {error ? (
        <div className="staff-error" style={{ margin: "6px 4px 0" }} role="alert" data-testid={`${testId}-error`}>
          {error}
        </div>
      ) : null}
    </div>
  );
});

/** A sentence for the person at the till: a refusal, or what to do next. */
export function Note({ text, tone = "warn", testId }: { text: string | null; tone?: "warn" | "info" | "ok"; testId: string }) {
  if (!text) return null;
  return (
    <div className={`barra-note ${tone}`} role={tone === "warn" ? "alert" : "status"} data-testid={testId}>
      {text}
    </div>
  );
}

/** "Sin conexión", while the device says it is offline. Nothing is queued meanwhile. */
export function OfflineBanner() {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  if (online) return null;
  return (
    <div className="staff-notice barra-offline" role="status" data-testid="barra-offline">
      {barra.offline}
    </div>
  );
}

/** A choice among a few (a reason, a scope): a row of pressable pills. */
export function Choices<T extends string>({
  options,
  value,
  onChange,
  testId,
}: {
  options: readonly { id: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
  testId: string;
}) {
  return (
    <div className="barra-choices" role="radiogroup" data-testid={testId}>
      {options.map((option) => (
        <Press
          key={option.id}
          type="button"
          quiet
          role="radio"
          aria-checked={value === option.id}
          className="barra-choice"
          onClick={() => onChange(option.id)}
          data-testid={`${testId}-${option.id}`}
        >
          {option.label}
        </Press>
      ))}
    </div>
  );
}
