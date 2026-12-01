import { describe, expect, it } from "vitest";

import { loadEnv } from "../env";
import { scrubPayload } from "./scrub";
import { createWompiProvider, eventChecksum, integritySignature, mapWompiStatus, sha256Hex, type WompiConfig } from "./wompi";

/**
 * The Wompi adapter against a stubbed `fetch`: no test reaches Wompi. The two hash vectors are
 * the worked examples of Wompi's own documentation («Eventos» and «Widget & Checkout Web»).
 */

const CONFIG: WompiConfig = {
  environment: "sandbox",
  publicKey: "pub_test_PUBLICKEY000000000",
  privateKey: "prv_test_PRIVATEKEY00000000",
  eventsSecret: "test_events_SECRET0000000000",
  integritySecret: "test_integrity_SECRET0000000",
};

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

function stubFetch(answer: (call: Call) => { status?: number; body: unknown }): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const { status = 200, body } = answer(call);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: fake, calls };
}

function signedEvent(transaction: Record<string, unknown>, secret = CONFIG.eventsSecret, timestamp = 1_764_600_000) {
  const properties = ["transaction.id", "transaction.status", "transaction.amount_in_cents"];
  const data = { transaction };
  return { event: "transaction.updated", data, environment: "test", signature: { properties, checksum: eventChecksum(data, properties, timestamp, secret) }, timestamp, sent_at: "2026-12-01T15:00:00.000Z" };
}

describe("Wompi's own worked examples", () => {
  it("the event checksum of «Eventos»: the concatenation of its step 3", () => {
    const data = { transaction: { id: "1234-1610641025-49201", status: "APPROVED", amount_in_cents: 4490000 } };
    const checksum = eventChecksum(data, ["transaction.id", "transaction.status", "transaction.amount_in_cents"], 1530291411, "prod_events_OcHnIzeBl5socpwByQ4hA52Em3USQ93Z");
    // The page's step 3 string, character for character (read 2026-12-01). The hash it prints in
    // step 4 (3476DDA5…) does not come out of that string with SHA-256; the string is what the
    // algorithm says, so the string is what is tested. Confirm with a real sandbox event.
    expect(checksum).toBe(sha256Hex("1234-1610641025-49201APPROVED44900001530291411prod_events_OcHnIzeBl5socpwByQ4hA52Em3USQ93Z"));
    expect(checksum.toUpperCase()).toBe("5A18EC5E8FDB7DF463E9F94774CBA8F583BA21BD04A09CEFF2EA68A4BC0AEFBE");
  });

  it("the integrity signature of the Web Checkout", () => {
    expect(integritySignature("sk8-438k4-xmxm392-sn2m", 2490000, "COP", "prod_integrity_Z5mMke9x0k8gpErbDqwrJXMqsI6SFli6")).toBe(
      "37c8407747e595535433ef8f6a811d853cd943046624a0ec04662b17bbf33bf5",
    );
    expect(sha256Hex("sk8-438k4-xmxm392-sn2m2490000COPprod_integrity_Z5mMke9x0k8gpErbDqwrJXMqsI6SFli6")).toBe("37c8407747e595535433ef8f6a811d853cd943046624a0ec04662b17bbf33bf5");
  });
});

describe("statuses", () => {
  it("map to the wallet's, VOIDED as declined and anything unknown as still pending", () => {
    expect(["APPROVED", "DECLINED", "VOIDED", "ERROR", "PENDING", "SOMETHING", undefined].map(mapWompiStatus)).toEqual([
      "approved",
      "declined",
      "declined",
      "error",
      "pending",
      "pending",
      "pending",
    ]);
  });
});

