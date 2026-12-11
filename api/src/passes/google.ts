import crypto from "node:crypto";

import { TIERS, type Tier } from "@/src/data/rules";

import type { GoogleWalletConfig } from "../env";
import { API_PREFIX } from "@/src/contract/api";

import { maskedAccount, passCopy, stampsText, TIER_COLORS, tierName } from "./look";
import type { PassContent } from "./store";
import { heroImageName, type Strips } from "./strips";

/**
 * The Google Wallet loyalty card.
 *
 * - One LoyaltyClass per card (`<issuerId>.brujula_cafe`, `_plata`, `_oro`, `_negra`): the program,
 *   the logo, the colour and the card's layout (`CARD_LAYOUT`). They travel in the save
 *   link, so Google creates each the first time a member saves a card of it (an existing class is
 *   left as it is: a change of layout needs the class patched once, or a new issuer).
 * - One LoyaltyObject per member (`<issuerId>.<serial>`): name, masked account, cerezas, the seals,
 *   the QR with the card code (static: no rotating barcode for now), and the back's texts. Its
 *   hero image is the card's band with the member's seals (`strips.ts`), served by `passes.hero`
 *   at an address that names only the card and the count; a new count is a new address, so a
 *   PATCH shows the new seals.
 * - Open, the card reads top to bottom: the band, the member's name, cerezas and seals, the QR;
 *   the rest in the details under it. The stack of cards shows the title row (Google's choice).
 *
 * `passes.google` answers `https://pay.google.com/gp/v/save/<JWT>`, the JWT signed RS256 with the
 * service account key. Later changes are PATCHes of the object with an OAuth token of the same
 * service account (`GoogleWalletClient`, faked in tests: no test reaches Google).
 */

export const GOOGLE_SAVE_URL = "https://pay.google.com/gp/v/save/";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const OBJECTS_URL = "https://walletobjects.googleapis.com/walletobjects/v1/loyaltyObject/";
const SCOPE = "https://www.googleapis.com/auth/wallet_object.issuer";

export function googleClassId(config: Pick<GoogleWalletConfig, "issuerId">, tier: Tier): string {
  return `${config.issuerId}.brujula_${tier}`;
}

export function googleObjectId(config: Pick<GoogleWalletConfig, "issuerId">, serial: string): string {
  return `${config.issuerId}.${serial}`;
}

/** A placeholder logo served by the app itself (`web/public/brand`); the real one comes with the design. */
export function googleLogoUri(publicOrigin: string): string {
  return `${publicOrigin}/brand/sello-oficial.png`;
}

/** `passes.hero`: the band of this card with this many seals. Nothing in it is the member's. */
export function googleHeroUri(publicOrigin: string, strips: Strips, content: Pick<PassContent, "tier" | "stamps">): string {
  return `${publicOrigin}${API_PREFIX}/passes/hero/${strips.version}/${heroImageName(content.tier, content.stamps)}`;
}

/** What the card looks like: the band's colour behind it and the band with the member's seals. */
export type GoogleLook = { publicOrigin: string; strips: Strips | null };

/**
 * The card's layout, top to bottom: the title row (logo, issuer and program: the three Google
 * fixes), the band (the hero image sits above the row when there is one row), one row with the
 * member's name, cerezas and seals, then the QR. Google draws the rows before the barcode and the
 * details after it, so the information the member reads comes first and the code under it. The
 * card's name, the account and the texts stay in the details.
 */
const field = (fieldPath: string) => ({ firstValue: { fields: [{ fieldPath }] } });
const CARD_LAYOUT = {
  cardTemplateOverride: {
    cardRowTemplateInfos: [
      {
        threeItems: {
          startItem: field("object.accountName"),
          middleItem: field("object.loyaltyPoints.balance"),
          endItem: field("object.secondaryLoyaltyPoints.balance"),
        },
      },
    ],
  },
};

export function loyaltyClass(config: GoogleWalletConfig, tier: Tier, look: GoogleLook): Record<string, unknown> {
  const { publicOrigin } = look;
  return {
    id: googleClassId(config, tier),
    issuerName: passCopy.organization,
    // the title row is fixed by Google and the program's name is required: the card's name goes in the details
    programName: passCopy.programName,
    programLogo: { sourceUri: { uri: googleLogoUri(publicOrigin) }, contentDescription: { defaultValue: { language: "es-CO", value: passCopy.programName } } },
    hexBackgroundColor: look.strips ? look.strips.background("google", tier) : TIER_COLORS[tier].background,
    countryCode: "CO",
    reviewStatus: "UNDER_REVIEW",
    accountIdLabel: passCopy.account,
    accountNameLabel: passCopy.member,
    classTemplateInfo: CARD_LAYOUT,
  };
}

