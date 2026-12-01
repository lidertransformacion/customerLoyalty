import crypto from "node:crypto";
import zlib from "node:zlib";

import forge from "node-forge";

/**
 * Wallet test material made at test time and never written to disk: a fake "WWDR" CA, a pass
 * certificate it signs, and a Google service account key. Nothing here is a real key.
 */

export type TestAppleCerts = { wwdrPem: string; certPem: string; keyPem: string; keyPassphrase: string };

function rsaPair(): { privatePem: string; publicPem: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

function certificate(subjectCn: string, publicPem: string, issuer: { cn: string; keyPem: string }, isCa: boolean): string {
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicPem);
  cert.serialNumber = `0${crypto.randomBytes(8).toString("hex")}`;
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000);
  cert.setSubject([{ name: "commonName", value: subjectCn }]);
  cert.setIssuer([{ name: "commonName", value: issuer.cn }]);
  cert.setExtensions([{ name: "basicConstraints", cA: isCa }]);
  cert.sign(forge.pki.privateKeyFromPem(issuer.keyPem), forge.md.sha256.create());
  return forge.pki.certificateToPem(cert);
}

/** A CA standing in for Apple's WWDR, and a pass certificate signed by it, with an encrypted key. */
export function makeAppleCerts(passTypeId: string): TestAppleCerts {
  const ca = rsaPair();
  const wwdrPem = certificate("Test WWDR (not Apple)", ca.publicPem, { cn: "Test WWDR (not Apple)", keyPem: ca.privatePem }, true);
  const signer = rsaPair();
  const certPem = certificate(`Pass Type ID: ${passTypeId}`, signer.publicPem, { cn: "Test WWDR (not Apple)", keyPem: ca.privatePem }, false);
  const keyPassphrase = "test-only-passphrase";
  const keyPem = crypto.createPrivateKey(signer.privatePem).export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: keyPassphrase }).toString();
  return { wwdrPem, certPem, keyPem, keyPassphrase };
}

export type TestServiceAccount = { json: string; email: string; publicPem: string };

export function makeGoogleServiceAccount(): TestServiceAccount {
  const pair = rsaPair();
  const email = "brujula-wallet@test-only.iam.gserviceaccount.com";
  const json = JSON.stringify({ type: "service_account", project_id: "test-only", private_key_id: "test", private_key: pair.privatePem, client_email: email });
  return { json, email, publicPem: pair.publicPem };
}

/** The files of a zip (stored or deflated), by name. Enough for a `.pkpass`. */
export function unzip(buffer: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  // the end of central directory record
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("not a zip");
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error("bad central directory");
    const method = buffer.readUInt16LE(at + 10);
    const compressed = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    const localName = buffer.readUInt16LE(local + 26);
    const localExtra = buffer.readUInt16LE(local + 28);
    const start = local + 30 + localName + localExtra;
    const data = buffer.subarray(start, start + compressed);
    files.set(name, method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

/** Splits a compact JWT and checks its RS256 signature with `publicPem`. */
export function readJwt(jwt: string, publicPem: string): { header: Record<string, unknown>; claims: Record<string, unknown>; valid: boolean } {
  const [header = "", claims = "", signature = ""] = jwt.split(".");
  const valid = crypto.verify("RSA-SHA256", Buffer.from(`${header}.${claims}`), publicPem, Buffer.from(signature, "base64url"));
  return {
    header: JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as Record<string, unknown>,
    claims: JSON.parse(Buffer.from(claims, "base64url").toString("utf8")) as Record<string, unknown>,
    valid,
  };
}