describe("webhook verification", () => {
  const wompi = createWompiProvider(CONFIG, { fetch: stubFetch(() => ({ body: {} })).fetch });
  const tx = { id: "15113-1764600000-12345", status: "APPROVED", amount_in_cents: 5_000_000, currency: "COP", reference: "R-8F2K9Q", customer_email: "laura@example.com" };

  it("a good checksum gives the notice, in pesos", () => {
    const body = JSON.stringify(signedEvent(tx));
    expect(wompi.verifyWebhook({}, body)).toMatchObject({ providerRef: tx.id, reference: "R-8F2K9Q", status: "approved", amountCop: 50_000 });
    // the header carries the same checksum: accepted too
    const event = signedEvent(tx);
    expect(wompi.verifyWebhook({ "x-event-checksum": event.signature.checksum.toUpperCase() }, JSON.stringify(event))).not.toBeNull();
  });

  it("a wrong secret, a changed amount or status, a header that disagrees, or no JSON: null", () => {
    expect(wompi.verifyWebhook({}, JSON.stringify(signedEvent(tx, "test_events_SOMEBODYELSE0000")))).toBeNull();
    const tampered = signedEvent(tx);
    tampered.data.transaction = { ...tx, amount_in_cents: 99_900_000 };
    expect(wompi.verifyWebhook({}, JSON.stringify(tampered))).toBeNull();
    const declinedToApproved = signedEvent({ ...tx, status: "DECLINED" });
    declinedToApproved.data.transaction = { ...tx, status: "APPROVED" };
    expect(wompi.verifyWebhook({}, JSON.stringify(declinedToApproved))).toBeNull();
    expect(wompi.verifyWebhook({ "x-event-checksum": "a".repeat(64) }, JSON.stringify(signedEvent(tx)))).toBeNull();
    expect(wompi.verifyWebhook({}, "not json")).toBeNull();
    expect(wompi.verifyWebhook({}, JSON.stringify({ ...signedEvent(tx), signature: { properties: [], checksum: "x" } }))).toBeNull();
  });

  it("a checksum only in the header is read from there", () => {
    const event = signedEvent(tx);
    const { checksum } = event.signature;
    const withoutBodyChecksum = { ...event, signature: { properties: event.signature.properties } };
    expect(wompi.verifyWebhook({ "x-event-checksum": checksum }, JSON.stringify(withoutBodyChecksum))).toMatchObject({ status: "approved" });
  });

  it("another event, signed, is read but asks for nothing", () => {
    const properties = ["nequi_token.id"];
    const data = { nequi_token: { id: "nequi_test_1" } };
    const event = { event: "nequi_token.updated", data, signature: { properties, checksum: eventChecksum(data, properties, 1, CONFIG.eventsSecret) }, timestamp: 1 };
    expect(wompi.verifyWebhook({}, JSON.stringify(event))).toMatchObject({ status: null, providerRef: null });
  });

  it("a cents amount that is not whole pesos, or another currency, never matches a top-up", () => {
    expect(wompi.verifyWebhook({}, JSON.stringify(signedEvent({ ...tx, amount_in_cents: 5_000_050 })))?.amountCop).toBe(-1);
    expect(wompi.verifyWebhook({}, JSON.stringify(signedEvent({ ...tx, currency: "USD" })))?.amountCop).toBe(-1);
  });
});

