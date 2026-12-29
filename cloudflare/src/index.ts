import { Container, getContainer } from "@cloudflare/containers";

/**
 * Brújula MVP on Cloudflare: every request goes to the one container, which serves the API and
 * the PWA on the same origin (the session cookie needs it). Nothing is decided here: the Worker
 * only forwards, sets the client's IP and keeps the instance awake.
 */

/** Secrets (`wrangler secret put`) and plain values (`vars` in wrangler.jsonc). */
interface Env {
  API: DurableObjectNamespace<BrujulaApi>;
  ASSETS: Fetcher;
  PUBLIC_ORIGIN: string;
  RELEASE_ID: string;
  DATABASE_URL: string;
  MIGRATION_DATABASE_URL?: string;
  PASSWORD_PEPPER: string;
  CEDULA_HMAC_KEY: string;
  COUNTER_TOKEN_KEY: string;
  WALLET_CARD_CODE_SECRET?: string;
  BOOTSTRAP_ADMIN_USERNAME?: string;
  BOOTSTRAP_ADMIN_PASSWORD?: string;
  ANTHROPIC_API_KEY?: string;
  LOGIN_CODE_PROVIDER?: string;
  LOGIN_CODE_CHANNEL?: string;
  LOGIN_CODE_EMAIL?: string;
  TWILIO_VERIFY_SERVICE_SID?: string;
  TWILIO_API_KEY_SID?: string;
  TWILIO_API_KEY_SECRET?: string;
  OTP_ALLOWED_COUNTRIES?: string;
  OTP_DAILY_LIMIT?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}

/** What the container receives. Only names the API reads (api/src/env.ts); empty ones are left out. */
const PASSED = [
  "PUBLIC_ORIGIN",
  "RELEASE_ID",
  "DATABASE_URL",
  "PASSWORD_PEPPER",
  "CEDULA_HMAC_KEY",
  "COUNTER_TOKEN_KEY",
  "WALLET_CARD_CODE_SECRET",
  "BOOTSTRAP_ADMIN_USERNAME",
  "BOOTSTRAP_ADMIN_PASSWORD",
  "ANTHROPIC_API_KEY",
  // 29-Dec: the door, Twilio Verify codes to the mobile (api/src/otp), the countries, the daily cap and Turnstile
  "LOGIN_CODE_PROVIDER",
  "LOGIN_CODE_CHANNEL",
  "LOGIN_CODE_EMAIL",
  "TWILIO_VERIFY_SERVICE_SID",
  "TWILIO_API_KEY_SID",
  "TWILIO_API_KEY_SECRET",
  "OTP_ALLOWED_COUNTRIES",
  "OTP_DAILY_LIMIT",
  "TURNSTILE_SITE_KEY",
  "TURNSTILE_SECRET_KEY",
] as const;

export class BrujulaApi extends Container<Env> {
  defaultPort = 8080;
  // The cron below calls every 5 minutes, so in practice it never sleeps.
  sleepAfter = "30m";
  enableInternet = true;

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env);
    const vars: Record<string, string> = {};
    for (const name of PASSED) {
      const value = env[name];
      if (typeof value === "string" && value.trim() !== "") vars[name] = value;
    }
    this.envVars = vars;
  }

  override onError(error: unknown): unknown {
    // never the env: it holds the keys
    console.error("container error", error instanceof Error ? error.message : String(error));
    throw error;
  }
}

function instance(env: Env) {
  return getContainer(env.API, "brujula-mvp");
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol !== "https:") {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 308);
    }
    const headers = new Headers(request.headers);
    // The API trusts one hop (TRUST_PROXY=1) and rate-limits by this address: it must be the
    // visitor's, never a value the visitor sent.
    const ip = request.headers.get("cf-connecting-ip");
    headers.delete("x-forwarded-for");
    if (ip) headers.set("x-forwarded-for", ip);
    headers.set("x-forwarded-proto", "https");
    return instance(env).fetch(new Request(request, { headers }));
  },

  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      instance(env)
        .fetch(new Request(`${env.PUBLIC_ORIGIN}/api/health/live`))
        .then((response) => {
          if (!response.ok) console.error("health/live", response.status);
        }),
    );
  },
} satisfies ExportedHandler<Env>;
