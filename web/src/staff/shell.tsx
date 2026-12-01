import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { haptics } from "../core/haptics";
import { BRAND } from "../core/photos";
import { useConfig } from "../state/config";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { Sheet } from "../ui/sheet";
import { Toast } from "../ui/toast";
import { AREA_RULES, canEnter, type StaffArea } from "./core/access";
import { staffErrorText, useStaffCopy } from "./i18n/es";
import { useStaff } from "./session";
import { StaffPasswordFields, StaffStoreOptions } from "./sign-in";

/* ------------------------------------------------------------------ */
/* A note at the top, for any staff page                               */
/* ------------------------------------------------------------------ */

const NoticeContext = createContext<(text: string) => void>(() => {});

/** Holds the one note of the staff area (the same toast as the member's app). Mounted by the gate. */
export function StaffNoticeProvider({ children }: { children: ReactNode }) {
  const [note, setNote] = useState<string | null>(null);
  const dismiss = useCallback(() => setNote(null), []);
  const notify = useCallback((text: string) => setNote(text), []);
  return (
    <NoticeContext.Provider value={notify}>
      {children}
      <Toast note={note} onDismiss={dismiss} />
    </NoticeContext.Provider>
  );
}

/** `const notify = useStaffNotice(); notify(staffErrorText(result.error))`: a short note at the top that leaves by itself. */
export function useStaffNotice(): (text: string) => void {
  return useContext(NoticeContext);
}

/* ------------------------------------------------------------------ */
/* The frame                                                           */
/* ------------------------------------------------------------------ */

export type StaffNavItem = {
  /** Becomes `data-testid="staff-nav-<id>"`. */
  id: string;
  label: string;
  /** An absolute path inside the area: `/barra/hoy`, `/admin/miembros`. */
  to: string;
  /** Only the exact path counts as "here" (the first page of an area). */
  end?: boolean;
};

type ShellProps = {
  area: StaffArea;
  /** The pages of the area: a row of pills on a phone, a rail on a laptop. Leave out for a single page. */
  nav?: readonly StaffNavItem[];
  children: ReactNode;
  testId?: string;
};

function isHere(pathname: string, item: StaffNavItem): boolean {
  if (item.end) return pathname === item.to || pathname === `${item.to}/`;
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

/**
 * The frame of the counter page and of the panel: where you are, the store, who is signed in
 * and the way out. The page goes in as children and scrolls under the bar.
 */
export function StaffShell({ area, nav, children, testId }: ShellProps) {
  const copy = useStaffCopy().common;
  const { staff, store, signOut } = useStaff();
  const { maintenance } = useConfig();
  const navigate = useNavigate();
  const location = useLocation();
  const notify = useStaffNotice();
  const [sheet, setSheet] = useState<"account" | "password" | "store" | null>(null);
  const [leaving, setLeaving] = useState(false);

  const other: StaffArea = area === "barra" ? "admin" : "barra";
  const canSwitchArea = canEnter(other, staff.role);
  const canSwitchStore = staff.stores.length > 1 || (staff.stores.length === 1 && !staff.storeId);
  const showStore = AREA_RULES[area].store || staff.storeId !== null;
  const firstName = useMemo(() => staff.name.trim().split(/\s+/)[0] ?? staff.name, [staff.name]);

  const leave = async () => {
    setLeaving(true);
    const result = await signOut();
    setLeaving(false);
    if (!result.ok) {
      haptics.warn();
      notify(result.error.code === "network" || result.error.code === "timeout" ? copy.shell.signOutFailed : staffErrorText(result.error));
    }
  };

  return (
    <Screen testId={testId ?? `staff-${area}`} className="full staff-shell">
      <div className="staff-top">
        <Glass strong className="staff-bar">
          <div className="staff-bar-title">
            <img className="staff-logo" src={BRAND.wordmark} alt={copy.team} />
            <div className="serif" data-testid="staff-area">{copy.areas[area]}</div>
          </div>
          {showStore ? (
            <Press type="button" quiet className="staff-chip" disabled={!canSwitchStore} aria-label={copy.store.change} onClick={() => setSheet("store")} data-testid="staff-store">
              <span>{store?.name ?? copy.store.none}</span>
            </Press>
          ) : null}
          <Press type="button" quiet className="staff-chip" aria-label={copy.shell.account} onClick={() => setSheet("account")} data-testid="staff-account">
            <span className="staff-avatar" aria-hidden="true">{firstName.slice(0, 1).toUpperCase()}</span>
            <span>{firstName}</span>
          </Press>
        </Glass>
        {maintenance ? <div className="staff-notice" role="status" data-testid="staff-maintenance">{copy.shell.maintenance}</div> : null}
      </div>

      <div className={nav && nav.length > 0 ? "staff-body with-nav" : "staff-body"}>
        {nav && nav.length > 0 ? (
          <nav className="staff-nav" aria-label={copy.areas[area]}>
            {nav.map((item) => {
              const here = isHere(location.pathname, item);
              return (
                <Press
                  key={item.id}
                  type="button"
                  quiet
                  className="staff-nav-item"
                  aria-current={here ? "page" : undefined}
                  onClick={() => {
                    if (!here) navigate(item.to);
                  }}
                  data-testid={`staff-nav-${item.id}`}
                >
                  {item.label}
                </Press>
              );
            })}
          </nav>
        ) : null}
        <main className="scroll staff-main">{children}</main>
      </div>

      <Sheet open={sheet === "account"} onClose={() => setSheet(null)} kicker={copy.shell.account} title={staff.name}>
        <div className="staff-hint" data-testid="staff-who">
          {copy.shell.signedInAs(staff.username, copy.roles[staff.role])}
        </div>
        <div className="staff-sheet-actions">
          {canSwitchArea ? (
            <Press
              type="button"
              className="ghost-button"
              onClick={() => {
                setSheet(null);
                navigate(AREA_RULES[other].home);
              }}
              data-testid="staff-switch-area"
            >
              {other === "admin" ? copy.shell.toAdmin : copy.shell.toCounter}
            </Press>
          ) : null}
          <Press type="button" className="ghost-button" onClick={() => setSheet("password")} data-testid="staff-change-password">
            {copy.changePassword.title}
          </Press>
          <Press type="button" className="ink-button" disabled={leaving} onClick={leave} data-testid="staff-sign-out">
            {leaving ? copy.shell.signingOut : copy.shell.signOut}
          </Press>
        </div>
      </Sheet>

      <Sheet open={sheet === "password"} onClose={() => setSheet(null)} kicker={copy.shell.account} title={copy.changePassword.title}>
        <p className="staff-lead" style={{ margin: "0 0 14px" }}>{copy.changePassword.lead}</p>
        <StaffPasswordFields
          idPrefix="staff-sheet-password"
          onDone={() => {
            setSheet(null);
            notify(copy.changePassword.done);
          }}
        />
      </Sheet>

      <Sheet open={sheet === "store"} onClose={() => setSheet(null)} kicker={copy.store.label} title={copy.store.title}>
        <StaffStoreOptions
          onChosen={(name) => {
            setSheet(null);
            notify(copy.store.chosen(name));
          }}
        />
      </Sheet>
    </Screen>
  );
}
