import crypto from "node:crypto";
import { readFileSync } from "node:fs";

import forge from "node-forge";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CARD_CODE_PREFIX, type GoogleSaveResponse, type PassesResponse } from "@/src/contract/api";
import { TIERS, type Tier } from "@/src/data/rules";

import { appleRgb } from "../../src/passes/look";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeMember, memberClient, setFlag } from "../helpers/factories";
import { readJwt, unzip } from "../helpers/passes";
import { appleCerts, appleEnv, googleEnv, ISSUER_ID, PASS_TYPE_ID, serviceAccount, stripsDir, TEAM_ID, walletApp, type WalletApp } from "./helpers";

/** The member's routes (`passes.get`, `.apple`, `.google`) and Apple's pass web service. */

let w: WalletApp;
let t: TestApp;

beforeAll(async () => {
  w = await walletApp();
  t = w.t;
});

afterAll(() => t.close());

async function member(options: Parameters<typeof makeMember>[1] = {}) {
  const made = await makeMember(t, options);
  return { ...made, client: await memberClient(t, made.row.id) };
}

async function pkpassOf(client: TestClient): Promise<{ files: Map<string, Buffer>; pass: Record<string, any>; raw: Buffer; headers: Record<string, unknown> }> {
  const res = await t.app.inject({ method: "GET", url: "/api/v1/me/passes/apple", headers: { cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } });
  expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  const raw = res.rawPayload;
  const files = unzip(raw);
  return { files, pass: JSON.parse(files.get("pass.json")?.toString("utf8") ?? "{}"), raw, headers: res.headers };
}

async function passRow(memberId: string) {
  return t.db.selectFrom("wallet_passes").selectAll().where("member_id", "=", memberId).executeTakeFirstOrThrow();
}

describe("passes.get: which wallets the server can issue for", () => {
  it("is 403 feature_off while the flag is off", async () => {
    const plain = await createTestApp();
    const made = await makeMember(plain);
    const client = await memberClient(plain, made.row.id);
    const res = await client.get("/me/passes");
    expect(res.status).toBe(403);
    expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "wallet_passes" } });
    await plain.close();
  });

  it("flag on and nothing configured: neither; Apple alone or Google alone: that one", async () => {
    for (const [env, expected] of [
      [{}, { apple: false, google: false }],
      [appleEnv(), { apple: true, google: false }],
      [googleEnv(), { apple: false, google: true }],
      // the card code's key is what both sign with: without it, nothing is available (and boot says so)
    ] as const) {
      const app = await createTestApp({ env });
      await setFlag(app, "wallet_passes", true);
      const made = await makeMember(app);
      const res = await (await memberClient(app, made.row.id)).get<PassesResponse>("/me/passes");
      expect(res.status).toBe(200);
      expect(res.body.passes).toEqual({ apple: { available: expected.apple }, google: { available: expected.google } });
      await app.close();
    }
  });

  it("both configured: both", async () => {
    const { client } = await member();
    expect((await client.get<PassesResponse>("/me/passes")).body.passes).toEqual({ apple: { available: true }, google: { available: true } });
  });

  it("an unconfigured wallet's own route is 404, not a broken file", async () => {
    const app = await createTestApp();
    await setFlag(app, "wallet_passes", true);
    const made = await makeMember(app);
    const client = await memberClient(app, made.row.id);
    expect((await client.get("/me/passes/apple")).status).toBe(404);
    expect((await client.get("/me/passes/google")).status).toBe(404);
    await app.close();
  });
});

