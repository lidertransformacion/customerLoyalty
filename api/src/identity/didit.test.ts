import { describe, expect, it } from "vitest";

import { loadEnv } from "../env";
import { canonicalJson, createDiditProvider, decisionOf, hmacHex, mapDiditStatus, type DiditConfig } from "./didit";
import { IdentityProviderError } from "./types";

/**
 * The Didit adapter against a stubbed `fetch`: no test reaches Didit. Signatures are made here with
 * the same HMAC the docs describe (hex SHA-256 of the raw body for `X-Signature`, of the sorted
 * compact JSON for `X-Signature-V2`), with an obviously fake secret.
 */

const CONFIG: DiditConfig = {
  apiKey: "test-didit-api-key-0000000000",
  webhookSecret: "test-didit-webhook-secret-000000",
  workflowId: "0b7c2a31-5f8e-4c7d-9a10-3e2f4b5c6d7e",
  baseUrl: "https://verification.didit.example",
};

const NOW = new Date("2026-12-01T17:00:00.000Z");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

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

const NO_NETWORK = stubFetch(() => {
  throw new Error("no network in this test");
}).fetch;

function notice(body: Record<string, unknown>, options: { secret?: string; timestamp?: number; header?: "raw" | "v2" | "both" | "previous" } = {}) {
  const raw = JSON.stringify(body);
  const secret = options.secret ?? CONFIG.webhookSecret;
  const headers: Record<string, string> = { "content-type": "application/json", "x-timestamp": String(options.timestamp ?? NOW_SECONDS) };
  const which = options.header ?? "both";
  if (which === "raw" || which === "both") headers["x-signature"] = hmacHex(secret, raw);
  if (which === "v2" || which === "both") headers["x-signature-v2"] = hmacHex(secret, canonicalJson(JSON.parse(raw)));
  if (which === "previous") headers["x-signature-v2-previous"] = hmacHex(secret, canonicalJson(JSON.parse(raw)));
  return { raw, headers };
}

const STATUS_UPDATED = {
  event_id: "evt_01",
  webhook_type: "status.updated",
  session_id: "11111111-2222-4333-8444-555555555555",
  vendor_data: "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e",
  status: "Approved",
  timestamp: NOW_SECONDS,
  // what the notice says must never be trusted as the decision: the adapter does not read it
  decision: { id_verifications: [{ document_number: "1023456789", first_name: "Ñoño" }] },
};

describe("Didit's statuses", () => {
  it("maps every documented word, in any case; unknown words stay pending", () => {
    expect(mapDiditStatus("Approved")).toBe("approved");
    expect(mapDiditStatus("APPROVED")).toBe("approved");
    expect(mapDiditStatus("Declined")).toBe("declined");
    expect(mapDiditStatus("Resubmitted")).toBe("resubmission");
    expect(mapDiditStatus("Expired")).toBe("expired");
    expect(mapDiditStatus("Abandoned")).toBe("expired");
    expect(mapDiditStatus("Kyc Expired")).toBe("expired");
    for (const word of ["Not Started", "In Progress", "In Review", "Awaiting User", "Something New", undefined, 3]) expect(mapDiditStatus(word)).toBe("pending");
  });
});

