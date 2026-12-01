import http2 from "node:http2";

import type { AppleWalletConfig } from "../env";

/**
 * The push that tells an iPhone «this pass changed, ask for it»: an empty JSON payload to Apple's
 * production APNs (Wallet passes always use production), authenticated with the pass certificate
 * itself, topic = the Pass Type ID. One HTTP/2 session, opened on first use and reopened after an
 * error. Behind `ApnsSender` so tests use a fake and nothing in the suite reaches the network.
 */

export type ApnsResult = "sent" | "gone" | "failed";

export type ApnsSender = {
  push: (pushToken: string) => Promise<ApnsResult>;
  close: () => Promise<void>;
};

const APNS_ORIGIN = "https://api.push.apple.com:443";
const TIMEOUT_MS = 10_000;

export function createApnsSender(config: AppleWalletConfig): ApnsSender {
  let session: http2.ClientHttp2Session | null = null;

  const connect = (): http2.ClientHttp2Session => {
    if (session && !session.closed && !session.destroyed) return session;
    const opened = http2.connect(APNS_ORIGIN, {
      cert: config.certPem,
      key: config.keyPem,
      ...(config.keyPassphrase ? { passphrase: config.keyPassphrase } : {}),
    });
    opened.on("error", () => {
      if (session === opened) session = null;
    });
    opened.on("close", () => {
      if (session === opened) session = null;
    });
    // an idle session must not keep the process alive at shutdown
    opened.unref();
    session = opened;
    return opened;
  };

  return {
    push(pushToken) {
      return new Promise<ApnsResult>((resolve) => {
        let request: http2.ClientHttp2Stream;
        try {
          request = connect().request({
            ":method": "POST",
            ":path": `/3/device/${encodeURIComponent(pushToken)}`,
            "apns-topic": config.passTypeId,
            "apns-push-type": "background",
            "apns-priority": "5",
            "content-type": "application/json",
          });
        } catch {
          resolve("failed");
          return;
        }
        let status = 0;
        let body = "";
        request.setEncoding("utf8");
        request.setTimeout(TIMEOUT_MS, () => {
          request.close(http2.constants.NGHTTP2_CANCEL);
          resolve("failed");
        });
        request.on("response", (headers) => {
          status = Number(headers[":status"] ?? 0);
        });
        request.on("data", (chunk: string) => {
          if (body.length < 1000) body += chunk;
        });
        request.on("end", () => {
          if (status === 200) return resolve("sent");
          // 410: the token is no longer active; 400 BadDeviceToken / DeviceTokenNotForTopic: never will be
          if (status === 410 || (status === 400 && /BadDeviceToken|DeviceTokenNotForTopic/.test(body))) return resolve("gone");
          resolve("failed");
        });
        request.on("error", () => resolve("failed"));
        request.end("{}");
      });
    },

    async close() {
      const open = session;
      session = null;
      if (open && !open.closed) await new Promise<void>((resolve) => open.close(() => resolve()));
    },
  };
}
