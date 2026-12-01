import { describe, expect, it } from "vitest";

import { DRAFT_KEY, LEGACY_ACCOUNT_KEY } from "./account";
import { acknowledgeRetirement, retireDemo, RETIRED_NOTICE_KEY, type SyncStore } from "./legacy";

function memoryStore(initial: Record<string, string> = {}): SyncStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

/** What the trial version left on a tester's phone: everything about them, in the clear. */
const TRIAL_ACCOUNT = JSON.stringify({
  version: 1,
  name: "Ana María",
  phone: "3001234567",
  email: "ana@example.com",
  idNumber: "1032456789",
  birthday: "1990-05-20",
  code: "LBT-4567-ABC",
  points: 4820,
  balance: 150000,
  movements: [],
});

describe("the account of the trial version leaves the phone", () => {
  it("is removed on the first run, with the courtesies it had seen", () => {
    const store = memoryStore({ [LEGACY_ACCOUNT_KEY]: TRIAL_ACCOUNT, "libertario-courtesy-v1": "{\"current\":null,\"seen\":[\"second\"]}" });
    expect(retireDemo(store)).toBe(true);
    expect(store.getItem(LEGACY_ACCOUNT_KEY)).toBeNull();
    expect(store.getItem("libertario-courtesy-v1")).toBeNull();
  });

  it("leaves nothing of the person behind: no name, phone, email, cedula or balance in any key", () => {
    const store = memoryStore({ [LEGACY_ACCOUNT_KEY]: TRIAL_ACCOUNT });
    retireDemo(store);
    const everything = [...store.data.entries()].flat().join(" ");
    for (const trace of ["Ana", "3001234567", "ana@example.com", "1032456789", "1990-05-20", "4820", "150000", "LBT-4567"]) expect(everything).not.toContain(trace);
  });

  it("keeps what is not the account: the language, the country, the city, the location permission, the order", () => {
    const kept = {
      "libertario-lang-v1": "en",
      "libertario-market-v1": "CO",
      "libertario-city-v1": "bogota",
      "libertario-presence-v1": "{\"permission\":\"granted\"}",
      [DRAFT_KEY]: "{\"version\":1,\"table\":\"\",\"order\":[]}",
    };
    const store = memoryStore({ ...kept, [LEGACY_ACCOUNT_KEY]: TRIAL_ACCOUNT });
    retireDemo(store);
    for (const [key, value] of Object.entries(kept)) expect(store.getItem(key)).toBe(value);
  });

  it("owes the goodbye until it is read, however many times the app opens", () => {
    const store = memoryStore({ [LEGACY_ACCOUNT_KEY]: TRIAL_ACCOUNT });
    expect(retireDemo(store)).toBe(true);
    // the page was closed before the notice was read: it is still owed the next time
    expect(retireDemo(store)).toBe(true);
    expect(store.getItem(RETIRED_NOTICE_KEY)).not.toBeNull();
    acknowledgeRetirement(store);
    expect(retireDemo(store)).toBe(false);
    expect(store.getItem(RETIRED_NOTICE_KEY)).toBeNull();
  });

  it("says nothing to a phone that never had the trial version", () => {
    const store = memoryStore({ "libertario-lang-v1": "es" });
    expect(retireDemo(store)).toBe(false);
    expect(store.data.size).toBe(1);
  });

  it("a phone whose storage cannot be read is left alone", () => {
    const broken: SyncStore = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(retireDemo(broken)).toBe(false);
    expect(() => acknowledgeRetirement(broken)).not.toThrow();
  });
});