describe("the decision", () => {
  const approved = {
    session_id: "11111111-2222-4333-8444-555555555555",
    status: "Approved",
    vendor_data: "ours",
    id_verifications: [
      { node_id: "feature_ocr_1", status: "Approved", document_type: "Identity Card", issuing_state: "COL", document_number: "1.023.456.789", personal_number: null, first_name: "Laura", last_name: "Gómez", warnings: [] },
    ],
    liveness_checks: [{ status: "Approved", score: 97.5, reference_image: "https://images.example/selfie.jpg" }],
    face_matches: [{ status: "Approved", score: 91.2, source_image: "https://images.example/a.jpg" }],
    database_validations: [{ status: "Approved", issuing_state: "COL", match_type: "full_match", validations: [{ service_id: "col_cedula", outcome_code: "MATCH" }] }],
  };

  it("reads the status, the numbers (for hashing only), the type and the Registraduría, and keeps no name or image in the summary", () => {
    const decision = decisionOf(approved);
    expect(decision).toMatchObject({
      status: "approved",
      reason: null,
      documentNumber: "1.023.456.789",
      personalNumber: null,
      documentType: "CC",
      registryMatch: "full_match",
    });
    const summary = JSON.stringify(decision.summary);
    for (const secret of ["Laura", "Gómez", "1023456789", "1.023.456.789", "images.example"]) expect(summary).not.toContain(secret);
    expect(decision.summary).toMatchObject({ status: "Approved", checks: { idCheck: "approved", liveness: "approved", face: "approved", registry: "approved" } });
  });

  it("a Registraduría partial or no match, an inconclusive one and none at all", () => {
    expect(decisionOf({ ...approved, database_validations: [{ status: "Declined", match_type: "no_match" }] }).registryMatch).toBe("no_match");
    expect(decisionOf({ ...approved, database_validations: [{ status: "In Review", match_type: "partial_match" }] }).registryMatch).toBe("partial_match");
    expect(decisionOf({ ...approved, database_validations: [{ status: "In Review", match_type: null }] }).registryMatch).toBe("inconclusive");
    expect(decisionOf({ ...approved, database_validations: [] }).registryMatch).toBeNull();
    expect(decisionOf({ ...approved, database_validations: null }).registryMatch).toBeNull();
  });

  it("a decline says which check failed", () => {
    const declined = { ...approved, status: "Declined" };
    expect(decisionOf({ ...declined, face_matches: [{ status: "Declined" }] }).reason).toBe("face_mismatch");
    expect(decisionOf({ ...declined, liveness_checks: [{ status: "Declined" }] }).reason).toBe("liveness_failed");
    expect(decisionOf({ ...declined, id_verifications: [{ status: "Declined", warnings: [{ risk: "DOCUMENT_NOT_READABLE" }] }] }).reason).toBe("document_unreadable");
    expect(decisionOf({ ...declined, id_verifications: [{ status: "Declined", warnings: [{ risk: "DOCUMENT_EXPIRED" }] }] }).reason).toBe("document_not_accepted");
    expect(decisionOf({ ...declined, database_validations: [{ status: "Declined", match_type: "no_match" }] }).reason).toBe("registry_invalid");
    expect(decisionOf({ ...approved, status: "Resubmitted", liveness_checks: [{ status: "Resubmitted" }] })).toMatchObject({ status: "resubmission", reason: "liveness_failed" });
  });

  it("document types: passport, foreigner's ID, another country's card", () => {
    expect(decisionOf({ status: "Approved", id_verifications: [{ document_type: "Passport", issuing_state: "USA" }] }).documentType).toBe("PP");
    expect(decisionOf({ status: "Approved", id_verifications: [{ document_type: "Residence Permit", issuing_state: "COL" }] }).documentType).toBe("CE");
    expect(decisionOf({ status: "Approved", id_verifications: [{ document_type: "Identity Card", issuing_state: "ESP" }] }).documentType).toBe("other");
    expect(decisionOf({ status: "In Progress" })).toMatchObject({ status: "pending", documentType: null, documentNumber: null, registryMatch: null });
  });
});

