// Bundles the API into two self-contained files, so the container image needs no node_modules:
//   dist/server.cjs    the process the task runs
//   dist/migrate.cjs   the one-off migration task
// CommonJS on purpose: fastify, pg and pino are CommonJS, and bundling them into an ES module
// needs shims that fail at run time, not at build time. The local seed is not built: it does not
// belong in the production image.
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));

await rm(new URL("./dist", import.meta.url), { recursive: true, force: true });

const result = await build({
  entryPoints: { server: "src/server.ts", migrate: "src/db/migrate.ts" },
  outdir: "dist",
  outExtension: { ".js": ".cjs" },
  bundle: true,
  platform: "node",
  target: "node26",
  format: "cjs",
  sourcemap: true,
  legalComments: "none",
  // the same alias as tsconfig.json and vitest.config.ts: the repository root
  alias: { "@": root.replace(/\/$/, "") },
  // This tsconfig for every file, including the shared ones under ../src: otherwise esbuild
  // picks the repository's root tsconfig for them, which extends `expo/tsconfig.base`, and the
  // bundle's compile options would depend on whether the Expo dependencies are installed.
  tsconfig: "tsconfig.json",
  // optional native and edge drivers of pg; never installed, never loaded
  external: ["pg-native", "pg-cloudflare"],
  logLevel: "info",
  metafile: true,
});

const bytes = Object.values(result.metafile.outputs).reduce((sum, output) => sum + output.bytes, 0);
console.log(`built ${Object.keys(result.metafile.outputs).length} files, ${(bytes / 1024).toFixed(0)} KiB`);