describe("the Apple pass (.pkpass)", () => {
  it("is a signed zip: pass.json, the images, manifest.json with each file's SHA-1, and a PKCS#7 signature", async () => {
    const { client, row } = await member();
    const { files, headers } = await pkpassOf(client);
    expect(headers["content-type"]).toBe("application/vnd.apple.pkpass");
    expect(headers["content-disposition"]).toBe('attachment; filename="brujula.pkpass"');
    expect(headers["cache-control"]).toBe("no-store");
    for (const name of ["pass.json", "manifest.json", "signature", "icon.png", "icon@2x.png", "icon@3x.png", "logo.png", "logo@2x.png", "logo@3x.png", "strip.png", "strip@2x.png", "strip@3x.png"]) {
      expect(files.has(name), name).toBe(true);
    }
    const manifest = JSON.parse(files.get("manifest.json")?.toString("utf8") ?? "{}") as Record<string, string>;
    for (const [name, buffer] of files) {
      if (name === "manifest.json" || name === "signature") continue;
      expect(manifest[name], name).toBe(crypto.createHash("sha1").update(buffer).digest("hex"));
    }
    // detached PKCS#7 over the manifest, carrying the pass certificate
    const signature = files.get("signature") ?? Buffer.alloc(0);
    const message = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(forge.util.createBuffer(signature.toString("binary")))) as forge.pkcs7.PkcsSignedData;
    const signer = forge.pki.certificateFromPem(appleCerts().certPem);
    expect(message.certificates.some((cert) => cert.serialNumber === signer.serialNumber)).toBe(true);
    // the member's card exists now, and taking the pass is in the audit log
    const pass = await passRow(row.id);
    expect(pass.apple_issued_at).not.toBeNull();
    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.wallet_pass_issued").where("actor_id", "=", row.id).execute();
    expect(audit.map((line) => line.details)).toEqual([{ platform: "apple", codeVersion: 1 }]);
  });

  it("pass.json: a storeCard with cerezas, the card, the name, the seals, the back, the QR with the card code", async () => {
    const { client, row } = await member({ name: "Ana María Pérez", cerezas: 135 });
    const { pass } = await pkpassOf(client);
    const card = await passRow(row.id);
    expect(pass).toMatchObject({
      formatVersion: 1,
      passTypeIdentifier: PASS_TYPE_ID,
      teamIdentifier: TEAM_ID,
      serialNumber: card.serial,
      webServiceURL: `${t.env.publicOrigin}/api/v1/passes/apple`,
      organizationName: "Libertario Coffee Roasters",
      sharingProhibited: true,
      backgroundColor: appleRgb(t.ctx.passes.strips!.background("apple", "cafe")),
    });
    // the top row is the wordmark (logo) alone: the card's name is photographed in the strip, in the card's type
    expect(pass.logoText).toBeUndefined();
    expect(pass.storeCard.headerFields).toEqual([]);
    expect(pass.storeCard.primaryFields).toEqual([]);
    expect(pass.authenticationToken).toBe(t.ctx.passes.cardCodes?.appleAuthToken(card.serial));
    expect(pass.authenticationToken.length).toBeGreaterThanOrEqual(16);
    expect(pass.voided).toBeUndefined();
    expect(pass.storeCard.secondaryFields).toEqual([
      expect.objectContaining({ key: "name", label: "Miembro", value: "Ana María Pérez" }),
      expect.objectContaining({ key: "cerezas", label: "Cerezas", value: 135 }),
    ]);
    expect(pass.storeCard.auxiliaryFields).toEqual([
      expect.objectContaining({ key: "stamps", label: "Sellos", value: "0 de 10" }),
      expect.objectContaining({ key: "account", label: "Cuenta", value: `•••• ${row.cedula_last4}` }),
    ]);
    expect(pass.storeCard.backFields.map((field: { key: string }) => field.key)).toEqual(["how", "support", "terms"]);
    expect(pass.storeCard.backFields[0].value).toMatch(/no sirve para canjear/);
    const [barcode] = pass.barcodes;
    expect(barcode).toMatchObject({ format: "PKBarcodeFormatQR", messageEncoding: "iso-8859-1" });
    expect(barcode.message.startsWith(CARD_CODE_PREFIX)).toBe(true);
    expect(t.ctx.passes.cardCodes?.read(barcode.message)).toEqual({ serial: card.serial, version: 1 });
    // no member id anywhere in the pass, and of the cédula only the last four
    const text = JSON.stringify(pass);
    expect(text).not.toContain(row.id);
    expect(text).not.toContain(row.cedula_hmac);
  });

  it.each(TIERS)("the %s card has its own colour, name, wordmark and strip", async (tier: Tier) => {
    const { client, row } = await member();
    await t.db.updateTable("member_tiers").set({ tier }).where("member_id", "=", row.id).execute();
    const { pass, files } = await pkpassOf(client);
    // the pass's colour is the band's top edge, so the band runs into it
    const strips = t.ctx.passes.strips!;
    expect(pass.backgroundColor).toBe(appleRgb(strips.background("apple", tier)));
    const model = appleEnv().APPLE_PASS_MODEL_DIR ?? "";
    expect(files.get("logo@2x.png")?.equals(readFileSync(`${model}/logo-${tier}@2x.png`))).toBe(true);
    // the strip is the card's band with no seal yet, at every scale
    for (const scale of [1, 2, 3]) {
      const name = scale === 1 ? "strip.png" : `strip@${scale}x.png`;
      expect(files.get(name)?.equals(strips.image("apple", tier, 0, scale)), name).toBe(true);
      expect(files.get(name)?.equals(readFileSync(`${stripsDir()}/apple-${tier}-empty${scale === 1 ? "" : `@${scale}x`}.png`)), name).toBe(true);
    }
  });

  it("the seals show the collection as the app does: 10 stays 10, 11 is 1", async () => {
    const { client, row } = await member();
    const grant = async (count: number) => {
      for (let index = 0; index < count; index += 1) {
        await t.db
          .insertInto("stamps")
          .values({ member_id: row.id, family: "learn", stamp_key: `learn:test-${crypto.randomUUID()}`, earned_at: new Date(), fresh_until: new Date(Date.now() + 86_400_000), rule_version: 1 })
          .execute();
      }
    };
    await grant(3);
    const three = await pkpassOf(client);
    expect(three.pass.storeCard.auxiliaryFields[0].value).toBe("3 de 10");
    expect(three.files.get("strip@2x.png")?.equals(t.ctx.passes.strips!.image("apple", "cafe", 3, 2))).toBe(true);
    await grant(7);
    const ten = await pkpassOf(client);
    expect(ten.pass.storeCard.auxiliaryFields[0].value).toBe("10 de 10");
    expect(ten.files.get("strip@2x.png")?.equals(readFileSync(`${stripsDir()}/apple-cafe-full@2x.png`))).toBe(true);
    await grant(1);
    expect((await pkpassOf(client)).pass.storeCard.auxiliaryFields[0].value).toBe("1 de 10");
  });

  it("asking again keeps the same card: same serial, same code", async () => {
    const { client, row } = await member();
    const first = await pkpassOf(client);
    const second = await pkpassOf(client);
    expect(second.pass.serialNumber).toBe(first.pass.serialNumber);
    expect(second.pass.barcodes[0].message).toBe(first.pass.barcodes[0].message);
    expect(await t.db.selectFrom("wallet_passes").select("serial").where("member_id", "=", row.id).execute()).toHaveLength(1);
  });
});