describe("creating a session", () => {
  it("POSTs the workflow, our id as vendor_data, the return page and an opaque member reference, with the key in x-api-key", async () => {
    const stub = stubFetch(() => ({ status: 201, body: { session_id: "sess-123", url: "https://verify.didit.me/en/session/abc", status: "Not Started" } }));
    const didit = createDiditProvider(CONFIG, { fetch: stub.fetch });
    const start = await didit.createSession({
      sessionId: "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e",
      memberRef: "member-uuid",
      callbackUrl: "https://app.example/api/v1/identity/webhook/didit",
      returnUrl: "https://app.example/home/verificar/7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e",
      expiresInSeconds: 3600,
    });
    expect(start).toEqual({ providerSessionId: "sess-123", redirectUrl: "https://verify.didit.me/en/session/abc" });
    expect(stub.calls).toHaveLength(1);
    const call = stub.calls[0]!;
    expect(call.url).toBe("https://verification.didit.example/v3/session/");
    expect(call.method).toBe("POST");
    expect(call.headers["x-api-key"]).toBe(CONFIG.apiKey);
    expect(call.body).toEqual({
      workflow_id: CONFIG.workflowId,
      vendor_data: "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e",
      callback: "https://app.example/home/verificar/7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e",
      metadata: { member_ref: "member-uuid" },
      language: "es",
      session_expiration_time: 3600,
    });
  });

  it("a refusal or a missing URL is an IdentityProviderError that names the call and status only", async () => {
    const refused = createDiditProvider(CONFIG, { fetch: stubFetch(() => ({ status: 400, body: { workflow_id: ["Invalid workflow_id."], echo: "1023456789" } })).fetch });
    const input = { sessionId: "s", memberRef: "m", callbackUrl: "https://a/b", returnUrl: "https://a/c", expiresInSeconds: 60 };
    const error = await refused.createSession(input).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(IdentityProviderError);
    expect((error as Error).message).toBe("Didit POST /v3/session/ answered 400");
    const noUrl = createDiditProvider(CONFIG, { fetch: stubFetch(() => ({ status: 201, body: { session_id: "x", url: "http://insecure" } })).fetch });
    await expect(noUrl.createSession(input)).rejects.toThrow("Didit gave no https verification URL");
  });
});

describe("reading a decision", () => {
  it("GETs /v3/session/{id}/decision/ with the key and parses it", async () => {
    const stub = stubFetch(() => ({ body: { status: "Declined", face_matches: [{ status: "Declined" }] } }));
    const didit = createDiditProvider(CONFIG, { fetch: stub.fetch });
    const decision = await didit.fetchDecision("sess/../123");
    expect(stub.calls[0]?.url).toBe("https://verification.didit.example/v3/session/sess%2F..%2F123/decision/");
    expect(stub.calls[0]?.headers["x-api-key"]).toBe(CONFIG.apiKey);
    expect(decision).toMatchObject({ status: "declined", reason: "face_mismatch" });
  });

  it("an unreachable Didit is an IdentityProviderError", async () => {
    const down = createDiditProvider(CONFIG, { fetch: NO_NETWORK });
    await expect(down.fetchDecision("x")).rejects.toThrow("Didit GET /v3/session/:id/decision/ did not answer");
  });
});

describe("the webhook", () => {
  const didit = createDiditProvider(CONFIG, { fetch: NO_NETWORK });

  it("a good X-Signature (raw body) or X-Signature-V2 (sorted JSON) checks, and only the ids and the status are read", () => {
    for (const header of ["raw", "v2", "both", "previous"] as const) {
      const signed = notice(STATUS_UPDATED, { header });
      expect(didit.verifyWebhook(signed.headers, signed.raw, NOW), header).toEqual({
        providerSessionId: STATUS_UPDATED.session_id,
        sessionId: STATUS_UPDATED.vendor_data,
        status: "approved",
        summary: { webhookType: "status.updated", eventId: "evt_01", status: "Approved" },
      });
    }
  });

  it("V2 is over the canonical form: the same object with its keys in another order checks", () => {
    const reordered = JSON.stringify({ status: "Approved", session_id: STATUS_UPDATED.session_id, webhook_type: "status.updated", event_id: "evt_01" });
    const headers = { "x-timestamp": String(NOW_SECONDS), "x-signature-v2": hmacHex(CONFIG.webhookSecret, canonicalJson({ event_id: "evt_01", session_id: STATUS_UPDATED.session_id, status: "Approved", webhook_type: "status.updated" })) };
    expect(didit.verifyWebhook(headers, reordered, NOW)?.status).toBe("approved");
    expect(canonicalJson({ b: 1, a: { d: [{ z: 1, y: "ñ" }], c: 2 } })).toBe('{"a":{"c":2,"d":[{"y":"ñ","z":1}]},"b":1}');
  });

  it("a bad signature, another secret, an altered body or no signature at all is refused", () => {
    const forged = notice(STATUS_UPDATED, { secret: "somebody-elses-secret-000000000" });
    expect(didit.verifyWebhook(forged.headers, forged.raw, NOW)).toBeNull();
    const good = notice(STATUS_UPDATED, { header: "raw" });
    expect(didit.verifyWebhook(good.headers, good.raw.replace("Approved", "Declined"), NOW)).toBeNull();
    expect(didit.verifyWebhook({ "x-timestamp": String(NOW_SECONDS) }, good.raw, NOW)).toBeNull();
    expect(didit.verifyWebhook({ ...good.headers, "x-signature": "zz" }, good.raw, NOW)).toBeNull();
  });

  it("a stale or future timestamp (more than 300 s away), or none, is refused even with a good signature", () => {
    const stale = notice(STATUS_UPDATED, { timestamp: NOW_SECONDS - 301 });
    expect(didit.verifyWebhook(stale.headers, stale.raw, NOW)).toBeNull();
    const future = notice(STATUS_UPDATED, { timestamp: NOW_SECONDS + 301 });
    expect(didit.verifyWebhook(future.headers, future.raw, NOW)).toBeNull();
    const edge = notice(STATUS_UPDATED, { timestamp: NOW_SECONDS - 300 });
    expect(didit.verifyWebhook(edge.headers, edge.raw, NOW)).not.toBeNull();
    const { "x-timestamp": _dropped, ...noTimestamp } = notice(STATUS_UPDATED).headers;
    expect(didit.verifyWebhook(noTimestamp, notice(STATUS_UPDATED).raw, NOW)).toBeNull();
  });

  it("a signed event without a status is read with status null", () => {
    const signed = notice({ event_id: "evt_02", webhook_type: "data.updated", session_id: "abc" });
    expect(didit.verifyWebhook(signed.headers, signed.raw, NOW)).toMatchObject({ providerSessionId: "abc", sessionId: null, status: null });
  });
});

