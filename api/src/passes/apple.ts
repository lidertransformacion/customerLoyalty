import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { PKPass } from "passkit-generator";

import { API_PREFIX } from "@/src/contract/api";
import { TIERS, type Tier } from "@/src/data/rules";

import type { AppleWalletConfig } from "../env";
import { appleRgb, passCopy, stampsText, TIER_COLORS, tierName } from "./look";
import type { PassContent } from "./store";

/**
 * The Apple Wallet pass (a `storeCard`), signed with the Pass Type ID certificate by
 * `passkit-generator`. The model (`apple-model/`) holds the pass.json template, which has no
 * secret and no member data, and the images; the tier picks `logo-<tier>` and `strip-<tier>`.
 *
 *   header      Cerezas
 *   primary     Tarjeta: Café · Plata · Oro · Negra
 *   secondary   Miembro: the name
 *   auxiliary   Sellos: n/10 (the collection the app shows)
 *   back        how to use it (identify and earn; redeem with the app), help, terms
 *   barcode     QR with the card code (`BRJ1.`)
 */

export const PKPASS_CONTENT_TYPE = "application/vnd.apple.pkpass";

/** Apple calls `<webServiceURL>/v1/…`: the routes `passes.apple*` of the contract. */
export function appleWebServiceUrl(publicOrigin: string): string {
  return `${publicOrigin}${API_PREFIX}/passes/apple`;
}

export type AppleModel = { template: Record<string, unknown>; images: Map<string, Buffer> };

/** Reads the model once, at boot. Throws when a file the tiers need is missing. */
export function loadAppleModel(dir: string): AppleModel {
  const template = JSON.parse(readFileSync(path.join(dir, "pass.json"), "utf8")) as Record<string, unknown>;
  const images = new Map<string, Buffer>();
  for (const file of readdirSync(dir)) if (file.endsWith(".png")) images.set(file, readFileSync(path.join(dir, file)));
  const needed = ["icon.png", ...TIERS.flatMap((tier) => [`logo-${tier}.png`, `strip-${tier}.png`])];
  const missing = needed.filter((file) => !images.has(file));
  if (missing.length > 0) throw new Error(`The Apple pass model in ${dir} lacks ${missing.join(", ")}`);
  return { template, images };
}

/** The files of one pass: the icon, and the tier's logo and strip renamed to what Apple expects. */
function imagesFor(model: AppleModel, tier: Tier): Record<string, Buffer> {
  const files: Record<string, Buffer> = {};
  for (const [name, buffer] of model.images) {
    if (name.startsWith("icon")) files[name] = buffer;
    for (const kind of ["logo", "strip"] as const) {
      const prefix = `${kind}-${tier}`;
      if (name.startsWith(prefix)) files[`${kind}${name.slice(prefix.length)}`] = buffer;
    }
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
    logoText: passCopy.programName,
    backgroundColor: appleRgb(colors.background),
    foregroundColor: appleRgb(colors.foreground),
    labelColor: appleRgb(colors.label),
    sharingProhibited: true,
    ...(content.active ? {} : { voided: true }),
    barcodes: content.active
      ? [{ format: "PKBarcodeFormatQR", message: input.cardCode, messageEncoding: "iso-8859-1", altText: passCopy.qrHint }]
      : [],
    storeCard: {
      ...template.storeCard,
      headerFields: [{ key: "cerezas", label: passCopy.cerezas, value: content.cerezas, changeMessage: passCopy.cerezasChanged, textAlignment: "PKTextAlignmentRight" }],
      primaryFields: [{ key: "tier", label: passCopy.card, value: tierName(content.tier), changeMessage: passCopy.cardChanged }],
      secondaryFields: [{ key: "name", label: passCopy.member, value: content.active ? content.name : passCopy.inactive }],
      auxiliaryFields: [{ key: "stamps", label: passCopy.stamps, value: stampsText(content.stamps) }],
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
    { "pass.json": Buffer.from(JSON.stringify(applePassJson(model, input)), "utf8"), ...imagesFor(model, input.content.tier) },
    {
      wwdr: config.wwdrPem,
      signerCert: config.certPem,
      signerKey: config.keyPem,
      ...(config.keyPassphrase ? { signerKeyPassphrase: config.keyPassphrase } : {}),
    },
  );
  return pass.getAsBuffer();
}
