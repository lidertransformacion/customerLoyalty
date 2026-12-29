/**
 * Cloudflare Turnstile (29-Dec): the human check before a code is sent to a stranger's number.
 * The app renders the widget with `TURNSTILE_SITE_KEY` (public) and sends the token it gets;
 * the server asks Cloudflare whether the token is good, with `TURNSTILE_SECRET_KEY`, which
 * never leaves the server. Off when the keys are not set (`env.otp.turnstile === null`).
 */

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TIMEOUT_MS = 8_000;

export type TurnstileVerifier = {
  /** True when Cloudflare says the token is good for this visitor. False for anything else, including no answer. */
  verify: (input: { token: string; ip: string | undefined }) => Promise<boolean>;
};

export function createTurnstileVerifier(secretKey: string, options: { fetch?: typeof fetch; timeoutMs?: number } = {}): TurnstileVerifier {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  return {
    async verify({ token, ip }) {
      if (typeof token !== "string" || token.length === 0 || token.length > 2048) return false;
      const body = new URLSearchParams({ secret: secretKey, response: token });
      if (ip) body.set("remoteip", ip);
      try {
        const response = await fetchImpl(TURNSTILE_VERIFY_URL, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: body.toString(),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) return false;
        const data: unknown = await response.json();
        return typeof data === "object" && data !== null && (data as { success?: unknown }).success === true;
      } catch {
        // no answer from Cloudflare: nobody passes; the person tries again
        return false;
      }
    },
  };
}
