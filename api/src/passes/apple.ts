import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { PKPass } from "passkit-generator";

import { API_PREFIX } from "@/src/contract/api";
import { TIERS } from "@/src/data/rules";

import type { AppleWalletConfig } from "../env";
import { appleRgb, maskedAccount, passCopy, stampsText, TIER_COLORS, tierName } from "./look";
import type { PassContent } from "./store";
import type { Strips } from "./strips";

/**
 * The Apple Wallet pass (a `storeCard`), signed with the Pass Type ID certificate by
 * `passkit-generator`. It looks like the app's card, edge to edge: the pass's top row is the card's
 * top row (the Libertario wordmark in the card's metal on the left, `logo-<tier>`; the card's name
 * on the right, a header field; the card's colour behind, `strips.json`), and the strip under it is
 * the rest of the card's front photographed from the app, with the member's seals (`strips.ts`).
 * In the stack of passes only that top row shows, as a bank card's; opened, the card, and below it
 * what the member uses.
 *
 *   logo        the card's wordmark          header   the card's name (Café · Plata · Oro · Negra)
 *   strip       the card's front below the top row: material, engraved seal, the member's seals
 *   secondary   Miembro: the name            Cerezas: the balance
 *   auxiliary   Sellos: n de 10              Cuenta: •••• 1234
 *   barcode     QR with the card code (`BRJ1.`)
 *   back        how to use it (identify and earn; redeem with the app), help, terms
 *
 * No primary field: on a store card it is written over the strip, and the strip is the card.
 */

export const PKPASS_CONTENT_TYPE = "application/vnd.apple.pkpass";

/** Apple calls `<webServiceURL>/v1/…`: the routes `passes.apple*` of the contract. */
export function appleWebServiceUrl(publicOrigin: string): string {
  return `${publicOrigin}${API_PREFIX}/passes/apple`;
}

export type AppleModel = { template: Record<string, unknown>; images: Map<string, Buffer>; strips: Strips };

/** Reads the model once, at boot. Throws when a file the tiers need is missing. */
export function loadAppleModel(dir: string, strips: Strips): AppleModel {
  const template = JSON.parse(readFileSync(path.join(dir, "pass.json"), "utf8")) as Record<string, unknown>;
  const images = new Map<string, Buffer>();
  for (const file of readdirSync(dir)) if (file.endsWith(".png")) images.set(file, readFileSync(path.join(dir, file)));
  const needed = ["icon.png", ...TIERS.map((tier) => `logo-${tier}.png`)];
  const missing = needed.filter((file) => !images.has(file));
  if (missing.length > 0) throw new Error(`The Apple pass model in ${dir} lacks ${missing.join(", ")}`);
  return { template, images, strips };
}

/** The files of one pass: the icon, the card's wordmark renamed to what Apple expects, and the strip with the member's seals. */
function imagesFor(model: AppleModel, content: Pick<PassContent, "tier" | "stamps">): Record<string, Buffer> {
  const files: Record<string, Buffer> = {};
  for (const [name, buffer] of model.images) {
    if (name.startsWith("icon")) files[name] = buffer;
    const prefix = `logo-${content.tier}`;
    if (name.startsWith(prefix)) files[`logo${name.slice(prefix.length)}`] = buffer;
  }
  for (const scale of model.strips.scales("apple")) {
    files[scale === 1 ? "strip.png" : `strip@${scale}x.png`] = model.strips.image("apple", content.tier, content.stamps, scale);
  }
  return files;
}

export type ApplePassInput = {
  config: AppleWalletConfig;
  publicOrigin: string;
  content: PassContent;
  cardCode: string;
  authToken: string;
};

/** The whole pass.json of one member's pass, as it goes into the bundle. */
export function applePassJson(model: AppleModel, input: ApplePassInput): Record<string, unknown> {
  const { config, content } = input;
  const colors = TIER_COLORS[content.tier];
  const template = model.template as { storeCard?: Record<string, unknown> };
  return {
    ...model.template,
    formatVersion: 1,
    passTypeIdentifier: config.passTypeId,
    teamIdentifier: config.teamId,
    serialNumber: content.serial,
    authenticationToken: input.authToken,
    webServiceURL: appleWebServiceUrl(input.publicOrigin),
    organizationName: passCopy.organization,
    description: passCopy.description,
    backgroundColor: appleRgb(model.strips.background("apple", content.tier)),
    foregroundColor: appleRgb(colors.foreground),
    labelColor: appleRgb(colors.label),
    sharingProhibited: true,
    ...(content.active ? {} : { voided: true }),
    barcodes: content.active
      ? [{ format: "PKBarcodeFormatQR", message: input.cardCode, messageEncoding: "iso-8859-1", altText: passCopy.qrHint }]
      : [],
    storeCard: {
      ...template.storeCard,
      // the top row is the wordmark alone: the card's name is in the strip, in the card's own type (Apple writes fields in its own)
      headerFields: [],
      primaryFields: [],
      secondaryFields: [
        { key: "name", label: passCopy.member, value: content.active ? content.name : passCopy.inactive },
        { key: "cerezas", label: passCopy.cerezas, value: content.cerezas, changeMessage: passCopy.cerezasChanged, textAlignment: "PKTextAlignmentRight" },
      ],
      auxiliaryFields: [
        { key: "stamps", label: passCopy.stamps, value: stampsText(content.stamps) },
        { key: "account", label: passCopy.account, value: maskedAccount(content.cedulaLast4), textAlignment: "PKTextAlignmentRight" },
      ],
      backFields: [
        { key: "how", label: passCopy.howTitle, value: passCopy.how },
        { key: "support", label: passCopy.supportTitle, value: passCopy.support },
        { key: "terms", label: passCopy.termsTitle, value: passCopy.terms },
      ],
    },
  };
}

/** The signed `.pkpass` (a zip: pass.json, images, manifest.json, signature). */
export function buildApplePass(model: AppleModel, input: ApplePassInput): Buffer {
  const { config } = input;
  const pass = new PKPass(
    { "pass.json": Buffer.from(JSON.stringify(applePassJson(model, input)), "utf8"), ...imagesFor(model, input.content) },
    {
      wwdr: config.wwdrPem,
      signerCert: config.certPem,
      signerKey: config.keyPem,
      ...(config.keyPassphrase ? { signerKeyPassphrase: config.keyPassphrase } : {}),
    },
  );
  return pass.getAsBuffer();
}
