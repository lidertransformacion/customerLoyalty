import { createHash, timingSafeEqual } from "node:crypto";

import type { PseBankView } from "@/src/contract/api";

import {
  PaymentProviderError,
  type CheckoutStart,
  type PaymentProvider,
  type ProviderStatus,
  type ProviderStatusResult,
  type ProviderTopup,
  type PsePayer,
  type RequestHeaders,
  type WebhookNotice,
} from "./types";

/**
 * Wompi (Bancolombia), built from its public documentation (docs.wompi.co/docs/colombia, read
 * 2026-12-01): «Ambientes y llaves», «Métodos de pago» (PSE), «Widget & Checkout Web»,
 * «Tokens de aceptación», «Eventos», «Datos de prueba en Sandbox».
 *
 *   PSE   GET /pse/financial_institutions (public key) lists the banks. GET /merchants/info
 *         (header `x-merchant-public-key`) gives the two acceptance tokens. POST /transactions
 *         (private key) with `payment_method.type = "PSE"` starts it; then GET /transactions/{id}
 *         is polled briefly until `payment_method.extra.async_payment_url` appears: that is where
 *         the member goes (their bank).
 *   Card  Wompi's Web Checkout (https://checkout.wompi.co/p/): the card is typed only there.
 *         `signature:integrity` = SHA256(reference + amount_in_cents + currency + integrity secret).
 *         The transaction id is only known once paid, so the status is looked up by reference
 *         (GET /transactions?reference=…, private key) or arrives by webhook.
 *   Events `transaction.updated`: checksum = SHA256(values of `signature.properties` read from
 *         `data`, in order + `timestamp` + events secret), also sent as `X-Event-Checksum`.
 *         Wompi retries a delivery that does not get a 200 (30 min, 3 h, 24 h).
 *
 * Keys never leave this file except in the Authorization header; nothing here logs.
 */

export const WOMPI_PROVIDER = "wompi";

export const WOMPI_BASE_URLS = {
  sandbox: "https://sandbox.wompi.co/v1",
  production: "https://production.wompi.co/v1",
} as const;

export const WOMPI_CHECKOUT_URL = "https://checkout.wompi.co/p/";

export type WompiEnvironment = keyof typeof WOMPI_BASE_URLS;

export type WompiConfig = {
  environment: WompiEnvironment;
  publicKey: string;
  privateKey: string;
  eventsSecret: string;
  integritySecret: string;
};

