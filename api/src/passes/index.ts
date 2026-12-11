import type { PassesView } from "@/src/contract/api";

import type { Db } from "../db/client";
import type { Queryable } from "../db/tx";
import type { WalletPassRow } from "../db/types";
import type { Env } from "../env";
import { createApnsSender, type ApnsSender } from "./apns";
import { buildApplePass, loadAppleModel, type AppleModel } from "./apple";
import { createCardCodes, type CardCodes } from "./cardcode";
import { createGoogleWalletClient, googleObjectId, googleSaveUrl, loyaltyObjectState, type GoogleWalletClient } from "./google";
import { passContent, type PassContent } from "./store";
import { loadStrips, type Strips } from "./strips";
import { createPassUpdater, type PassUpdater, type PassUpdaterLog } from "./updater";

/**
 * The card in Apple Wallet and Google Wallet (schema 10), as the handlers and the counter use it.
 * Built once at boot from `env.walletPasses`; every part that is not configured is null and the
 * wallet it serves says `available: false`. See `README.md` in this folder.
 */
export type PassService = {
  /** Null without `WALLET_CARD_CODE_SECRET`: no card code is issued and the counter refuses `BRJ1.`. */
  cardCodes: CardCodes | null;
  view: () => PassesView;
  /** The signed `.pkpass` of this card, as it is now. Throws when Apple is not configured. */
  applePass: (db: Queryable, pass: WalletPassRow) => Promise<Buffer>;
  /** The «Save to Google Wallet» link. Throws when Google is not configured. */
  googleSaveLink: (db: Queryable, pass: WalletPassRow, now: Date) => Promise<string>;
  /** The card code this card shows now. */
  cardCodeOf: (content: Pick<PassContent, "serial" | "codeVersion">) => string;
  appleConfigured: boolean;
  googleConfigured: boolean;
  /** The card's band (`strips.ts`), for the Apple strip and the Google hero image. Null when no wallet is configured. */
  strips: Strips | null;
  /** The pass type this server issues, for the Apple web service routes. Null without Apple. */
  applePassTypeId: string | null;
  updater: PassUpdater;
};

export type PassSenders = {
  /** Apple's push. Left out: the real HTTP/2 sender when Apple is configured. Tests pass a fake. */
  apns?: ApnsSender | null;
  /** Google's API. Left out: the real client when Google is configured. Tests pass a fake. */
  google?: GoogleWalletClient | null;
};

export function createPassService(env: Env, db: Db, log: PassUpdaterLog, senders: PassSenders = {}): PassService {
  const { cardCodeKey, apple, google, appleModelDir, stripsDir } = env.walletPasses;
  const cardCodes = cardCodeKey ? createCardCodes(cardCodeKey) : null;
  const strips: Strips | null = (apple || google) && cardCodes ? loadStrips(stripsDir) : null;
  const appleModel: AppleModel | null = apple && cardCodes && strips ? loadAppleModel(appleModelDir, strips) : null;
  const look = { publicOrigin: env.publicOrigin, strips };
  const appleOn = !!(apple && appleModel && cardCodes);
  const googleOn = !!(google && cardCodes);

  const cardCodeOf = (content: Pick<PassContent, "serial" | "codeVersion">): string => {
    if (!cardCodes) throw new Error("WALLET_CARD_CODE_SECRET is not configured");
    return cardCodes.issue(content.serial, content.codeVersion);
  };

  const apns = appleOn ? (senders.apns !== undefined ? senders.apns : apple ? createApnsSender(apple) : null) : null;
  const googleClient = googleOn ? (senders.google !== undefined ? senders.google : google ? createGoogleWalletClient(google) : null) : null;

  const updater = createPassUpdater({
    db,
    apns,
    google:
      googleClient && google
        ? {
            client: googleClient,
            patch: async (pass) => {
              const content = await passContent(db, pass);
              return { objectId: googleObjectId(google, pass.serial), body: loyaltyObjectState(google, content, cardCodeOf(content), look) };
            },
          }
        : null,
    log,
  });

  return {
    cardCodes,
    view: () => ({ apple: { available: appleOn }, google: { available: googleOn } }),
    async applePass(query, pass) {
      if (!apple || !appleModel || !cardCodes) throw new Error("Apple Wallet is not configured");
      const content = await passContent(query, pass);
      return buildApplePass(appleModel, {
        config: apple,
        publicOrigin: env.publicOrigin,
        content,
        cardCode: cardCodeOf(content),
        authToken: cardCodes.appleAuthToken(pass.serial),
      });
    },
    async googleSaveLink(query, pass, now) {
      if (!google || !cardCodes) throw new Error("Google Wallet is not configured");
      const content = await passContent(query, pass);
      return googleSaveUrl(google, { publicOrigin: env.publicOrigin, strips, content, cardCode: cardCodeOf(content), now });
    },
    cardCodeOf,
    appleConfigured: appleOn,
    googleConfigured: googleOn,
    strips,
    applePassTypeId: appleOn && apple ? apple.passTypeId : null,
    updater,
  };
}
