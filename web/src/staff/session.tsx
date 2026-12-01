import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { ROUTES, type RouteDef, type StaffSessionResponse, type StaffView, type StoreView } from "@/src/contract/api";

import type { Api, ApiResult } from "../core/api";
import { api as browserApi } from "../state/config";
import { cleanUsername, storeOf } from "./core/access";

/**
 * - `loading`: asking the server who this is.
 * - `signedOut`: nobody; the sign-in screen.
 * - `signedIn`: `staff` is set.
 * - `unreachable`: the server did not answer, so nobody knows yet. The screen offers to try again.
 */
export type StaffSessionStatus = "loading" | "signedOut" | "signedIn" | "unreachable";

type SessionResult = ApiResult<StaffSessionResponse>;

export type StaffSession = {
  status: StaffSessionStatus;
  /** Who is signed in. Null unless `status` is `signedIn`. */
  staff: StaffView | null;
  /** The store this session works at, with its name. Null until one is chosen. */
  store: StoreView | null;
  /** The session ended by itself (it expired or was closed from the panel): the sign-in screen says so once. */
  ended: boolean;
  /** The API client, for the pages inside. */
  api: Api;
  /** Asks the server again who this is. */
  refresh: () => Promise<void>;
  signIn: (input: { username: string; password: string; storeId?: string }) => Promise<SessionResult>;
  /** The first password, with the one-time code an admin handed over. Signs in. */
  setFirstPassword: (input: { username: string; setupCode: string; newPassword: string }) => Promise<SessionResult>;
  /** A new password for the person signed in (forced after a setup code, or by choice). */
  changePassword: (input: { currentPassword: string; newPassword: string }) => Promise<SessionResult>;
  chooseStore: (storeId: string) => Promise<SessionResult>;
  /** Closes the session on the server. If there is no connection it stays open, and the result says so. */
  signOut: () => Promise<ApiResult<undefined>>;
};

const StaffSessionContext = createContext<StaffSession | null>(null);

type State = { status: StaffSessionStatus; staff: StaffView | null; ended: boolean };

/**
 * The staff session: one per staff area, above the counter page and the panel.
 * Nothing is kept on the device: the session is the server's HttpOnly cookie, and the username
 * and the passwords live only in the form that is open.
 */
export function StaffSessionProvider({ children, client = browserApi }: { children: ReactNode; client?: Api }) {
  const [state, setState] = useState<State>({ status: "loading", staff: null, ended: false });
  const statusRef = useRef(state.status);
  statusRef.current = state.status;
  const started = useRef(false);

  const accept = useCallback((result: SessionResult): SessionResult => {
    if (result.ok) setState({ status: "signedIn", staff: result.data.staff, ended: false });
    return result;
  }, []);

  const refresh = useCallback(async () => {
    const result = await client.call("staff.me");
    if (result.ok) {
      setState({ status: "signedIn", staff: result.data.staff, ended: false });
      return;
    }
    if (result.error.code === "aborted") return;
    if (result.error.code === "unauthenticated") {
      setState((previous) => ({ status: "signedOut", staff: null, ended: previous.ended || previous.status === "signedIn" }));
      return;
    }
    // Someone already signed in keeps working on what the page knows; only the first question can end in "unreachable".
    setState((previous) => (previous.status === "signedIn" ? previous : { status: "unreachable", staff: null, ended: previous.ended }));
  }, [client]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void refresh();
  }, [refresh]);

  // Any staff call, from any page inside, can be the one that learns the session is over.
  useEffect(
    () =>
      client.onFailure(({ route, error }) => {
        const def: RouteDef = ROUTES[route];
        if (def.access !== "staff" || statusRef.current !== "signedIn") return;
        if (error.code === "unauthenticated") setState({ status: "signedOut", staff: null, ended: true });
        else if (error.code === "password_change_required" || error.code === "store_required") void refresh();
      }),
    [client, refresh],
  );

  // A till left open overnight: when the page comes back to the front, check the session is still there.
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible" && statusRef.current === "signedIn") void refresh();
    };
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, [refresh]);

  const signIn = useCallback<StaffSession["signIn"]>(
    async ({ username, password, storeId }) =>
      accept(await client.call("staff.login", { body: { username: cleanUsername(username), password, ...(storeId ? { storeId } : {}) } })),
    [client, accept],
  );

  const setFirstPassword = useCallback<StaffSession["setFirstPassword"]>(
    async ({ username, setupCode, newPassword }) =>
      accept(await client.call("staff.password", { body: { username: cleanUsername(username), setupCode: setupCode.trim(), newPassword } })),
    [client, accept],
  );

  const changePassword = useCallback<StaffSession["changePassword"]>(
    async ({ currentPassword, newPassword }) => accept(await client.call("staff.password", { body: { currentPassword, newPassword } })),
    [client, accept],
  );

  const chooseStore = useCallback<StaffSession["chooseStore"]>(
    async (storeId) => accept(await client.call("staff.setStore", { body: { storeId } })),
    [client, accept],
  );

  const signOut = useCallback<StaffSession["signOut"]>(async () => {
    const result = await client.call("staff.logout");
    if (result.ok) setState({ status: "signedOut", staff: null, ended: false });
    return result;
  }, [client]);

  const value = useMemo<StaffSession>(
    () => ({
      status: state.status,
      staff: state.staff,
      store: state.staff ? storeOf(state.staff) : null,
      ended: state.ended,
      api: client,
      refresh,
      signIn,
      setFirstPassword,
      changePassword,
      chooseStore,
      signOut,
    }),
    [state, client, refresh, signIn, setFirstPassword, changePassword, chooseStore, signOut],
  );

  return <StaffSessionContext.Provider value={value}>{children}</StaffSessionContext.Provider>;
}

/** The session, signed in or not. For the sign-in screens and the gate. */
export function useStaffSession(): StaffSession {
  const value = useContext(StaffSessionContext);
  if (!value) throw new Error("Staff session provider is missing.");
  return value;
}

export type SignedInStaff = Omit<StaffSession, "staff" | "status" | "ended"> & { staff: StaffView };

/**
 * The person signed in, for the pages behind the gate (`/barra`, `/admin`): `staff` is never null there.
 * On `/barra` the gate also guarantees a store, so `store` is set.
 */
export function useStaff(): SignedInStaff {
  const session = useStaffSession();
  const staff = session.staff;
  if (!staff) throw new Error("No staff member is signed in: this page must be rendered behind the staff gate.");
  return useMemo(() => ({ ...session, staff }), [session, staff]);
}
