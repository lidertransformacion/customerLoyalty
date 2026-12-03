import type { ReactNode } from "react";

import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";

/* ---------- line icons: 24-unit grid, 1.6 stroke, like the tab bar ---------- */

export type IconName =
  | "phone"
  | "mail"
  | "lock"
  | "person"
  | "sparkle"
  | "whatsapp"
  | "sms"
  | "globe"
  | "pin"
  | "book"
  | "download"
  | "doc"
  | "exit"
  | "shield"
  | "info"
  | "leaf"
  | "trash"
  | "card"
  | "cup";

const PATHS: Record<IconName, ReactNode> = {
  phone: (
    <>
      <rect x="7" y="3" width="10" height="18" rx="2.5" />
      <path d="M11 17.5h2" />
    </>
  ),
  mail: (
    <>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
      <path d="m4.5 7.5 7.5 5.5 7.5-5.5" />
    </>
  ),
  lock: (
    <>
      <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
      <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
    </>
  ),
  person: (
    <>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20c.9-3.5 3.6-5.5 7-5.5s6.1 2 7 5.5" />
    </>
  ),
  /** A to-go cup with its lid: «Pide y recoge». */
  cup: (
    <>
      <path d="M6.5 8.5h11l-1.3 11.1a1.2 1.2 0 0 1-1.2 1H9a1.2 1.2 0 0 1-1.2-1z" />
      <path d="M5.5 8.5h13M8 8.5l.6-3h6.8l.6 3M8.2 13h7.6" />
    </>
  ),
  sparkle: (
    <>
      <path d="M11 4.5 12.6 9l4.4 1.6-4.4 1.6L11 16.7l-1.6-4.5L5 10.6 9.4 9z" />
      <path d="M17.5 15.5v4M15.5 17.5h4" />
    </>
  ),
  whatsapp: (
    <>
      <path d="M4.5 19.5 5.6 16A7.8 7.8 0 1 1 8.2 18.5z" />
      <path d="M9.3 9.2c.3 2.3 2.2 4.4 4.6 5 .5.1 1.4-.5 1.3-1l-1.3-.7-.8.7c-1-.4-1.9-1.3-2.3-2.3l.7-.8-.6-1.3c-.6-.1-1.6.5-1.6.9z" />
    </>
  ),
  sms: (
    <>
      <path d="M5 5.5h14A1.5 1.5 0 0 1 20.5 7v8a1.5 1.5 0 0 1-1.5 1.5h-9l-4 3v-3H5A1.5 1.5 0 0 1 3.5 15V7A1.5 1.5 0 0 1 5 5.5z" />
      <path d="M8.5 11h.01M12 11h.01M15.5 11h.01" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.2 2.4 3.3 5.2 3.3 8.5s-1.1 6.1-3.3 8.5c-2.2-2.4-3.3-5.2-3.3-8.5S9.8 5.9 12 3.5z" />
    </>
  ),
  pin: (
    <>
      <path d="M12 20.5s-6.5-5.5-6.5-10.8a6.5 6.5 0 0 1 13 0c0 5.3-6.5 10.8-6.5 10.8z" />
      <circle cx="12" cy="9.8" r="2.3" />
    </>
  ),
  book: (
    <>
      <path d="M12 6.5c-1.6-1.4-3.8-1.8-7-1.5v13c3.2-.3 5.4.1 7 1.5 1.6-1.4 3.8-1.8 7-1.5V5c-3.2-.3-5.4.1-7 1.5Z" />
      <path d="M12 6.5v13" />
    </>
  ),
  download: <path d="M12 4v10.5M7.5 10 12 14.5 16.5 10M5 19.5h14" />,
  doc: (
    <>
      <path d="M7 3.5h7l4 4v13H7z" />
      <path d="M14 3.5v4h4M9.5 12.5h6M9.5 16h6" />
    </>
  ),
  exit: (
    <>
      <path d="M13.5 4.5H7A1.5 1.5 0 0 0 5.5 6v12A1.5 1.5 0 0 0 7 19.5h6.5" />
      <path d="M10.5 12h9M16.5 8.5 20 12l-3.5 3.5" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3.5 5 6v5.5c0 4.3 3 7.6 7 9 4-1.4 7-4.7 7-9V6z" />
      <path d="m9 12 2 2 4-4" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  leaf: (
    <>
      <path d="M5 19c0-8 5-13 14-14-1 9-6 14-14 14z" />
      <path d="M5 19c3-3 6-6 9.5-8.5" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16M9 7V4.5h6V7" />
      <path d="M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5" />
    </>
  ),
  card: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="2.6" />
      <path d="M6.5 14.5h2.5M11 14.5h2" />
      <circle cx="17" cy="10" r="1.6" />
    </>
  ),
};

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}

