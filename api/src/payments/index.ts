import type { Env } from "../env";
import { createSandboxProvider } from "./sandbox";
import type { PaymentProvider } from "./types";
import { createWompiProvider } from "./wompi";

export * from "./types";
export { createSandboxProvider, isSandboxProvider, sandboxPagePath, SANDBOX_PROVIDER } from "./sandbox";
export { createWompiProvider, WOMPI_PROVIDER } from "./wompi";
export { scrubPayload } from "./scrub";

/**
 * The provider this process runs, from `PAYMENTS_PROVIDER` (validated in `env.ts`):
 *   ""       none: `topupsEnabled` is false and starting a top-up answers `403 feature_off`
 *   sandbox  development only (refused in production): no money, the member decides
 *   wompi    Wompi, with the WOMPI_* keys
 * A new gateway is one more branch here; see README.md.
 */
export function createPaymentProvider(env: Env): PaymentProvider | null {
  const config = env.payments;
  if (config === null) return null;
  switch (config.provider) {
    case "sandbox":
      return createSandboxProvider();
    case "wompi":
      return createWompiProvider(config.wompi);
  }
}
