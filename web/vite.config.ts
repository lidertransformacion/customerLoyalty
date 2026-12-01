import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from "vite";
import { VitePWA } from "vite-plugin-pwa";

import { TSCONFIG_RAW } from "./esbuild-tsconfig";

/**
 * `@` points at the repository root so the web app imports the same
 * program rules, menu catalog and Spanish copy the Expo app uses:
 * `@/src/data/program`, `@/src/data/menu`, `@/src/i18n/strings`, `@/src/format`,
 * and the API contract in `@/src/contract`.
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const webDir = fileURLToPath(new URL(".", import.meta.url));

/** Where the local API listens (`npm run dev` in `api/`). `API_PROXY_TARGET` points the proxy somewhere else. */
const DEFAULT_API_TARGET = "http://127.0.0.1:8787";


/** Local stand-in for the Cloudflare function in functions/api/where.ts. Set VITE_DEV_CITY=Cartagena to fake it. */
function devWhere(): Plugin {
  return {
    name: "dev-where",
    configureServer(server) {
      // Registered before the `/api` proxy, so the city guess answers whether or not the API is running.
      server.middlewares.use("/api/where", (_req, res) => {
        const city = process.env.VITE_DEV_CITY ?? null;
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ city, region: null, country: process.env.VITE_DEV_COUNTRY ?? "CO", lat: null, lng: null, timezone: null, source: "dev" }));
      });
    },
  };
}

/** Leaves the build number beside the bundle (`dist/version.json`), for whoever sets `MIN_CLIENT_VERSION` on a deploy. */
function versionFile(clientVersion: number, appMode: string): Plugin {
  return {
    name: "client-version-file",
    apply: "build",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: `${JSON.stringify({ clientVersion, mode: appMode, builtAt: new Date().toISOString() })}\n`,
      });
    },
  };
}

/** `/api` goes to the local API. When it is not running the app gets the API's own error shape, not a blank 500. */
function apiProxy(target: string): Record<string, ProxyOptions> {
  return {
    "/api": {
      target,
      changeOrigin: false,
      configure(proxy) {
        proxy.on("error", (_error, _req, res) => {
          const response = res as ServerResponse<IncomingMessage>;
          if (typeof response.writeHead !== "function" || response.headersSent) return;
          response.writeHead(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "retry-after": "5" });
          response.end(JSON.stringify({ error: { code: "unavailable", message: `The local API is not answering at ${target}. Start it with "npm run dev" in api/.`, retryAfter: 5 } }));
        });
      },
    },
  };
}