export type WompiOptions = {
  fetch?: typeof fetch;
  /** Per request. Default 10 s. */
  timeoutMs?: number;
  /** How many times to look for the PSE bank URL after creating the transaction, and how far apart. */
  asyncUrlAttempts?: number;
  asyncUrlDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

const CURRENCY = "COP";

/** Wompi's status words, normalised. VOIDED (cards only) is an annulled payment: no money. */
export function mapWompiStatus(status: unknown): ProviderStatus {
  switch (status) {
    case "APPROVED":
      return "approved";
    case "DECLINED":
    case "VOIDED":
      return "declined";
    case "ERROR":
      return "error";
    default:
      return "pending";
  }
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** `signature:integrity` of the Web Checkout: reference, amount in cents, currency, secret. */
export function integritySignature(reference: string, amountInCents: number, currency: string, integritySecret: string): string {
  return sha256Hex(`${reference}${amountInCents}${currency}${integritySecret}`);
}

function readPath(source: unknown, path: string): unknown {
  let value: unknown = source;
  for (const part of path.split(".")) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/** The event checksum: the `data` values named by `properties`, in order, then the timestamp, then the secret. */
export function eventChecksum(data: unknown, properties: readonly string[], timestamp: number | string, eventsSecret: string): string {
  const values = properties.map((property) => {
    const value = readPath(data, property);
    return value === undefined || value === null ? "" : String(value);
  });
  return sha256Hex(`${values.join("")}${timestamp}${eventsSecret}`);
}

function sameHex(a: string, b: string): boolean {
  const left = Buffer.from(a.toLowerCase(), "utf8");
  const right = Buffer.from(b.toLowerCase(), "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Whole pesos from cents; a fraction or another currency is not a payment we can credit. */
function pesosOf(amountInCents: unknown, currency: unknown): number | undefined {
  if (typeof amountInCents !== "number" || !Number.isInteger(amountInCents)) return undefined;
  if (currency !== undefined && currency !== CURRENCY) return -1;
  return amountInCents % 100 === 0 ? amountInCents / 100 : -1;
}

type WompiTransaction = {
  id?: string;
  status?: string;
  reference?: string;
  amount_in_cents?: number;
  currency?: string;
  payment_method?: { extra?: { async_payment_url?: string } };
};

function header(headers: RequestHeaders, name: string): string | undefined {
  const value = headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

export function createWompiProvider(config: WompiConfig, options: WompiOptions = {}): PaymentProvider {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const attempts = options.asyncUrlAttempts ?? 8;
  const delayMs = options.asyncUrlDelayMs ?? 750;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const baseUrl = WOMPI_BASE_URLS[config.environment];

  const call = async <T>(method: "GET" | "POST", path: string, auth: "public" | "private" | null, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> => {
    const headers: Record<string, string> = { accept: "application/json", ...extraHeaders };
    if (auth) headers.authorization = `Bearer ${auth === "public" ? config.publicKey : config.privateKey}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new PaymentProviderError(`Wompi ${method} ${path.split("?")[0]} did not answer`, { cause: error instanceof Error ? error.name : undefined });
    }
    const text = await response.text();
    if (!response.ok) {
      // the status only: Wompi's error body can echo what was sent (the payer's document)
      throw new PaymentProviderError(`Wompi ${method} ${path.split("?")[0]} answered ${response.status}`);
    }
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new PaymentProviderError(`Wompi ${method} ${path.split("?")[0]} answered something that is not JSON`);
    }
  };

  const transaction = async (id: string): Promise<WompiTransaction> => {
    const answer = await call<{ data?: WompiTransaction }>("GET", `/transactions/${encodeURIComponent(id)}`, "private");
    return answer.data ?? {};
  };

  const resultOf = (tx: WompiTransaction): ProviderStatusResult => {
    const amountCop = pesosOf(tx.amount_in_cents, tx.currency);
    return {
      status: mapWompiStatus(tx.status),
      providerRef: typeof tx.id === "string" ? tx.id : null,
      ...(amountCop !== undefined ? { amountCop } : {}),
      raw: tx,
    };
  };

  const acceptanceTokens = async (): Promise<{ acceptance: string; personalData: string }> => {
    const answer = await call<{
      data?: { presigned_acceptance?: { acceptance_token?: string }; presigned_personal_data_auth?: { acceptance_token?: string } };
    }>("GET", "/merchants/info", null, undefined, { "x-merchant-public-key": config.publicKey });
    const acceptance = answer.data?.presigned_acceptance?.acceptance_token;
    const personalData = answer.data?.presigned_personal_data_auth?.acceptance_token;
    if (!acceptance || !personalData) throw new PaymentProviderError("Wompi gave no acceptance tokens");
    return { acceptance, personalData };
  };

  const createPse = async ({ topup, payer, returnUrl }: { topup: ProviderTopup; payer: PsePayer; returnUrl: string }): Promise<CheckoutStart> => {
    const tokens = await acceptanceTokens();
    const created = await call<{ data?: WompiTransaction }>("POST", "/transactions", "private", {
      acceptance_token: tokens.acceptance,
      accept_personal_auth: tokens.personalData,
      amount_in_cents: topup.amountCop * 100,
      currency: CURRENCY,
      customer_email: payer.email,
      reference: topup.reference,
      redirect_url: returnUrl,
      payment_method: {
        type: "PSE",
        user_type: payer.personType === "juridica" ? 1 : 0,
        user_legal_id_type: payer.documentType,
        user_legal_id: payer.documentNumber,
        financial_institution_code: payer.bankCode,
        // the docs give 64 at most, some examples 30: stay under both
        payment_description: `Recarga Libertario ${topup.reference}`.slice(0, 30),
      },
      ...(payer.fullName ? { customer_data: { full_name: payer.fullName.slice(0, 80) } } : {}),
    });
    const id = created.data?.id;
    if (typeof id !== "string" || id === "") throw new PaymentProviderError("Wompi created no transaction id");
    // the bank URL appears a moment after the transaction is created
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await sleep(delayMs);
      const tx = await transaction(id);
      const url = tx.payment_method?.extra?.async_payment_url;
      if (typeof url === "string" && /^https:\/\//.test(url)) return { providerRef: id, redirectUrl: url };
      // already decided without a bank page (it happens in Wompi's sandbox): back to our page, whose poll settles it
      if (mapWompiStatus(tx.status) !== "pending") return { providerRef: id, redirectUrl: returnUrl };
    }
    throw new PaymentProviderError("Wompi did not give the PSE bank URL in time");
  };

  const createCardCheckout = async ({ topup, returnUrl, customerEmail }: { topup: ProviderTopup; returnUrl: string; customerEmail?: string }): Promise<CheckoutStart> => {
    const amountInCents = topup.amountCop * 100;
    const query = new URLSearchParams({
      "public-key": config.publicKey,
      currency: CURRENCY,
      "amount-in-cents": String(amountInCents),
      reference: topup.reference,
      "signature:integrity": integritySignature(topup.reference, amountInCents, CURRENCY, config.integritySecret),
      "redirect-url": returnUrl,
    });
    if (customerEmail) query.set("customer-data:email", customerEmail);
    return { providerRef: null, redirectUrl: `${WOMPI_CHECKOUT_URL}?${query.toString()}` };
  };

  const fetchStatus = async ({ providerRef, reference }: { providerRef: string | null; reference: string }): Promise<ProviderStatusResult> => {
    if (providerRef) return resultOf(await transaction(providerRef));
    const answer = await call<{ data?: WompiTransaction[] }>("GET", `/transactions?reference=${encodeURIComponent(reference)}`, "private");
    const found = (answer.data ?? []).filter((tx) => tx.reference === reference);
    // nobody has paid on the checkout page yet
    if (found.length === 0) return { status: "pending", raw: { transactions: 0 } };
    const approved = found.find((tx) => tx.status === "APPROVED");
    const pending = found.find((tx) => mapWompiStatus(tx.status) === "pending");
    // the card page lets the member try again after a decline: a later attempt may still be on its way
    return resultOf(approved ?? pending ?? found[found.length - 1]!);
  };

  const verifyWebhook = (headers: RequestHeaders, rawBody: string): WebhookNotice | null => {
    let event: {
      event?: unknown;
      data?: { transaction?: WompiTransaction };
      signature?: { properties?: unknown; checksum?: unknown };
      timestamp?: unknown;
    };
    try {
      event = JSON.parse(rawBody) as typeof event;
    } catch {
      return null;
    }
    if (!event || typeof event !== "object") return null;
    const properties = event.signature?.properties;
    const timestamp = event.timestamp;
    const given = typeof event.signature?.checksum === "string" ? event.signature.checksum : header(headers, "x-event-checksum");
    if (!Array.isArray(properties) || !properties.every((item) => typeof item === "string") || properties.length === 0) return null;
    if ((typeof timestamp !== "number" && typeof timestamp !== "string") || typeof given !== "string" || !/^[0-9a-fA-F]{64}$/.test(given)) return null;
    if (!sameHex(eventChecksum(event.data, properties as string[], timestamp, config.eventsSecret), given)) return null;
    // the header, when present, must say the same
    const fromHeader = header(headers, "x-event-checksum");
    if (fromHeader !== undefined && !sameHex(fromHeader, given)) return null;

    const tx = event.event === "transaction.updated" ? event.data?.transaction : undefined;
    if (!tx) return { providerRef: null, reference: null, status: null, raw: event };
    const amountCop = pesosOf(tx.amount_in_cents, tx.currency);
    return {
      providerRef: typeof tx.id === "string" ? tx.id : null,
      reference: typeof tx.reference === "string" ? tx.reference : null,
      status: mapWompiStatus(tx.status),
      ...(amountCop !== undefined ? { amountCop } : {}),
      raw: event,
    };
  };

  return {
    name: WOMPI_PROVIDER,
    methods: ["pse", "card"],
    listPseBanks: async () => {
      const answer = await call<{ data?: { financial_institution_code?: unknown; financial_institution_name?: unknown }[] }>("GET", "/pse/financial_institutions", "public");
      return (answer.data ?? [])
        .map((bank) => ({ code: String(bank.financial_institution_code ?? ""), name: String(bank.financial_institution_name ?? "").trim() }))
        // "0" is the list's own placeholder ("A continuación seleccione su banco")
        .filter((bank): bank is PseBankView => /^[A-Za-z0-9_-]{1,20}$/.test(bank.code) && bank.code !== "0" && bank.name.length > 0)
        .map((bank) => ({ code: bank.code, name: bank.name.slice(0, 120) }));
    },
    createPse,
    createCardCheckout,
    fetchStatus,
    verifyWebhook,
  };
}
