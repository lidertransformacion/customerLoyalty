import { describe, expect, it } from "vitest";

import { EnvError } from "../../src/env";
import { createExpoProvider, EXPO_PUSH_URL, pushContent, type PushMessage } from "../../src/push";
import { testEnv } from "../helpers/env";

/** The Expo provider against a fake `fetch`, the words of each notice, and `PUSH_PROVIDER` in env.ts. */

function message(to = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]"): PushMessage {
  return { to, title: "Brújula", body: "Sumaste 70 cerezas en Calle 93", data: { path: "/home/historial" } };
}

function fakeFetch(answer: { status?: number; json?: unknown }) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(answer.json ?? {}), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

describe("the Expo provider", () => {
  it("posts the batch with the access token, and reads one ticket per message", async () => {
    const { calls, impl } = fakeFetch({ json: { data: [{ status: "ok", id: "x" }, { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } }] } });
    const provider = createExpoProvider({ accessToken: "secret-expo-access-token-123456" }, impl);
    const tickets = await provider.send([message(), message("ExpoPushToken[bbbbbbbbbbbbbbbbbbbbbb]")]);
    expect(tickets).toEqual([{ ok: true }, { ok: false, error: "DeviceNotRegistered" }]);
    expect(calls[0]?.url).toBe(EXPO_PUSH_URL);
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer secret-expo-access-token-123456");
    const body = JSON.parse(String(calls[0]?.init.body)) as Record<string, unknown>[];
    expect(body[0]).toMatchObject({ to: "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]", title: "Brújula", data: { path: "/home/historial" }, sound: "default" });
  });

  it("sends no authorization header without a token", async () => {
    const { calls, impl } = fakeFetch({ json: { data: [{ status: "ok" }] } });
    await createExpoProvider({ accessToken: null }, impl).send([message()]);
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it("throws on a failed request or an answer without tickets, never with the token in the error", async () => {
    const failing = createExpoProvider({ accessToken: "secret-expo-access-token-123456" }, fakeFetch({ status: 503 }).impl);
    await expect(failing.send([message()])).rejects.toThrow(/HTTP 503/);
    const empty = createExpoProvider({ accessToken: null }, fakeFetch({ json: { errors: [{ code: "X" }] } }).impl);
    const error = await empty.send([message()]).catch((caught: unknown) => caught as Error);
    expect(String(error)).not.toMatch(/ExponentPushToken|secret/);
  });

  it("refuses more than 100 messages in one request", async () => {
    const provider = createExpoProvider({ accessToken: null }, fakeFetch({}).impl);
    await expect(provider.send(Array.from({ length: 101 }, () => message()))).rejects.toThrow(/100/);
  });
});

describe("the words of a push", () => {
  it("order ready and cerezas earned, with the store's name and nothing personal", () => {
    expect(pushContent({ kind: "order_ready", memberId: "m", orderId: "o-1", orderCode: "A12", storeId: "calle-93" }, "Calle 93")).toEqual({
      title: "Tu pedido está listo",
      body: "Pedido A12 en Calle 93. ¡Que lo disfrutes!",
      data: { path: "/table?pedido=o-1" },
    });
    expect(pushContent({ kind: "cerezas_earned", memberId: "m", cerezas: 1, storeId: "x" }, "Zona G").body).toBe("Sumaste 1 cereza en Zona G");
    expect(pushContent({ kind: "cerezas_earned", memberId: "m", cerezas: 1200, storeId: "x" }, "Zona G").body).toBe("Sumaste 1.200 cerezas en Zona G");
  });
});

describe("PUSH_PROVIDER", () => {
  function problems(overrides: Record<string, string>): string[] {
    try {
      testEnv(overrides);
      return [];
    } catch (error) {
      return error instanceof EnvError ? error.problems : [String(error)];
    }
  }

  it("empty is none; log and expo are read; anything else is refused", () => {
    expect(testEnv().push).toBeNull();
    expect(testEnv({ PUSH_PROVIDER: "log" }).push).toEqual({ provider: "log" });
    expect(testEnv({ PUSH_PROVIDER: "expo" }).push).toEqual({ provider: "expo", expo: { accessToken: null } });
    expect(testEnv({ PUSH_PROVIDER: "expo", EXPO_ACCESS_TOKEN: "x".repeat(40) }).push).toEqual({ provider: "expo", expo: { accessToken: "x".repeat(40) } });
    expect(problems({ PUSH_PROVIDER: "fcm" }).join("\n")).toMatch(/PUSH_PROVIDER must be/);
    expect(problems({ PUSH_PROVIDER: "expo", EXPO_ACCESS_TOKEN: "short" }).join("\n")).toMatch(/EXPO_ACCESS_TOKEN/);
    expect(problems({ EXPO_ACCESS_TOKEN: "x".repeat(40) }).join("\n")).toMatch(/PUSH_PROVIDER is not expo/);
  });

  it("log is refused in production", () => {
    expect(problems({ NODE_ENV: "production", PUSH_PROVIDER: "log" }).join("\n")).toMatch(/PUSH_PROVIDER=log is for development only/);
  });
});