export default defineConfig(({ mode }) => {
  // Same sources and the same priority Vite uses for `import.meta.env`: the shell first, then `.env*`.
  const env = loadEnv(mode, webDir, "");
  const fullMode = (env.VITE_APP_MODE ?? "").toLowerCase() === "full";

  /**
   * The build number sent as `X-Client-Version`: `CLIENT_VERSION` when the deploy names one,
   * otherwise the minutes since 1970, so a later build always carries a larger number.
   */
  const named = env.CLIENT_VERSION ?? "";
  const clientVersion = /^\d{1,9}$/.test(named) ? Number(named) : Math.floor(Date.now() / 60_000);

  const proxy = apiProxy(env.API_PROXY_TARGET || DEFAULT_API_TARGET);
  const staffDirs = [path.join(webDir, "src/staff") + path.sep, path.join(webDir, "src/admin") + path.sep];
  /** The same two folders as Vite spells a chunk's original file name: relative to `web/`, forward slashes. */
  const staffSources = ["src/staff/", "src/admin/"];

  return {
    plugins: [
      react(),
      devWhere(),
      ...(fullMode ? [versionFile(clientVersion, "full")] : []),
      VitePWA({
        registerType: "autoUpdate",
        // the manifest icons are not pushed into the precache by themselves: the ones the phone needs are in includeAssets
        includeManifestIcons: false,
        includeAssets: ["favicon.png", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png", "icons/icon-180.png"],
        manifest: {
          name: "Libertario",
          short_name: "Libertario",
          description: "La casa Libertario: puntos, tazas y la carta.",
          lang: "es",
          start_url: "/",
          scope: "/",
          display: "standalone",
          orientation: "portrait",
          background_color: "#122136",
          theme_color: "#122136",
          icons: [
            { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
            { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
            { src: "/icons/icon-1024.png", sizes: "1024x1024", type: "image/png" },
            {
              src: "/icons/maskable-512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "maskable",
            },
          ],
        },
        workbox: {
          globPatterns: ["**/*.{js,css,html,png,jpg,woff2,webmanifest}", "chile/brujula-azul*.webp"],
          // the sharper copies and the clips load on demand, not at install;
          // the menu's photographs (a few hundred) are kept as they are seen, not downloaded up front;
          // the staff pages are fetched when a staff member opens them, never stored on a guest's phone
          globIgnores: ["**/*@2x.jpg", "**/video/*", "**/products/*", "**/assets/staff-*", "**/menu/**", "**/chile/img/**", "**/chile/pages/**", "icons/icon-1024.png"],
          navigateFallback: "/index.html",
          // The worker never answers an API path with the app shell, and nothing under /api is ever cached:
          // the runtime caches below only take images and fonts by their own paths, and the precache only
          // holds the files listed above.
          navigateFallbackDenylist: [/^\/api\//],
          cleanupOutdatedCaches: true,
          // Everything the guest sees of the menu is kept once seen: the second visit opens offline, the first downloads only what it shows.
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname.startsWith("/menu/"),
              handler: "CacheFirst",
              options: { cacheName: "menu-photos-v2", expiration: { maxEntries: 600, maxAgeSeconds: 60 * 60 * 24 * 90 } },
            },
            {
              urlPattern: ({ url }) => url.pathname.startsWith("/chile/"),
              handler: "CacheFirst",
              options: { cacheName: "chile-print-v1", expiration: { maxEntries: 200, maxAgeSeconds: 60 * 60 * 24 * 90 } },
            },
            {
              urlPattern: ({ url }) => url.pathname.startsWith("/products/") || url.pathname.startsWith("/brand/") || url.pathname.startsWith("/video/"),
              handler: "CacheFirst",
              options: { cacheName: "house-images-v1", expiration: { maxEntries: 120, maxAgeSeconds: 60 * 60 * 24 * 90 } },
            },
            {
              urlPattern: ({ request }) => request.destination === "font",
              handler: "CacheFirst",
              options: { cacheName: "fonts-v1", expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 } },
            },
          ],
        },
        devOptions: { enabled: false },
      }),
    ],
    define: {
      // The shared program module reads `process.env.EXPO_PUBLIC_ODOO_URL` (Expo style).
      "process.env.EXPO_PUBLIC_ODOO_URL": JSON.stringify(process.env.EXPO_PUBLIC_ODOO_URL ?? ""),
      __CLIENT_VERSION__: JSON.stringify(clientVersion),
      // A literal, so the menu-only build drops the account, the staff pages and the API client.
      __APP_FULL__: JSON.stringify(fullMode),
    },
    resolve: {
      alias: { "@": root },
    },
    esbuild: { tsconfigRaw: TSCONFIG_RAW },
    optimizeDeps: {
      esbuildOptions: { tsconfigRaw: TSCONFIG_RAW },
    },
    server: {
      fs: { allow: [root] },
      proxy,
    },
    preview: { proxy },
    build: {
      target: "es2022",
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        output: {
          // A fixed prefix for everything that belongs to /barra and /admin, so the service worker can leave it out.
          chunkFileNames: (chunk) =>
            chunk.moduleIds.some((id) => staffDirs.some((dir) => id.startsWith(dir))) ? "assets/staff-[name]-[hash].js" : "assets/[name]-[hash].js",
          // The CSS of a staff chunk too: Vite names it after the chunk (`entry`, `gate`) and gives the
          // chunk's own module, relative to `web/`, as its original file name.
          assetFileNames: (asset) =>
            asset.names.some((name) => name.endsWith(".css")) && asset.originalFileNames.some((file) => staffSources.some((dir) => file.startsWith(dir)))
              ? "assets/staff-[name]-[hash][extname]"
              : "assets/[name]-[hash][extname]",
        },
      },
    },
  };
});