export function IconTile({ name, roast }: { name: IconName; roast?: boolean }) {
  return (
    <span className={roast ? "settings-icon roast" : "settings-icon"} aria-hidden="true">
      <Icon name={name} />
    </span>
  );
}

function Chevron() {
  return (
    <svg className="settings-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 5.5 6.5 6.5L9 18.5" />
    </svg>
  );
}

function OutArrow() {
  return (
    <svg className="settings-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7.5 16.5 16.5 7.5M9 7.5h7.5V15" />
    </svg>
  );
}

export function Tick() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--roast)" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5.5 12.5 4 4 9-9" />
    </svg>
  );
}

/* ---------- groups and rows ---------- */

/** A titled inset glass card of rows, with an optional quiet line under it. */
export function Group({ title, foot, children, testId }: { title?: string; foot?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section style={{ marginTop: 26 }} data-testid={testId}>
      {title ? <h2 className="kicker settings-section-title">{title}</h2> : null}
      <Glass flat className="settings-group">
        {children}
      </Glass>
      {foot ? <div className="settings-foot">{foot}</div> : null}
    </section>
  );
}

type RowProps = {
  icon: IconName;
  title: string;
  /** One short line under the title. */
  detail?: string | undefined;
  /** The current value, on the right. */
  value?: string | undefined;
  /** The value is "nothing yet": a lighter grey. */
  valueMuted?: boolean;
  testId: string;
  valueTestId?: string;
  roast?: boolean;
  disabled?: boolean;
  /** Opens a sheet: a chevron. */
  onClick?: () => void;
  /** Leaves the app: an outward arrow. */
  href?: string;
  /** Opens a sheet (chevron) or acts in place (no chevron). */
  opens?: boolean;
};

/** One line of Settings: icon, title, at most one short line, the value on the right, a chevron if it opens something. */
export function Row({ icon, title, detail, value, valueMuted, testId, valueTestId, roast, disabled, onClick, href, opens = true }: RowProps) {
  const body = (
    <>
      <IconTile name={icon} {...(roast ? { roast } : {})} />
      <span className="grow">
        <span className="settings-title" style={{ display: "block", color: roast ? "var(--roast)" : undefined }}>
          {title}
        </span>
        {detail ? <span className="settings-detail" style={{ display: "block" }}>{detail}</span> : null}
      </span>
      {value ? (
        <span className={valueMuted ? "settings-value muted" : "settings-value"} data-testid={valueTestId}>
          {value}
        </span>
      ) : null}
      {href ? <OutArrow /> : onClick && opens ? <Chevron /> : null}
    </>
  );

  if (href) {
    return (
      <a className="settings-row" href={href} target="_blank" rel="noreferrer" data-testid={testId}>
        {body}
      </a>
    );
  }
  if (onClick) {
    return (
      <Press quiet type="button" className="settings-row" onClick={onClick} disabled={disabled} data-testid={testId} style={{ opacity: disabled ? 0.6 : 1 }}>
        {body}
      </Press>
    );
  }
  return (
    <div className="settings-row" data-testid={testId}>
      {body}
    </div>
  );
}

/* ---------- a small sheet to pick one ---------- */

type ChoiceProps = {
  open: boolean;
  onClose: () => void;
  kicker: string;
  title: string;
  options: { id: string; label: string }[];
  value: string;
  onChange: (value: string) => void;
  /** Each option is `${testId}-${id}`; the sheet is `${testId}-sheet`. */
  testId: string;
  note?: ReactNode;
};

/** A short list with a tick on the current one. Choosing closes it. */
export function ChoiceSheet({ open, onClose, kicker, title, options, value, onChange, testId, note }: ChoiceProps) {
  return (
    <Sheet open={open} onClose={onClose} kicker={kicker} title={title}>
      <div data-testid={`${testId}-sheet`}>
        <Glass flat className="settings-group" role="radiogroup" aria-label={title} style={{ marginTop: 4 }}>
          {options.map((option) => {
            const chosen = option.id === value;
            return (
              <Press
                key={option.id}
                quiet
                type="button"
                role="radio"
                aria-checked={chosen}
                className="settings-row plain"
                style={{ paddingLeft: 18 }}
                onClick={() => {
                  if (!chosen) onChange(option.id);
                  onClose();
                }}
                data-testid={`${testId}-${option.id}`}
              >
                <span className="grow settings-title" style={{ fontWeight: chosen ? 600 : 500 }}>
                  {option.label}
                </span>
                {chosen ? <Tick /> : null}
              </Press>
            );
          })}
        </Glass>
        {note ? <div className="settings-foot">{note}</div> : null}
      </div>
    </Sheet>
  );
}
