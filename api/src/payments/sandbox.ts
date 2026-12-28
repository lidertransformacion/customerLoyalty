import { randomUUID } from "node:crypto";

import type { PseBankView } from "@/src/contract/api";

import type { CheckoutStart, PaymentProvider, ProviderStatusResult, ProviderTopup } from "./types";

/**
 * The development provider: no money, no network. Starting a top-up (PSE or card) sends the
 * member to the app's own page `/home/recargar/sandbox?topup=<id>`, where they choose what "the
 * bank" answers (`POST /me/wallet/topups/:id/sandbox`); an order payment (schema 18) names its own
 * page in `sandboxPage` (`POST /me/orders/:id/pay/sandbox`). The decision is kept in memory and read
 * back by `fetchStatus`, the same path a real provider's poll takes. It sends no webhooks.
 *
 * Refused at boot when NODE_ENV is production (`env.ts`).
 */

/** A handful of real Colombian banks, with their ACH codes. Only names; nothing is called. */
const BANKS: readonly PseBankView[] = [
  { code: "1007", name: "Bancolombia" },
  { code: "1001", name: "Banco de Bogotá" },
  { code: "1051", name: "Davivienda" },
  { code: "1013", name: "BBVA Colombia" },
  { code: "1023", name: "Banco de Occidente" },
  { code: "1002", name: "Banco Popular" },
  { code: "1052", name: "Banco AV Villas" },
  { code: "1032", name: "Banco Caja Social" },
  { code: "1019", name: "Scotiabank Colpatria" },
  { code: "1507", name: "Nequi" },
];

export const SANDBOX_PROVIDER = "sandbox";

/** The app page the sandbox sends the member to (the web builds it). */
export function sandboxPagePath(topupId: string): string {
  return `/home/recargar/sandbox?topup=${encodeURIComponent(topupId)}`;
}

export type SandboxProvider = PaymentProvider & {
  readonly name: typeof SANDBOX_PROVIDER;
  /** What the member chose on the sandbox page. */
  decide(providerRef: string, outcome: "approved" | "declined"): void;
};

export function createSandboxProvider(): SandboxProvider {
  const decisions = new Map<string, { amountCop: number | undefined; outcome: "approved" | "declined" | null }>();

  const start = (topup: ProviderTopup): CheckoutStart => {
    const providerRef = `sbx_${randomUUID()}`;
    decisions.set(providerRef, { amountCop: topup.amountCop, outcome: null });
    return { providerRef, redirectUrl: topup.sandboxPage ?? sandboxPagePath(topup.id) };
  };

  return {
    name: SANDBOX_PROVIDER,
    methods: ["pse", "card"],
    listPseBanks: async () => BANKS.map((bank) => ({ ...bank })),
    createPse: async ({ topup }) => start(topup),
    createCardCheckout: async ({ topup }) => start(topup),
    fetchStatus: async ({ providerRef }): Promise<ProviderStatusResult> => {
      const decision = providerRef ? decisions.get(providerRef) : undefined;
      // after a restart the memory is empty: still pending until the member decides again
      if (!decision || decision.outcome === null) return { status: "pending", raw: { sandbox: true } };
      return {
        status: decision.outcome,
        ...(decision.amountCop !== undefined ? { amountCop: decision.amountCop } : {}),
        raw: { sandbox: true, outcome: decision.outcome },
      };
    },
    verifyWebhook: () => null,
    decide: (providerRef, outcome) => {
      const known = decisions.get(providerRef);
      decisions.set(providerRef, { amountCop: known?.amountCop, outcome });
    },
  };
}

export function isSandboxProvider(provider: PaymentProvider | null): provider is SandboxProvider {
  return provider !== null && provider.name === SANDBOX_PROVIDER && typeof (provider as Partial<SandboxProvider>).decide === "function";
}