describe("the hero image (Google fetches it)", () => {
  it("is public, a PNG cached for a year, the band with that many seals; another version or name is 404", async () => {
    const strips = t.ctx.passes.strips!;
    const anonymous = t.client();
    const res = await t.app.inject({ method: "GET", url: `/api/v1/passes/hero/${strips.version}/oro-7.png` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(res.rawPayload.equals(strips.image("google", "oro", 7, 3))).toBe(true);
    expect((await anonymous.get(`/passes/hero/${strips.version}/oro-11.png`)).status).toBe(404);
    expect((await anonymous.get(`/passes/hero/${strips.version}/platino-1.png`)).status).toBe(404);
    expect((await anonymous.get("/passes/hero/000000000000/oro-7.png")).status).toBe(404);
    expect((await anonymous.get(`/passes/hero/${strips.version}/oro-7.gif`)).status).toBe(400);
  });
});

describe("the Google save link", () => {
  it("is pay.google.com/gp/v/save/<JWT>, RS256 with the service account key, savetowallet for our origin", async () => {
    const { client, row } = await member({ name: "Juan Esteban Ríos", cerezas: 80 });
    const res = await client.get<GoogleSaveResponse>("/me/passes/google");
    expect(res.status).toBe(200);
    expect(res.body.url.startsWith("https://pay.google.com/gp/v/save/")).toBe(true);
    const jwt = res.body.url.slice("https://pay.google.com/gp/v/save/".length);
    const { header, claims, valid } = readJwt(jwt, serviceAccount().publicPem);
    expect(valid).toBe(true);
    expect(header).toEqual({ alg: "RS256", typ: "JWT" });
    expect(claims).toMatchObject({ iss: serviceAccount().email, aud: "google", typ: "savetowallet", origins: [t.env.publicOrigin] });
    expect(typeof claims.iat).toBe("number");
    const card = await passRow(row.id);
    expect(card.google_issued_at).not.toBeNull();
    const payload = claims.payload as { loyaltyClasses: Record<string, any>[]; loyaltyObjects: Record<string, any>[] };
    const strips = t.ctx.passes.strips!;
    expect(payload.loyaltyClasses).toEqual([expect.objectContaining({ id: `${ISSUER_ID}.brujula_cafe`, hexBackgroundColor: strips.background("google", "cafe"), issuerName: "Libertario Coffee Roasters" })]);
    // the title row names the program without the card's name; one row (name, cerezas, seals) above the QR, the band above the row
    const [klass] = payload.loyaltyClasses;
    expect(klass?.programName).toBe("Brújula");
    const rows = klass?.classTemplateInfo?.cardTemplateOverride?.cardRowTemplateInfos as { threeItems: Record<string, { firstValue: { fields: { fieldPath: string }[] } }> }[];
    expect(rows).toHaveLength(1);
    const paths = (item: string) => rows[0]!.threeItems[item]!.firstValue.fields.map((f) => f.fieldPath);
    expect(paths("startItem")).toEqual(["object.accountName"]);
    expect(paths("middleItem")).toEqual(["object.loyaltyPoints.balance"]);
    expect(paths("endItem")).toEqual(["object.secondaryLoyaltyPoints.balance"]);
    const [object] = payload.loyaltyObjects;
    expect(object).toMatchObject({
      id: `${ISSUER_ID}.${card.serial}`,
      classId: `${ISSUER_ID}.brujula_cafe`,
      state: "ACTIVE",
      accountName: "Juan Esteban Ríos",
      accountId: `•••• ${row.cedula_last4}`,
      loyaltyPoints: { label: "Cerezas", balance: { int: 80 } },
      secondaryLoyaltyPoints: { label: "Sellos", balance: { string: "0 de 10" } },
      barcode: { type: "QR_CODE" },
      heroImage: { sourceUri: { uri: `${t.env.publicOrigin}/api/v1/passes/hero/${strips.version}/cafe-0.png` } },
    });
    expect(t.ctx.passes.cardCodes?.read(object?.barcode.value)).toEqual({ serial: card.serial, version: 1 });
    // the card's name waits in the details with the rest
    const modules = object?.textModulesData as { id: string; body: string }[];
    expect(modules.find((m) => m.id === "tier")).toMatchObject({ header: "Tarjeta", body: "Café" });
    // a tampered link is not Google's: the signature fails
    const [h, c] = jwt.split(".");
    expect(readJwt(`${h}.${c}.${Buffer.from("forged").toString("base64url")}`, serviceAccount().publicPem).valid).toBe(false);
  });
});

describe("Apple's pass web service", () => {
  const base = "/api/v1/passes/apple/v1";

  async function issued() {
    const made = await member();
    await pkpassOf(made.client);
    const card = await passRow(made.row.id);
    const token = t.ctx.passes.cardCodes?.appleAuthToken(card.serial) ?? "";
    return { ...made, card, token };
  }

  function call(method: "GET" | "POST" | "DELETE", url: string, options: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    return t.app.inject({
      method,
      url,
      headers: { ...(options.token !== undefined ? { authorization: `ApplePass ${options.token}` } : {}), ...(options.body ? { "content-type": "application/json" } : {}), ...options.headers },
      ...(options.body ? { payload: JSON.stringify(options.body) } : {}),
    });
  }

  it("register: 401 without the token or with another pass's, 201 the first time, 200 after; no Origin, no cookie needed", async () => {
    const { card, token } = await issued();
    const other = await issued();
    const url = `${base}/devices/device0001/registrations/${PASS_TYPE_ID}/${card.serial}`;
    expect((await call("POST", url, { body: { pushToken: "aa11" } })).statusCode).toBe(401);
    expect((await call("POST", url, { token: other.token, body: { pushToken: "aa11" } })).statusCode).toBe(401);
    expect((await call("POST", url, { token: "x".repeat(32), body: { pushToken: "aa11" } })).statusCode).toBe(401);
    expect((await call("POST", url, { token, body: { pushToken: "aa11" } })).statusCode).toBe(201);
    expect((await call("POST", url, { token, body: { pushToken: "bb22" } })).statusCode).toBe(200);
    const device = await t.db.selectFrom("apple_pass_devices").selectAll().where("device_id", "=", "device0001").executeTakeFirstOrThrow();
    expect(device.push_token).toBe("bb22");
  });

  it("another pass type is 404; a malformed serial or device is 400", async () => {
    const { card, token } = await issued();
    expect((await call("POST", `${base}/devices/d1/registrations/pass.co.someone.else/${card.serial}`, { token, body: { pushToken: "aa" } })).statusCode).toBe(404);
    expect((await call("POST", `${base}/devices/d1/registrations/${PASS_TYPE_ID}/not-a-serial`, { token, body: { pushToken: "aa" } })).statusCode).toBe(400);
    expect((await call("POST", `${base}/devices/bad!device/registrations/${PASS_TYPE_ID}/${card.serial}`, { token, body: { pushToken: "aa" } })).statusCode).toBe(400);
  });

  it("serials since: everything registered without a tag, 204 when nothing changed since, the pass again once it changes", async () => {
    const { card, token, row } = await issued();
    await call("POST", `${base}/devices/device0002/registrations/${PASS_TYPE_ID}/${card.serial}`, { token, body: { pushToken: "cc33" } });
    const all = await call("GET", `${base}/devices/device0002/registrations/${PASS_TYPE_ID}`);
    expect(all.statusCode).toBe(200);
    const body = all.json() as { serialNumbers: string[]; lastUpdated: string };
    expect(body.serialNumbers).toEqual([card.serial]);
    expect(body.lastUpdated).toMatch(/^\d+$/);
    const none = await call("GET", `${base}/devices/device0002/registrations/${PASS_TYPE_ID}?passesUpdatedSince=${body.lastUpdated}`);
    expect(none.statusCode).toBe(204);
    // cerezas move; the worker marks the pass changed when it sends the push
    await makeLedgerMove(row.id);
    await t.ctx.passes.updater.tick();
    const again = await call("GET", `${base}/devices/device0002/registrations/${PASS_TYPE_ID}?passesUpdatedSince=${body.lastUpdated}`);
    expect(again.statusCode).toBe(200);
    expect((again.json() as { serialNumbers: string[] }).serialNumbers).toEqual([card.serial]);
    // an unknown device has nothing
    expect((await call("GET", `${base}/devices/nobody/registrations/${PASS_TYPE_ID}`)).statusCode).toBe(204);
  });

  it("latest: the .pkpass with Last-Modified, 304 when not modified, 401 without the token", async () => {
    const { card, token } = await issued();
    const url = `${base}/passes/${PASS_TYPE_ID}/${card.serial}`;
    expect((await call("GET", url)).statusCode).toBe(401);
    const res = await call("GET", url, { token });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/vnd.apple.pkpass");
    const lastModified = String(res.headers["last-modified"]);
    expect(Date.parse(lastModified)).toBeGreaterThan(0);
    expect(JSON.parse(unzip(res.rawPayload).get("pass.json")?.toString("utf8") ?? "{}").serialNumber).toBe(card.serial);
    expect((await call("GET", url, { token, headers: { "if-modified-since": lastModified } })).statusCode).toBe(304);
    expect((await call("GET", url, { token, headers: { "if-modified-since": new Date(Date.parse(lastModified) - 5000).toUTCString() } })).statusCode).toBe(200);
  });

  it("unregister: 401 without the token, 200 with it; the device is forgotten with its last pass", async () => {
    const { card, token } = await issued();
    const url = `${base}/devices/device0003/registrations/${PASS_TYPE_ID}/${card.serial}`;
    await call("POST", url, { token, body: { pushToken: "dd44" } });
    expect((await call("DELETE", url)).statusCode).toBe(401);
    expect((await call("DELETE", url, { token })).statusCode).toBe(200);
    expect(await t.db.selectFrom("apple_pass_registrations").selectAll().where("device_id", "=", "device0003").execute()).toEqual([]);
    expect(await t.db.selectFrom("apple_pass_devices").selectAll().where("device_id", "=", "device0003").execute()).toEqual([]);
  });

  it("log: 200, a few short lines in the server log with any token blanked", async () => {
    const res = await call("POST", `${base}/log`, { body: { logs: ["Get pass task failed: ApplePass ABCDEF123", "x".repeat(1500)] } });
    expect(res.statusCode).toBe(200);
    expect(t.logText()).toContain("apple wallet device log");
    expect(t.logText()).not.toContain("ABCDEF123");
  });
});

/** One adjustment-like ledger row, straight through the domain (what a purchase does to the card). */
async function makeLedgerMove(memberId: string): Promise<void> {
  const { withMemberLock } = await import("../../src/db/tx");
  const { postLedger } = await import("../../src/domain/ledger");
  await withMemberLock(t.db, memberId, (trx) =>
    postLedger(trx, memberId, { kind: "welcome", delta: 5, sourceType: "signup", sourceId: crypto.randomUUID(), actor: { type: "system" } }),
  );
}
