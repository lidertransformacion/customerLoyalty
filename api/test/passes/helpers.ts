import path from "node:path";

import type { ApnsResult, ApnsSender } from "../../src/passes/apns";
import type { GooglePatchResult, GoogleWalletClient } from "../../src/passes/google";
import { createTestApp, type TestApp, type TestAppOptions } from "../helpers/app";
import { API_ROOT } from "../helpers/env";
import { makePilotStore, setFlag } from "../helpers/factories";
import { makeAppleCerts, makeGoogleServiceAccount, type TestAppleCerts, type TestServiceAccount } from "../helpers/passes";

/** Helpers only the Wallet tests use. Certificates and keys are made per run, in memory. */

export const PASS_TYPE_ID = "pass.co.test.brujula";
export const TEAM_ID = "TEST123456";
export const ISSUER_ID = "3388000000012345678";

let apple: TestAppleCerts | null = null;
let google: TestServiceAccount | null = null;

export function appleCerts(): TestAppleCerts {
  apple ??= makeAppleCerts(PASS_TYPE_ID);
  return apple;
}

export function serviceAccount(): TestServiceAccount {
  google ??= makeGoogleServiceAccount();
  return google;
}

export function appleEnv(): Record<string, string> {
  const certs = appleCerts();
  return {
    APPLE_TEAM_ID: TEAM_ID,
    APPLE_PASS_TYPE_ID: PASS_TYPE_ID,
    APPLE_PASS_CERT_PEM: certs.certPem,
    APPLE_PASS_KEY_PEM: certs.keyPem,
    APPLE_PASS_KEY_PASSPHRASE: certs.keyPassphrase,
    APPLE_WWDR_PEM: certs.wwdrPem,
    APPLE_PASS_MODEL_DIR: path.join(API_ROOT, "src", "passes", "apple-model"),
  };
}

/** The card's bands, as `scripts/wallet-strips.mjs` leaves them in the repo. */
export function stripsDir(): string {
  return path.join(API_ROOT, "src", "passes", "strips");
}

export function googleEnv(): Record<string, string> {
  return { GOOGLE_WALLET_ISSUER_ID: ISSUER_ID, GOOGLE_WALLET_SA_KEY_JSON: serviceAccount().json };
}

export type FakeApns = { sender: ApnsSender; pushed: string[]; answer: (token: string) => ApnsResult };
export type FakeGoogle = { client: GoogleWalletClient; patches: { objectId: string; body: Record<string, unknown> }[]; answer: (objectId: string) => GooglePatchResult };

/** An APNs that records each push. Change `answer` to make a token dead or the service down. */
export function fakeApns(): FakeApns {
  const fake: FakeApns = {
    pushed: [],
    answer: () => "sent",
    sender: {
      push: async (token) => {
        fake.pushed.push(token);
        return fake.answer(token);
      },
      close: async () => undefined,
    },
  };
  return fake;
}

export function fakeGoogle(): FakeGoogle {
  const fake: FakeGoogle = {
    patches: [],
    answer: () => "updated",
    client: {
      patchObject: async (objectId, body) => {
        fake.patches.push({ objectId, body });
        return fake.answer(objectId);
      },
    },
  };
  return fake;
}

export type WalletApp = { t: TestApp; apns: FakeApns; google: FakeGoogle };

/** An app with both wallets configured, fake senders, the `wallet_passes` flag on and a pilot store. */
export async function walletApp(options: TestAppOptions = {}): Promise<WalletApp> {
  const apns = fakeApns();
  const google = fakeGoogle();
  const t = await createTestApp({
    ...options,
    env: { ...appleEnv(), ...googleEnv(), ...options.env },
    passSenders: { apns: apns.sender, google: google.client },
  });
  await setFlag(t, "wallet_passes", true);
  await makePilotStore(t, "calle-93");
  return { t, apns, google };
}
