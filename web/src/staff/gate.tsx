import "./staff.css";

import { Fragment, Suspense, useEffect, type ReactNode } from "react";

import { gateFor, type StaffArea } from "./core/access";
import { StaffSessionProvider, useStaffSession } from "./session";
import { StaffNoticeProvider } from "./shell";
import { StaffLoading, StaffNoAccess, StaffPasswordChange, StaffSignIn, StaffStorePicker, StaffUnreachable } from "./sign-in";

/**
 * The door of a staff area. `app.tsx` loads this file as its own chunk and puts the area's page
 * inside it; the page renders only for someone who is signed in, has set their own password,
 * holds a role the contract lets into the area and, at the counter, has chosen a store.
 *
 * It mounts none of the member's providers: no account, no catalog, no presence, no tab bar.
 */
export default function StaffGate({ area, children }: { area: StaffArea; children: ReactNode }) {
  // The staff surface uses the whole screen of a till tablet and a wider canvas on a laptop (staff.css).
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("staff-surface");
    return () => root.classList.remove("staff-surface");
  }, []);

  return (
    <StaffSessionProvider>
      <StaffNoticeProvider>
        <Door area={area}>{children}</Door>
      </StaffNoticeProvider>
    </StaffSessionProvider>
  );
}

function Door({ area, children }: { area: StaffArea; children: ReactNode }) {
  const { status, staff } = useStaffSession();

  let key: string;
  let screen: ReactNode;
  if (status === "loading") {
    key = "loading";
    screen = <StaffLoading />;
  } else if (status === "unreachable") {
    key = "unreachable";
    screen = <StaffUnreachable />;
  } else if (!staff) {
    key = "sign-in";
    screen = <StaffSignIn />;
  } else {
    const gate = gateFor(area, staff);
    key = gate;
    if (gate === "password") screen = <StaffPasswordChange />;
    else if (gate === "forbidden") screen = <StaffNoAccess area={area} />;
    else if (gate === "store") screen = <StaffStorePicker />;
    else screen = <Suspense fallback={<StaffLoading />}>{children}</Suspense>;
  }

  // Keyed, so each screen arrives fresh. No exit animation on purpose: a sheet left open when the
  // session ends must never hold the sign-in screen back.
  return <Fragment key={key}>{screen}</Fragment>;
}
