import type { PayerDocumentType, PseBankView, PsePersonType, TopupMethod } from "@/src/contract/api";

/**
 * The seam between the wallet and a payment gateway. Everything the wallet module knows about a
 * provider is this interface; a gateway is one file beside this one (`sandbox.ts`, `wompi.ts`)
 * and one branch in `index.ts`. See `README.md` in this folder.
 *
 * Rules every provider keeps:
 *   - No card data ever reaches this server: cards are typed on the provider's own page.
 *   - The payer's document number and email are passed through to the provider and never stored,
 *     never logged and never returned.
 *   - Statuses are normalised to `ProviderStatus`; the wallet decides what to do with them.
 *   - A provider never touches the database: it answers, the wallet settles.
 */

/** A provider's answer, normalised. `expired` is ours too (the server gives up waiting). */
export type ProviderStatus = "pending" | "approved" | "declined" | "expired" | "error";

/**
 * What a provider is told about the payment. Pesos, whole. Named after the top-up it was written
 * for; since schema 18 an order paid from the phone goes through the same seam (`P-` reference).
 */
export type ProviderTopup = {
  id: string;
  /** Our short reference (`R-8F2K9Q` for a top-up, `P-8F2K9Q` for an order): the provider's `reference`, unique per payment. */
  reference: string;
  amountCop: number;
  /**
   * Schema 18: the app's own page the sandbox sends the member to, when it is not the wallet's
   * (`/pedidos/:id/pago/sandbox?payment=…`). Only the sandbox reads it; a real provider ignores it.
   */
  sandboxPage?: string;
};

/** PSE: who pays and from which bank. Passed through, never stored. */
export type PsePayer = {
  bankCode: string;
  personType: PsePersonType;
  documentType: PayerDocumentType;
  documentNumber: string;
  email: string;
  /** The member's name as the account has it, for providers that ask for it. */
  fullName: string | null;
};

/** Where the member goes next. `providerRef` is null when the provider names the payment only once it is paid (a hosted checkout). */
export type CheckoutStart = { providerRef: string | null; redirectUrl: string };

export type ProviderStatusResult = {
  status: ProviderStatus;
  /** The provider's id of the transaction, when the answer revealed it. */
  providerRef?: string | null;
  /** What the provider says was charged, in whole pesos. Checked against the top-up before any credit. */
  amountCop?: number;
  /** The provider's answer as it came; the wallet scrubs it before storing it. */
  raw?: unknown;
};

/** A webhook whose signature checked. `status` null: an event the wallet does not act on. */
export type WebhookNotice = {
  providerRef: string | null;
  reference: string | null;
  status: ProviderStatus | null;
  amountCop?: number;
  raw: unknown;
};

export type RequestHeaders = Record<string, string | string[] | undefined>;

export interface PaymentProvider {
  /** Lower case, `^[a-z][a-z0-9_]{1,31}$`: stored on every top-up and in the webhook URL. */
  readonly name: string;
  readonly methods: readonly TopupMethod[];
  listPseBanks(): Promise<PseBankView[]>;
  createPse(input: { topup: ProviderTopup; payer: PsePayer; returnUrl: string }): Promise<CheckoutStart>;
  createCardCheckout(input: { topup: ProviderTopup; returnUrl: string; customerEmail?: string }): Promise<CheckoutStart>;
  /** The status now. `providerRef` null: look it up by our reference. */
  fetchStatus(input: { providerRef: string | null; reference: string }): Promise<ProviderStatusResult>;
  /** Null when the signature does not check: the caller answers 401 and changes nothing. */
  verifyWebhook(headers: RequestHeaders, rawBody: string): WebhookNotice | null;
}

/** A provider call that failed (network, timeout, a refusal). The message never holds keys or personal data. */
export class PaymentProviderError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PaymentProviderError";
  }
}
