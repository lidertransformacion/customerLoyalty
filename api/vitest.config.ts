import { fileURLToPath, URL } from "node:url";

import { defineConfig } from "vitest/config";

/**
 * Same `@` alias as tsconfig.json and build.mjs: the repository root, so the API imports the
 * program rules and the contract the browser uses.
 *
 * Unit tests live beside the code (`src/**`), integration tests in `test/`. Integration tests
 * need the Compose database (`docker compose up -d db` at the repository root): each test file
 * creates its own database from the migrations and drops it at the end.
 */
const root = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  resolve: {
    alias: { "@": root.replace(/\/$/, "") },
  },
  // The shared files under ../src sit below the repository's root tsconfig, which extends
  // `expo/tsconfig.base`. Without this, esbuild looks that file up for them and every test
  // fails in a checkout where only `cd api && npm ci` was run. Nothing esbuild needs comes
  // from a tsconfig here; types are checked by `tsc`.
  esbuild: { tsconfigRaw: "{}" },
  test: {
    environment: "node",
    // Every test file opens its own database with a pool of five. PostgreSQL allows 100
    // connections, and several tracks run this suite at the same time on one machine.
    pool: "forks",
    poolOptions: { forks: { maxForks: 4 } },
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    globalSetup: ["test/helpers/global-setup.ts"],
    setupFiles: ["test/helpers/setup.ts"],
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