describe("PSE", () => {
  it("lists the banks with the public key and drops the placeholder", async () => {
    const stub = stubFetch(() => ({
      body: {
        data: [
          { financial_institution_code: "0", financial_institution_name: "A continuación seleccione su banco" },
          { financial_institution_code: "1", financial_institution_name: "Banco que aprueba" },
          { financial_institution_code: "2", financial_institution_name: "Banco que rechaza" },
        ],
      },
    }));
    const banks = await createWompiProvider(CONFIG, { fetch: stub.fetch }).listPseBanks();
    expect(banks).toEqual([
      { code: "1", name: "Banco que aprueba" },
      { code: "2", name: "Banco que rechaza" },
    ]);
    expect(stub.calls[0]?.url).toBe("https://sandbox.wompi.co/v1/pse/financial_institutions");
    expect(stub.calls[0]?.headers.authorization).toBe(`Bearer ${CONFIG.publicKey}`);
  });

  it("creates the transaction with the private key and both acceptance tokens, then waits for the bank URL", async () => {
    let polls = 0;
    const stub = stubFetch((call) => {
      if (call.url.endsWith("/merchants/info")) {
        return { body: { data: { presigned_acceptance: { acceptance_token: "tok_policy" }, presigned_personal_data_auth: { acceptance_token: "tok_personal" } } } };
      }
      if (call.method === "POST") return { status: 201, body: { data: { id: "15113-1-PSE", status: "PENDING" } } };
      polls += 1;
      return { body: { data: { id: "15113-1-PSE", status: "PENDING", payment_method: { extra: polls < 3 ? {} : { async_payment_url: "https://registro.pse.com.co/redirect?x=1" } } } } };
    });
    const wompi = createWompiProvider(CONFIG, { fetch: stub.fetch, sleep: async () => undefined });
    const start = await wompi.createPse({
      topup: { id: "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e", reference: "R-8F2K9Q", amountCop: 50_000 },
      payer: { bankCode: "1", personType: "natural", documentType: "CC", documentNumber: "1099888777", email: "laura@example.com", fullName: "Laura Gómez" },
      returnUrl: "https://brujula.example/home/recargar/7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e",
    });
    expect(start).toEqual({ providerRef: "15113-1-PSE", redirectUrl: "https://registro.pse.com.co/redirect?x=1" });

    const merchant = stub.calls[0]!;
    expect(merchant.url).toBe("https://sandbox.wompi.co/v1/merchants/info");
    expect(merchant.headers["x-merchant-public-key"]).toBe(CONFIG.publicKey);
    expect(merchant.headers.authorization).toBeUndefined();

    const create = stub.calls[1]!;
    expect(create.method).toBe("POST");
    expect(create.url).toBe("https://sandbox.wompi.co/v1/transactions");
    expect(create.headers.authorization).toBe(`Bearer ${CONFIG.privateKey}`);
    expect(create.body).toEqual({
      acceptance_token: "tok_policy",
      accept_personal_auth: "tok_personal",
      amount_in_cents: 5_000_000,
      currency: "COP",
      customer_email: "laura@example.com",
      reference: "R-8F2K9Q",
      redirect_url: "https://brujula.example/home/recargar/7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e",
      payment_method: {
        type: "PSE",
        user_type: 0,
        user_legal_id_type: "CC",
        user_legal_id: "1099888777",
        financial_institution_code: "1",
        payment_description: "Recarga Libertario R-8F2K9Q",
      },
      customer_data: { full_name: "Laura Gómez" },
    });
    expect(stub.calls.slice(2).map((call) => call.url)).toEqual(Array(3).fill("https://sandbox.wompi.co/v1/transactions/15113-1-PSE"));
  });

  it("gives up after a bounded wait, and a refusal says only its status (never the payer's data)", async () => {
    const slow = stubFetch((call) => {
      if (call.url.endsWith("/merchants/info")) return { body: { data: { presigned_acceptance: { acceptance_token: "a" }, presigned_personal_data_auth: { acceptance_token: "b" } } } };
      if (call.method === "POST") return { body: { data: { id: "x1", status: "PENDING" } } };
      return { body: { data: { id: "x1", status: "PENDING", payment_method: { extra: {} } } } };
    });
    const payer = { bankCode: "1", personType: "juridica" as const, documentType: "NIT" as const, documentNumber: "900123456", email: "pagos@example.com", fullName: null };
    const topup = { id: "t1", reference: "R-22222A", amountCop: 20_000 };
    await expect(createWompiProvider(CONFIG, { fetch: slow.fetch, sleep: async () => undefined, asyncUrlAttempts: 4 }).createPse({ topup, payer, returnUrl: "https://x.example/r" })).rejects.toThrow(
      /did not give the PSE bank URL/,
    );
    expect(slow.calls.filter((call) => call.method === "GET" && call.url.includes("/transactions/"))).toHaveLength(4);
    expect((slow.calls[1]?.body as { payment_method: { user_type: number } }).payment_method.user_type).toBe(1);

    const refused = stubFetch((call) => (call.url.endsWith("/merchants/info") ? { body: { data: { presigned_acceptance: { acceptance_token: "a" }, presigned_personal_data_auth: { acceptance_token: "b" } } } } : { status: 422, body: { error: { messages: { user_legal_id: ["900123456 inválido"] } } } }));
    const error = await createWompiProvider(CONFIG, { fetch: refused.fetch }).createPse({ topup, payer, returnUrl: "https://x.example/r" }).catch((caught: Error) => caught);
    expect(String(error)).toMatch(/answered 422/);
    expect(String(error)).not.toContain("900123456");
  });
});

describe("cards and status lookups", () => {
  it("sends the member to the Web Checkout, signed, with no transaction id yet", async () => {
    const start = await createWompiProvider(CONFIG, { fetch: stubFetch(() => ({ body: {} })).fetch }).createCardCheckout({
      topup: { id: "t1", reference: "R-8F2K9Q", amountCop: 50_000 },
      returnUrl: "https://brujula.example/home/recargar/t1",
    });
    expect(start.providerRef).toBeNull();
    const url = new URL(start.redirectUrl);
    expect(`${url.origin}${url.pathname}`).toBe("https://checkout.wompi.co/p/");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      "public-key": CONFIG.publicKey,
      currency: "COP",
      "amount-in-cents": "5000000",
      reference: "R-8F2K9Q",
      "signature:integrity": sha256Hex(`R-8F2K9Q5000000COP${CONFIG.integritySecret}`),
      "redirect-url": "https://brujula.example/home/recargar/t1",
    });
    // the integrity secret itself never travels
    expect(start.redirectUrl).not.toContain(CONFIG.integritySecret);
    expect(start.redirectUrl).not.toContain(CONFIG.privateKey);
  });

  it("looks a payment up by our reference with the private key: nothing yet is pending, an approval wins over an earlier decline", async () => {
    let answer: unknown[] = [];
    const stub = stubFetch(() => ({ body: { data: answer } }));
    const wompi = createWompiProvider(CONFIG, { fetch: stub.fetch });
    expect(await wompi.fetchStatus({ providerRef: null, reference: "R-8F2K9Q" })).toMatchObject({ status: "pending" });
    expect(stub.calls[0]?.url).toBe("https://sandbox.wompi.co/v1/transactions?reference=R-8F2K9Q");
    expect(stub.calls[0]?.headers.authorization).toBe(`Bearer ${CONFIG.privateKey}`);
    answer = [
      { id: "a", reference: "R-8F2K9Q", status: "DECLINED", amount_in_cents: 5_000_000, currency: "COP" },
      { id: "b", reference: "R-8F2K9Q", status: "APPROVED", amount_in_cents: 5_000_000, currency: "COP" },
    ];
    expect(await wompi.fetchStatus({ providerRef: null, reference: "R-8F2K9Q" })).toMatchObject({ status: "approved", providerRef: "b", amountCop: 50_000 });
  });

  it("by its id once known; a network failure is a PaymentProviderError", async () => {
    const stub = stubFetch(() => ({ body: { data: { id: "x9", status: "DECLINED", amount_in_cents: 2_000_000, currency: "COP" } } }));
    expect(await createWompiProvider(CONFIG, { fetch: stub.fetch }).fetchStatus({ providerRef: "x9", reference: "R-AAAAAA" })).toMatchObject({ status: "declined", amountCop: 20_000 });
    const broken = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(createWompiProvider(CONFIG, { fetch: broken }).fetchStatus({ providerRef: "x9", reference: "R-AAAAAA" })).rejects.toThrow(/did not answer/);
  });
});