/** What changes as the member uses the card: the PATCH body, and the object minus its id. */
export function loyaltyObjectState(config: GoogleWalletConfig, content: PassContent, cardCode: string, look: GoogleLook): Record<string, unknown> {
  const hero = look.strips ? googleHeroUri(look.publicOrigin, look.strips, content) : null;
  return {
    classId: googleClassId(config, content.tier),
    state: content.active ? "ACTIVE" : "INACTIVE",
    accountId: maskedAccount(content.cedulaLast4),
    accountName: content.active ? content.name : passCopy.inactive,
    loyaltyPoints: { label: passCopy.cerezas, balance: { int: content.cerezas } },
    secondaryLoyaltyPoints: { label: passCopy.stamps, balance: { string: stampsText(content.stamps) } },
    ...(content.active ? { barcode: { type: "QR_CODE", value: cardCode, alternateText: passCopy.qrHint } } : {}),
    ...(hero ? { heroImage: { sourceUri: { uri: hero }, contentDescription: { defaultValue: { language: "es-CO", value: `${tierName(content.tier)} · ${stampsText(content.stamps)}` } } } } : {}),
    textModulesData: [
      { id: "tier", header: passCopy.card, body: tierName(content.tier) },
      { id: "how", header: passCopy.howTitle, body: passCopy.how },
      { id: "support", header: passCopy.supportTitle, body: passCopy.support },
      { id: "terms", header: passCopy.termsTitle, body: passCopy.terms },
    ],
  };
}

export function loyaltyObject(config: GoogleWalletConfig, content: PassContent, cardCode: string, look: GoogleLook): Record<string, unknown> {
  return { id: googleObjectId(config, content.serial), ...loyaltyObjectState(config, content, cardCode, look) };
}

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

/** A compact JWT, RS256. */
export function signJwt(claims: Record<string, unknown>, privateKeyPem: string): string {
  const head = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url(claims)}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(head, "utf8"), privateKeyPem).toString("base64url");
  return `${head}.${signature}`;
}

/** The «Save to Google Wallet» link of one member's card. */
export function googleSaveUrl(config: GoogleWalletConfig, input: { publicOrigin: string; strips: Strips | null; content: PassContent; cardCode: string; now: Date }): string {
  const look: GoogleLook = { publicOrigin: input.publicOrigin, strips: input.strips };
  const claims = {
    iss: config.serviceAccountEmail,
    aud: "google",
    typ: "savetowallet",
    iat: Math.floor(input.now.getTime() / 1000),
    origins: [input.publicOrigin],
    payload: {
      loyaltyClasses: [loyaltyClass(config, input.content.tier, look)],
      loyaltyObjects: [loyaltyObject(config, input.content, input.cardCode, look)],
    },
  };
  return `${GOOGLE_SAVE_URL}${signJwt(claims, config.privateKeyPem)}`;
}

/** Every class, for a one-off creation through the API if the save link ever grows too long. */
export function allLoyaltyClasses(config: GoogleWalletConfig, look: GoogleLook): Record<string, unknown>[] {
  return TIERS.map((tier) => loyaltyClass(config, tier, look));
}

/* ---------- updates through the Google Wallet API ---------- */

/** `missing`: the member never saved the card (404), nothing to update. */
export type GooglePatchResult = "updated" | "missing" | "failed";

export type GoogleWalletClient = {
  patchObject: (objectId: string, body: Record<string, unknown>) => Promise<GooglePatchResult>;
};

type Fetch = typeof fetch;

export function createGoogleWalletClient(config: GoogleWalletConfig, options: { fetch?: Fetch; clock?: () => Date } = {}): GoogleWalletClient {
  const doFetch = options.fetch ?? fetch;
  const clock = options.clock ?? (() => new Date());
  let cached: { token: string; until: number } | null = null;

  const accessToken = async (): Promise<string | null> => {
    const now = clock().getTime();
    if (cached && cached.until > now) return cached.token;
    const iat = Math.floor(now / 1000);
    const assertion = signJwt({ iss: config.serviceAccountEmail, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }, config.privateKeyPem);
    const response = await doFetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof body.access_token !== "string") return null;
    const seconds = typeof body.expires_in === "number" ? body.expires_in : 3600;
    cached = { token: body.access_token, until: now + Math.max(60, seconds - 120) * 1000 };
    return cached.token;
  };

  return {
    async patchObject(objectId, body) {
      try {
        const token = await accessToken();
        if (!token) return "failed";
        const response = await doFetch(`${OBJECTS_URL}${encodeURIComponent(objectId)}`, {
          method: "PATCH",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
        if (response.status === 401) cached = null;
        if (response.ok) return "updated";
        return response.status === 404 ? "missing" : "failed";
      } catch {
        return "failed";
      }
    },
  };
}
