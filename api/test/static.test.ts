import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestApp, type TestApp } from "./helpers/app";

/** A stand-in for web/dist: the shell, a hashed asset, the service worker, the manifest. */
function fakeDist(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "loyalty-web-dist-"));
  mkdirSync(path.join(dir, "assets"));
  mkdirSync(path.join(dir, "icons"));
  writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>Libertario</title><div id=root></div>");
  writeFileSync(path.join(dir, "assets", "index-4f2a91bc.js"), "console.log('app')");
  writeFileSync(path.join(dir, "sw.js"), "self.addEventListener('install', () => {})");
  writeFileSync(path.join(dir, "manifest.webmanifest"), '{"name":"Libertario"}');
  writeFileSync(path.join(dir, "_redirects"), "/* /index.html 200\n");
  writeFileSync(path.join(dir, "icons", "icon-192.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  return dir;
}

let withWeb: TestApp;
let withoutWeb: TestApp;

beforeAll(async () => {
  withWeb = await createTestApp({ env: { WEB_DIST_DIR: fakeDist() } });
  withoutWeb = await createTestApp({ database: withWeb.database });
});

afterAll(async () => {
  await withoutWeb.app.close();
  await withWeb.close();
});

const get = (app: TestApp, url: string, headers: Record<string, string> = {}) => app.app.inject({ method: "GET", url, headers });

describe("serving the built PWA from the same origin", () => {
  it("serves the shell at /", async () => {
    const res = await get(withWeb, "/");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain("<title>Libertario</title>");
    expect(res.headers["cache-control"]).toBe("no-cache");
  });

  it("answers every client-side route with the shell (what _redirects did on Cloudflare)", async () => {
    for (const url of ["/home", "/signup", "/login", "/barra", "/admin/miembros", "/menu/cafe?x=1", "/welcome?i=AMIGOS-93"]) {
      const res = await get(withWeb, url);
      expect(res.statusCode, url).toBe(200);
      expect(res.headers["content-type"], url).toContain("text/html");
      expect(res.body, url).toContain('<div id=root>');
      expect(res.headers["cache-control"], url).toBe("no-cache");
    }
  });

  it("hashed assets are cached for a year; the shell, the service worker and the manifest are revalidated", async () => {
    const asset = await get(withWeb, "/assets/index-4f2a91bc.js");
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["content-type"]).toContain("javascript");
    expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    for (const url of ["/sw.js", "/manifest.webmanifest", "/index.html", "/icons/icon-192.png"]) {
      const res = await get(withWeb, url);
      expect(res.statusCode, url).toBe(200);
      expect(res.headers["cache-control"], url).toBe("no-cache");
    }
  });

  it("a missing file is a 404, not the shell: a stale tab must not get HTML where it wants JavaScript", async () => {
    for (const url of ["/assets/old-chunk-11aa22bb.js", "/missing.png", "/assets/app.css"]) {
      const res = await get(withWeb, url);
      expect(res.statusCode, url).toBe(404);
      expect(res.headers["content-type"], url).toContain("application/json");
    }
  });

  it("never answers /api with the shell", async () => {
    for (const url of ["/api", "/api/", "/api/v1/nope", "/api/v1/me/unknown", "/api/unknown"]) {
      const res = await get(withWeb, url, { accept: "text/html" });
      expect(res.statusCode, url).toBe(404);
      expect(res.json().error.code, url).toBe("not_found");
    }
    // a path that only looks different: upper case, or with the slash escaped
    for (const url of ["/API/v1/nope", "/Api/v1/config", "/api%2Fv1/nope", "/%61pi/v1/nope"]) {
      const res = await get(withWeb, url, { accept: "text/html" });
      expect(res.statusCode, url).toBe(404);
      expect(res.headers["content-type"], url).toContain("application/json");
      expect(res.headers["cache-control"], url).toBe("no-store");
      expect(res.json().error.code, url).toBe("not_found");
    }
    const health = await get(withWeb, "/api/health/live");
    expect(health.json()).toEqual({ status: "ok" });
    const config = await get(withWeb, "/api/v1/config");
    expect(config.headers["cache-control"]).toBe("no-store");
  });

  it("does not hand out the Cloudflare Pages leftovers of the build", async () => {
    const res = await get(withWeb, "/_redirects");
    expect(res.body).not.toContain("/index.html 200");
  });

  it("a request the HTTP parser itself refuses still gets the contract envelope", async () => {
    const address = await withWeb.app.listen({ host: "127.0.0.1", port: 0 });
    const port = Number(new URL(address).port);
    const answer = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(port, "127.0.0.1", () => socket.write("THIS IS NOT HTTP\r\n\r\n"));
      let received = "";
      socket.on("data", (chunk) => (received += chunk.toString("utf8")));
      socket.on("end", () => resolve(received));
      socket.on("close", () => resolve(received));
      socket.on("error", reject);
    });
    const [head = "", body = ""] = answer.split("\r\n\r\n");
    expect(head).toMatch(/^HTTP\/1\.1 400 Bad Request/);
    expect(head.toLowerCase()).toContain("content-type: application/json");
    expect(JSON.parse(body)).toEqual({ error: { code: "bad_request", message: "The request could not be read." } });
  });

  it("cannot be walked out of its folder", async () => {
    for (const url of ["/../package.json", "/assets/../../package.json", "/%2e%2e/%2e%2e/etc/passwd", "/assets/%2e%2e%2f%2e%2e%2fpackage.json", "/.env"]) {
      const res = await get(withWeb, url);
      expect(res.body, url).not.toContain("libertario-loyalty-api");
      expect(res.body, url).not.toContain("root:");
      expect(res.body, url).not.toContain("PASSWORD_PEPPER");
    }
  });

  it("only GET and HEAD get the shell", async () => {
    const res = await withWeb.app.inject({ method: "POST", url: "/home", headers: { origin: withWeb.env.publicOrigin, "x-lbt-csrf": "1" } });
    expect(res.statusCode).toBe(404);
    expect((await withWeb.app.inject({ method: "HEAD", url: "/home" })).statusCode).toBe(200);
  });

  it("carries the security headers on the shell too", async () => {
    const res = await get(withWeb, "/home");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["content-security-policy"]).toBe("frame-ancestors 'none'");
  });
});

describe("without a built PWA (local API beside the Vite dev server)", () => {
  it("is an API only: everything else is a JSON 404", async () => {
    expect(withoutWeb.app.hasPlugin("@fastify/static")).toBe(false);
    for (const url of ["/", "/home", "/assets/x.js"]) {
      const res = await get(withoutWeb, url);
      expect(res.statusCode, url).toBe(404);
      expect(res.json().error.code).toBe("not_found");
    }
    expect((await get(withoutWeb, "/api/health/live")).statusCode).toBe(200);
  });
});
