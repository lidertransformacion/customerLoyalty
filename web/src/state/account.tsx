import type { ReactNode } from "react";

import { AccountContext, NO_ACCOUNT } from "./account-context";
import { ServerAccountProvider } from "./account-server";

export { useAccount, type AccountApi, type AccountStatus, type Flash, type Outcome } from "./account-context";

/**
 * The house account.
 *
 * In the `full` build it is a view of the server (`account-server.tsx`): the session, what Home
 * draws, rewards, consents, the news of a purchase registered at the counter.
 *
 * In the menu-only build there is no account and no server. `__APP_FULL__` is a build-time
 * `false` there, so the bundler drops the server-backed provider and everything it imports: the
 * menu carries no API client and can make no `/api/v1` call. The menu screens still read
 * `useAccount()` and find nobody signed in.
 */
export function AccountProvider({ children }: { children: ReactNode }) {
  if (__APP_FULL__) return <ServerAccountProvider>{children}</ServerAccountProvider>;
  return <AccountContext.Provider value={NO_ACCOUNT}>{children}</AccountContext.Provider>;
}
