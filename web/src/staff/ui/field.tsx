import { useState, type ReactNode } from "react";

import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { useStaffCopy } from "../i18n/es";

type FieldProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Also the id of the input and its `data-testid`. */
  testId: string;
  error?: string;
  hint?: string;
  type?: "text" | "password" | "tel" | "email" | "search";
  inputMode?: "text" | "numeric" | "decimal" | "tel" | "email" | "search";
  autoComplete?: string;
  autoFocus?: boolean;
  maxLength?: number;
  placeholder?: string;
  disabled?: boolean;
  /** Something beside the field: the "show" of a password. */
  trailing?: ReactNode;
  /** Codes and usernames: no capitals, no autocorrect, no dictionary. */
  plain?: boolean;
};

/**
 * The same glass field as the member's (`ui/field.tsx`), for the staff pages. It keeps its own
 * markup on purpose: the trailing button sits beside the glass rather than inside it, the hint and
 * the error take the staff classes, and the till needs `search` and `decimal` inputs. A change to
 * the look of one is made to the other by hand.
 */
export function StaffField({
  label,
  value,
  onChange,
  testId,
  error,
  hint,
  type = "text",
  inputMode,
  autoComplete,
  autoFocus,
  maxLength,
  placeholder,
  disabled,
  trailing,
  plain,
}: FieldProps) {
  return (
    <div>
      <div className="staff-field-row">
        <Glass flat className="glass-field staff-field grow" style={{ borderRadius: 18, background: "rgba(246,241,234,0.7)", outline: error ? "1.5px solid var(--roast)" : "none" }}>
          <label htmlFor={testId}>{label}</label>
          <input
            id={testId}
            value={value}
            onChange={(event) => onChange(event.target.value)}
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
          />
        </Glass>
        {trailing}
      </div>
      {hint && !error ? <div className="staff-hint" style={{ margin: "6px 4px 0" }}>{hint}</div> : null}
      {error ? <div className="staff-error" style={{ margin: "6px 4px 0" }} data-testid={`${testId}-error`}>{error}</div> : null}
    </div>
  );
}

/** A password field with a way to look at what was typed: at the till nobody types a password twice. */
export function StaffPasswordField(props: Omit<FieldProps, "type" | "trailing" | "plain"> & { autoComplete: "current-password" | "new-password" }) {
  const copy = useStaffCopy().common;
  const [shown, setShown] = useState(false);
  return (
    <StaffField
      {...props}
      type={shown ? "text" : "password"}
      plain
      trailing={
        <Press type="button" quiet className="staff-chip" style={{ minHeight: 54 }} aria-pressed={shown} onClick={() => setShown((value) => !value)} data-testid={`${props.testId}-show`}>
          {shown ? copy.hide : copy.show}
        </Press>
      }
    />
  );
}