describe("what is kept of a notice", () => {
  it("drops emails, documents, names, signatures and URLs; keeps ids, status and amounts", () => {
    const kept = scrubPayload({
      event: "transaction.updated",
      data: {
        transaction: {
          id: "1",
          status: "APPROVED",
          amount_in_cents: 100,
          reference: "R-8F2K9Q",
          customer_email: "laura@example.com",
          customer_data: { full_name: "Laura", phone_number: "573001234567" },
          payment_method: { type: "PSE", user_legal_id: "1099888777", extra: { async_payment_url: "https://bank.example", note: "write to laura@example.com" } },
        },
      },
      signature: { checksum: "abc", properties: [] },
    });
    expect(kept).toEqual({
      event: "transaction.updated",
      data: { transaction: { id: "1", status: "APPROVED", amount_in_cents: 100, reference: "R-8F2K9Q", payment_method: { type: "PSE", extra: { note: "[redacted]" } } } },
    });
  });
});

describe("PAYMENTS_PROVIDER", () => {
  const base = {
    NODE_ENV: "development",
    PUBLIC_ORIGIN: "http://localhost:5173",
    DATABASE_URL: "postgres://u:p@127.0.0.1:5432/x",
    PASSWORD_PEPPER: "test-only-pepper-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    CEDULA_HMAC_KEY: "test-only-cedula-hmac-bbbbbbbbbbbbbbbbbbbbbbbbb",
    COUNTER_TOKEN_KEY: "test-only-counter-token-ccccccccccccccccccccccc",
  };
  const wompiKeys = { WOMPI_PUBLIC_KEY: CONFIG.publicKey, WOMPI_PRIVATE_KEY: CONFIG.privateKey, WOMPI_EVENTS_SECRET: CONFIG.eventsSecret, WOMPI_INTEGRITY_SECRET: CONFIG.integritySecret };

  it("is none by default, sandbox on request, and refuses names it does not know", () => {
    expect(loadEnv(base).payments).toBeNull();
    expect(loadEnv({ ...base, PAYMENTS_PROVIDER: "sandbox" }).payments).toEqual({ provider: "sandbox" });
    expect(() => loadEnv({ ...base, PAYMENTS_PROVIDER: "paypal" })).toThrow(/PAYMENTS_PROVIDER must be empty/);
  });

  it("refuses the sandbox in production", () => {
    expect(() => loadEnv({ ...base, NODE_ENV: "production", PAYMENTS_PROVIDER: "sandbox" })).toThrow(/development only/);
  });

  it("wompi needs its four keys, of the environment it names", () => {
    expect(loadEnv({ ...base, PAYMENTS_PROVIDER: "wompi", ...wompiKeys }).payments).toEqual({ provider: "wompi", wompi: CONFIG });
    expect(() => loadEnv({ ...base, PAYMENTS_PROVIDER: "wompi", ...wompiKeys, WOMPI_PRIVATE_KEY: "" })).toThrow(/WOMPI_PRIVATE_KEY is missing/);
    expect(() => loadEnv({ ...base, PAYMENTS_PROVIDER: "wompi", ...wompiKeys, WOMPI_ENV: "production" })).toThrow(/does not look like a Wompi production key/);
    // production with Wompi's sandbox would credit payments nobody made
    expect(() => loadEnv({ ...base, NODE_ENV: "production", PAYMENTS_PROVIDER: "wompi", ...wompiKeys })).toThrow(/WOMPI_ENV must be production in production/);
  });
});
