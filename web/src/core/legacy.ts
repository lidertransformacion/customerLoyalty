import { LEGACY_ACCOUNT_KEY } from "./account";

/**
 * The trial version kept the whole account in the browser: name, phone, email, cedula, birthday,
 * a balance anybody could edit. This version keeps the account on the server, so on its first run
 * the old copy is removed from the phone and the person is told once, kindly, that the account
 * now lives in the house and they need to create it. Nothing of the old copy is read, kept or
 * sent: no client value is ever imported.
 *
 * Pure: the storage is handed in (`localStorage` in the app, a plain object in the tests).
 */

/** What the trial version left behind. The language, the country, the city and the location permission stay. */
export const LEGACY_KEYS: readonly string[] = [LEGACY_ACCOUNT_KEY, "libertario-courtesy-v1"];

/** Set while the goodbye has not been read; removed when it has. */
export const RETIRED_NOTICE_KEY = "libertario-demo-retired";

export type SyncStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

/**
 * Removes the trial account if there is one. Returns whether the goodbye is still owed.
 * Safe to call any number of times: the second call finds nothing to remove and answers the same
 * until `acknowledgeRetirement` is called.
 */
export function retireDemo(store: SyncStore): boolean {
  try {
    if (store.getItem(LEGACY_ACCOUNT_KEY) !== null) {
      // the notice is owed before anything is removed, so a page closed halfway still says goodbye
      store.setItem(RETIRED_NOTICE_KEY, "1");
      for (const key of LEGACY_KEYS) store.removeItem(key);
    }
    return store.getItem(RETIRED_NOTICE_KEY) !== null;
  } catch {
    // storage that cannot be read holds nothing to retire
    return false;
  }
}

/** The person read the goodbye (or went on to create the account): it is not shown again. */
export function acknowledgeRetirement(store: SyncStore): void {
  try {
    store.removeItem(RETIRED_NOTICE_KEY);
  } catch {
    /* nothing to do */
  }
}
