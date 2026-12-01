import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";

import { haptics } from "../../core/haptics";
import { BRAND } from "../../core/photos";
import { useConfig } from "../../state/config";
import { Press } from "../../ui/press";
import { Screen } from "../../ui/screen";
import { Sheet } from "../../ui/sheet";
import { AREA_RULES, canEnter } from "../../staff/core/access";
import { staffErrorText, useStaffCopy } from "../../staff/i18n/es";
import { useStaff } from "../../staff/session";
import { useStaffNotice, type StaffNavItem } from "../../staff/shell";
import { StaffPasswordFields } from "../../staff/sign-in";
import { NavIcon, type NavIconName } from "./icons";

/** Where the open-or-rail choice of the side panel is kept, per device. */
const SIDEBAR_KEY = "libertario-admin-sidebar-v1";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_KEY) === "rail";
  } catch {
    return false;
  }
}

function writeCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_KEY, collapsed ? "rail" : "open");
  } catch {
    /* private window or blocked storage: the choice lasts this visit only */
  }
}

function isHere(pathname: string, item: StaffNavItem): boolean {
  if (item.end) return pathname === item.to || pathname === `${item.to}/`;
  return pathname === item.to || pathname.startsWith(`${item.to}/`);
}

export type AdminNavItem = StaffNavItem & { icon: NavIconName; /** A count to look at (open feedback alerts), shown beside the label. */ badge?: number };

/**
 * The frame of the panel, in the manner of a chat app: a full-height side panel with the sections,
 * the person signed in and the way out; the chosen section fills the rest of the window.
 * On a computer (1024 px and up) the panel can shrink to a rail of icons (remembered per device);
 * on a phone or a tablet it is a drawer opened from the menu button, which closes after a choice.
 * The counter (`/barra`) keeps the staff frame of `../../staff/shell`.
 */
