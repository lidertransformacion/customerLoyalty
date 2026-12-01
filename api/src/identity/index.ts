import type { Env } from "../env";
import { createDiditProvider } from "./didit";
import { createSandboxIdentityProvider } from "./sandbox";
import type { IdentityProvider } from "./types";

export * from "./types";
export { createSandboxIdentityProvider, isSandboxIdentityProvider, sandboxIdentityPagePath, SANDBOX_IDENTITY_PROVIDER } from "./sandbox";
export { createDiditProvider, DIDIT_DEFAULT_BASE_URL, DIDIT_PROVIDER } from "./didit";

/**
 * The provider this process runs, from `IDENTITY_PROVIDER` (validated in `env.ts`):
 *   ""       none: `GET /me/identity` says `enabled: false` and starting a check is `403 feature_off`
 *   sandbox  development only (refused in production): no images, the member decides
 *   didit    Didit, with the DIDIT_* values
 * A new provider is one more branch here; see README.md.
 */
export function createIdentityProvider(env: Env): IdentityProvider | null {
  const config = env.identity;
  if (config === null) return null;
  switch (config.provider) {
    case "sandbox":
      return createSandboxIdentityProvider();
    case "didit":
      return createDiditProvider(config.didit);
  }
}
