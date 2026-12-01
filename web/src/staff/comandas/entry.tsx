import "../staff.css";

import { Fragment, Suspense, useEffect, type ReactNode } from "react";

import { COMANDAS_RULE, gateOf } from "../core/access";
import { StaffSessionProvider, useStaffSession } from "../session";
import { StaffNoticeProvider } from "../shell";
import { StaffLoading, StaffNoAccess, StaffPasswordChange, StaffSignIn, StaffStorePicker, StaffUnreachable } from "../sign-in";
import { ComandasBoard } from "./board";

/**
 * `/comandas`: what `app.tsx` loads as its own chunk. The board has its own full-screen frame (as the
 * Sura board did) instead of the staff shell, and its own door, in the order the server asks:
 * sign in (or the first password), the password change the server demands, a role the contract lets
 * into `orders.board` (cashier, lead, admin), and a store chosen for the session. The server checks
 * all of it again on every call.
 */
export default function ComandasEntry() {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("staff-surface");
    return () => root.classList.remove("staff-surface");
  }, []);

  return (
    <StaffSessionProvider>
      <StaffNoticeProvider>
        <Door>
          <ComandasBoard />
        </Door>
      </StaffNoticeProvider>
    </StaffSessionProvider>
  );
}

function Door({ children }: { children: ReactNode }) {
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
    const gate = gateOf(COMANDAS_RULE, staff);
    key = `${gate}:${staff.storeId ?? ""}`;
    if (gate === "password") screen = <StaffPasswordChange />;
    else if (gate === "forbidden") screen = <StaffNoAccess area="barra" />;
    else if (gate === "store") screen = <StaffStorePicker />;
    else screen = <Suspense fallback={<StaffLoading />}>{children}</Suspense>;
  }
  return <Fragment key={key}>{screen}</Fragment>;
}