export function AdminShell({ nav, children }: { nav: readonly AdminNavItem[]; children: ReactNode }) {
  const copy = useStaffCopy();
  const common = copy.common;
  const side = copy.admin.sidebar;
  const { staff, signOut } = useStaff();
  const { maintenance } = useConfig();
  const navigate = useNavigate();
  const location = useLocation();
  const notify = useStaffNotice();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [drawer, setDrawer] = useState(false);
  const [sheet, setSheet] = useState<"account" | "password" | null>(null);
  const [leaving, setLeaving] = useState(false);

  const canSwitchArea = canEnter("barra", staff.role);
  const firstName = useMemo(() => staff.name.trim().split(/\s+/)[0] ?? staff.name, [staff.name]);
  const current = nav.find((item) => isHere(location.pathname, item)) ?? null;

  // the panel uses the whole window (the staff frame caps the counter at 1440 px)
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("admin-surface");
    return () => root.classList.remove("admin-surface");
  }, []);

  // Esc closes the drawer of a phone
  useEffect(() => {
    if (!drawer) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawer(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawer]);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((value) => {
      writeCollapsed(!value);
      return !value;
    });
  }, []);

  const leave = async () => {
    setLeaving(true);
    const result = await signOut();
    setLeaving(false);
    if (!result.ok) {
      haptics.warn();
      notify(result.error.code === "network" || result.error.code === "timeout" ? common.shell.signOutFailed : staffErrorText(result.error));
    }
  };

  return (
    <Screen testId="admin" className="full adm-shell">
      <div className="adm-app" data-collapsed={collapsed ? "true" : undefined} data-drawer={drawer ? "open" : undefined}>
        <button type="button" className="adm-scrim" aria-label={side.close} tabIndex={drawer ? 0 : -1} onClick={() => setDrawer(false)} data-testid="admin-drawer-scrim" />

        <aside className="adm-side" aria-label={side.label} data-testid="admin-sidebar">
          <div className="adm-side-top">
            <img className="adm-side-logo" src={BRAND.wordmark} alt={common.team} />
            <Press
              type="button"
              quiet
              className="adm-icon-button adm-side-collapse"
              aria-label={collapsed ? side.expand : side.collapse}
              aria-expanded={!collapsed}
              title={collapsed ? side.expand : side.collapse}
              onClick={toggleCollapsed}
              data-testid="admin-sidebar-toggle"
            >
              <NavIcon name="panel" />
            </Press>
            <Press type="button" quiet className="adm-icon-button adm-side-close" aria-label={side.close} onClick={() => setDrawer(false)} data-testid="admin-drawer-close">
              <NavIcon name="close" />
            </Press>
          </div>

          <div className="adm-side-area serif">{copy.admin.title}</div>

          <nav className="adm-side-nav" aria-label={common.areas.admin}>
            {nav.map((item) => {
              const here = isHere(location.pathname, item);
              return (
                <Press
                  key={item.id}
                  type="button"
                  quiet
                  className="adm-side-item"
                  aria-current={here ? "page" : undefined}
                  aria-label={collapsed ? item.label : undefined}
                  title={collapsed ? item.label : undefined}
                  onClick={() => {
                    setDrawer(false);
                    if (!here || location.pathname !== item.to) navigate(item.to);
                  }}
                  data-testid={`staff-nav-${item.id}`}
                >
                  <NavIcon name={item.icon} />
                  <span className="adm-side-label">{item.label}</span>
                  {item.badge ? (
                    <span className="adm-side-badge" aria-label={String(item.badge)} data-testid={`staff-nav-${item.id}-badge`}>
                      {item.badge > 99 ? "99+" : item.badge}
                    </span>
                  ) : null}
                </Press>
              );
            })}
          </nav>

          <div className="adm-side-foot">
            <Press
              type="button"
              quiet
              className="adm-side-person"
              aria-label={common.shell.account}
              title={collapsed ? staff.name : undefined}
              onClick={() => setSheet("account")}
              data-testid="staff-account"
            >
              <span className="staff-avatar" aria-hidden="true">{firstName.slice(0, 1).toUpperCase()}</span>
              <span className="adm-side-label adm-side-who">
                <span className="adm-side-name">{staff.name}</span>
                <span className="adm-side-role">{common.roles[staff.role]}</span>
              </span>
            </Press>
            <Press
              type="button"
              quiet
              className="adm-icon-button adm-side-out"
              aria-label={common.shell.signOut}
              title={common.shell.signOut}
              disabled={leaving}
              onClick={() => void leave()}
              data-testid="admin-sign-out"
            >
              <NavIcon name="out" />
            </Press>
          </div>
        </aside>

        <div className="adm-content">
          <header className="adm-topbar">
            <Press type="button" quiet className="adm-icon-button" aria-label={side.open} aria-expanded={drawer} onClick={() => setDrawer(true)} data-testid="admin-drawer-open">
              <NavIcon name="menu" />
            </Press>
            <div className="adm-topbar-title">
              <img className="adm-topbar-logo" src={BRAND.wordmark} alt={common.team} />
              <span className="serif" data-testid="staff-area">{current?.label ?? copy.admin.title}</span>
            </div>
          </header>
          {maintenance ? (
            <div className="staff-notice adm-maintenance" role="status" data-testid="staff-maintenance">
              {common.shell.maintenance}
            </div>
          ) : null}
          <main className="scroll adm-main">{children}</main>
        </div>
      </div>

      <Sheet open={sheet === "account"} onClose={() => setSheet(null)} kicker={common.shell.account} title={staff.name}>
        <div className="staff-hint" data-testid="staff-who">
          {common.shell.signedInAs(staff.username, common.roles[staff.role])}
        </div>
        <div className="staff-sheet-actions">
          {canSwitchArea ? (
            <Press
              type="button"
              className="ghost-button"
              onClick={() => {
                setSheet(null);
                navigate(AREA_RULES.barra.home);
              }}
              data-testid="staff-switch-area"
            >
              {common.shell.toCounter}
            </Press>
          ) : null}
          <Press type="button" className="ghost-button" onClick={() => setSheet("password")} data-testid="staff-change-password">
            {common.changePassword.title}
          </Press>
          <Press type="button" className="ink-button" disabled={leaving} onClick={() => void leave()} data-testid="staff-sign-out">
            {leaving ? common.shell.signingOut : common.shell.signOut}
          </Press>
        </div>
      </Sheet>

      <Sheet open={sheet === "password"} onClose={() => setSheet(null)} kicker={common.shell.account} title={common.changePassword.title}>
        <p className="staff-lead" style={{ margin: "0 0 14px" }}>{common.changePassword.lead}</p>
        <StaffPasswordFields
          idPrefix="admin-sheet-password"
          onDone={() => {
            setSheet(null);
            notify(common.changePassword.done);
          }}
        />
      </Sheet>
    </Screen>
  );
}
