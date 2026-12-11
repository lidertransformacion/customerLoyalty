import { useSyncExternalStore } from "react";

import { NATIVE_EVENT, type FromNative, type NativeFeature, type NativeInfo, type PushPermission, type ToNative } from "@/src/contract/native";

/**
 * The adapter to the Brújula app for iPhone and Android (`mobile/`), which shows this web app in a
 * web view. In a browser `native` is null and every call here does nothing. Contract:
 * `src/contract/native.ts`.
 */

type Host = Window & {
  __BRUJULA_NATIVE__?: NativeInfo;
  ReactNativeWebView?: { postMessage(message: string): void };
};

const host: Host | null = typeof window === "undefined" ? null : (window as Host);

export const native: NativeInfo | null = host?.__BRUJULA_NATIVE__ && host.ReactNativeWebView ? host.__BRUJULA_NATIVE__ : null;

export function nativeCan(feature: NativeFeature): boolean {
  return !!native?.features.includes(feature);
}

export function toNative(message: ToNative): void {
  if (!native) return;
  host?.ReactNativeWebView?.postMessage(JSON.stringify(message));
}

export function onNative(listener: (message: FromNative) => void): () => void {
  if (!native || !host) return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<FromNative>).detail;
    if (detail && typeof detail.type === "string") listener(detail);
  };
  host.addEventListener(NATIVE_EVENT, handler);
  return () => host.removeEventListener(NATIVE_EVENT, handler);
}

/* ---------- whether notifications are allowed on this phone ---------- */

let permission: PushPermission | null = null;
const watchers = new Set<() => void>();

onNative((message) => {
  if (message.type !== "push-permission" || message.permission === permission) return;
  permission = message.permission;
  watchers.forEach((notify) => notify());
});

/** null until the app has said (and always in a browser). */
export function usePushPermission(): PushPermission | null {
  return useSyncExternalStore(
    (notify) => {
      watchers.add(notify);
      return () => watchers.delete(notify);
    },
    () => permission,
    () => null,
  );
}

/* ---------- Apple Wallet ---------- */

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * The signed pass, fetched with the member's cookie and handed to the app, which shows Apple's
 * «Add to Apple Wallet». Resolves whether the pass ended up in Wallet; rejects when it could not be
 * fetched or shown.
 */
export async function addApplePassInApp(url: string): Promise<boolean> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`pass ${response.status}`);
  const pass = toBase64(await response.arrayBuffer());
  return new Promise<boolean>((resolve, reject) => {
    const stop = onNative((message) => {
      if (message.type !== "apple-wallet-result") return;
      stop();
      if (message.error) reject(new Error(message.error));
      else resolve(message.added);
    });
    toNative({ type: "apple-wallet", pass });
  });
}
