import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { barra } from "../i18n/barra";
import { useStaff } from "../session";
import { isStaffCedulaMissing } from "./core/refusal";

/**
 * A cashier or a lead without their own cedula on file cannot work at the counter: the server
 * refuses every counter route (`403 forbidden`, `details.reason: "staff_cedula_required"`) so the
 * own-account blocks can work. Instead of failing at each step, the page says it once, up front.
 *
 * The page finds out with one read (`counter.today`) when it opens, and again whenever any
 * counter call comes back with that refusal (`useStaffCedulaMissing()`). An admin does not need
 * one at the counter, and is never asked.
 */
const MissingContext = createContext<() => void>(() => {});

/** Call it when a counter call says the staff member has no cedula on file: the page shows the notice. */
export function useStaffCedulaMissing(): () => void {
  return useContext(MissingContext);
}

/** Whether the role works the counter under the cedula rule (the server's, for cashier and lead). */
function needsCedula(role: string): boolean {
  return role === "cashier" || role === "store_lead";
}

export function StaffCedulaGate({ children }: { children: ReactNode }) {
  const { api, staff } = useStaff();
  // A server that already says it on the session (an additive `hasCedula`) saves the read.
  const known = (staff as { hasCedula?: boolean }).hasCedula;
  const [missing, setMissing] = useState(needsCedula(staff.role) && known === false);
  const flag = useCallback(() => setMissing(true), []);

  useEffect(() => {
    if (!needsCedula(staff.role) || known !== undefined) return;
    let alive = true;
    void api.call("counter.today", { query: {} }).then((result) => {
      if (alive && !result.ok && isStaffCedulaMissing(result.error)) setMissing(true);
    });
    return () => {
      alive = false;
    };
  }, [api, known, staff.role, staff.id]);

  if (missing) return <StaffCedulaMissing />;
  return <MissingContext.Provider value={flag}>{children}</MissingContext.Provider>;
}

function StaffCedulaMissing() {
  const copy = barra.noCedula;
  return (
    <div className="barra-page" data-testid="barra-no-cedula">
      <Glass strong className="barra-member-card">
        <div className="kicker">{copy.kicker}</div>
        <h1 className="serif barra-member-name">{copy.title}</h1>
        <p className="staff-lead" data-testid="barra-no-cedula-line" style={{ margin: "8px 0 0" }}>
          {copy.line}
        </p>
        <p className="staff-hint" style={{ margin: "10px 0 0" }}>{copy.why}</p>
      </Glass>
      <div className="barra-actions">
        <Press type="button" className="ghost-button" onClick={() => window.location.reload()} data-testid="barra-no-cedula-reload">
          {copy.reload}
        </Press>
      </div>
    </div>
  );
}
