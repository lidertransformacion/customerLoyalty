/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  readonly VITE_APP_MODE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/**
 * Build-time constants written by `vite.config.ts` (`define`). They do not exist under Vitest,
 * so code that a test can reach reads them behind `typeof … !== "undefined"`.
 */

/** The build number of this bundle: an integer that only grows. See `src/core/client-version.ts`. */
declare const __CLIENT_VERSION__: number;

/**
 * True in the `full` build, false in the menu-only build. A literal, so the bundler drops the
 * other branch: the menu build carries no API client, no staff and no admin code.
 * Same rule as `src/core/mode.ts` (`VITE_APP_MODE=full`).
 */
declare const __APP_FULL__: boolean;