describe("configuration", () => {
  const base = {
    NODE_ENV: "development",
    PUBLIC_ORIGIN: "http://localhost:5173",
    DATABASE_URL: "postgres://x@localhost/y",
    PASSWORD_PEPPER: "dev-only-pepper-aaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    CEDULA_HMAC_KEY: "dev-only-cedula-bbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    COUNTER_TOKEN_KEY: "dev-only-counter-cccccccccccccccccccccccccc",
  };

  it("no provider by default; sandbox in development; didit with its three values and Didit's base URL", () => {
    expect(loadEnv(base).identity).toBeNull();
    expect(loadEnv({ ...base, IDENTITY_PROVIDER: "sandbox" }).identity).toEqual({ provider: "sandbox" });
    const env = loadEnv({ ...base, IDENTITY_PROVIDER: "didit", DIDIT_API_KEY: CONFIG.apiKey, DIDIT_WEBHOOK_SECRET: CONFIG.webhookSecret, DIDIT_WORKFLOW_ID: CONFIG.workflowId });
    expect(env.identity).toEqual({ provider: "didit", didit: { apiKey: CONFIG.apiKey, webhookSecret: CONFIG.webhookSecret, workflowId: CONFIG.workflowId, baseUrl: "https://verification.didit.me" } });
  });

  it("refuses an unknown provider, a didit without its values, and the sandbox in production", () => {
    expect(() => loadEnv({ ...base, IDENTITY_PROVIDER: "acme" })).toThrow(/IDENTITY_PROVIDER must be empty/);
    expect(() => loadEnv({ ...base, IDENTITY_PROVIDER: "didit" })).toThrow(/DIDIT_API_KEY is missing[\s\S]*DIDIT_WEBHOOK_SECRET is missing[\s\S]*DIDIT_WORKFLOW_ID is missing/);
    expect(() => loadEnv({ ...base, IDENTITY_PROVIDER: "didit", DIDIT_API_KEY: CONFIG.apiKey, DIDIT_WEBHOOK_SECRET: CONFIG.webhookSecret, DIDIT_WORKFLOW_ID: "not-a-uuid" })).toThrow(/DIDIT_WORKFLOW_ID does not look like/);
    expect(() => loadEnv({ ...base, NODE_ENV: "production", IDENTITY_PROVIDER: "sandbox" })).toThrow(/IDENTITY_PROVIDER=sandbox is for development only/);
  });
});
