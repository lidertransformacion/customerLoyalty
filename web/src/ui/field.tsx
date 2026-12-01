import { useState, type ReactNode } from "react";

import { Glass } from "./glass";
import { Press } from "./press";

type FieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Also the id of the input and its `data-testid`. */
  testId: string;
  hint?: string;
  error?: string;
  type?: "text" | "password" | "tel" | "email" | "date";
  inputMode?: "text" | "numeric" | "tel" | "email";
  autoComplete?: string;
  autoFocus?: boolean;
  maxLength?: number;
  placeholder?: string;
  disabled?: boolean;
  /** Codes, numbers and passwords: no capitals, no autocorrect, no dictionary. */
  plain?: boolean;
  /** Something inside the field, at its right: the "show" of a password. */
  trailing?: ReactNode;
  onEnter?: () => void;
};

/** The glass field of the forms: a small label, what was typed, and a hint or what is wrong under it. */
export function Field({ label, value, onChange, testId, hint, error, type = "text", inputMode, autoComplete, autoFocus, maxLength, placeholder, disabled, plain, trailing, onEnter }: FieldProps) {
  return (
    <div>
      <Glass flat className="glass-field" style={{ borderRadius: 18, background: "rgba(246,241,234,0.7)", outline: error ? "1.5px solid var(--roast)" : "none" }}>
        <label htmlFor={testId}>{label}</label>
        <div className="row" style={{ gap: 8 }}>
          <input
            id={testId}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") onEnter?.();
            }}
            type={type}
            inputMode={inputMode}
            autoComplete={autoComplete}
            autoFocus={autoFocus}
            maxLength={maxLength}
            placeholder={placeholder}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            {...(plain || type === "password" ? { autoCapitalize: "none", autoCorrect: "off", spellCheck: false } : {})}
            data-testid={testId}
            style={{ flex: 1, minWidth: 0 }}
          />
          {trailing}
        </div>
      </Glass>
      {hint && !error ? <div style={{ fontSize: 12, color: "var(--smoke)", margin: "6px 4px 0", lineHeight: 1.4 }}>{hint}</div> : null}
      {error ? (
        <div style={{ fontSize: 13, color: "var(--roast)", margin: "6px 4px 0", lineHeight: 1.4 }} data-testid={`${testId}-error`}>
          {error}
        </div>
      ) : null}
    </div>
  );
}

type PasswordProps = Omit<FieldProps, "type" | "trailing" | "plain" | "inputMode"> & {
  autoComplete: "current-password" | "new-password";
  /** The words of the little button, from the copy. */
  showLabel: string;
  hideLabel: string;
};

/** A password with a way to look at what was typed: on a phone nobody should have to type it twice. */
export function PasswordField({ showLabel, hideLabel, ...props }: PasswordProps) {
  const [shown, setShown] = useState(false);
  return (
    <Field
      {...props}
      type={shown ? "text" : "password"}
      plain
      trailing={
        <Press
          type="button"
          quiet
          aria-pressed={shown}
          onClick={() => setShown((value) => !value)}
          data-testid={`${props.testId}-show`}
          style={{ fontSize: 13, fontWeight: 500, color: "var(--roast)", padding: "4px 2px", flexShrink: 0 }}
        >
          {shown ? hideLabel : showLabel}
        </Press>
      }
    />
  );
}
