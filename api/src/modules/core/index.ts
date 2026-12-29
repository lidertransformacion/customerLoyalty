import type { FastifyPluginAsync } from "fastify";

import { API_VERSION, type ConfigResponse, type OtpCountry } from "@/src/contract/api";
import { LOGIN_CODE_MINUTES, OTP_RESEND_SECONDS, RULE_VERSION } from "@/src/data/rules";

import type { Queryable } from "../../db/tx";
import type { PolicyRow, StoreRow } from "../../db/types";
import { toPolicyView, toStoreView } from "../../domain/views";
import { dialCodeOf } from "../../lib/phone";
import { moduleRoutes } from "../../http/route";

/**
 * The foundation's own module: what the app needs before anybody signs in.
 * It also exports the two reads other modules share (the current policy, the active stores).
 */

/** The policy in force: the newest one whose date has arrived. Null before the first is published. */
export async function currentPolicy(db: Queryable, now: Date): Promise<PolicyRow | null> {
  const row = await db
    .selectFrom("policies")
    .selectAll()
    .where("effective_from", "<=", now)
    .orderBy("effective_from", "desc")
    .orderBy("version", "desc")
    .limit(1)
    .executeTakeFirst();
  return row ?? null;
}

export function activeStores(db: Queryable): Promise<StoreRow[]> {
  return db.selectFrom("stores").selectAll().where("active", "=", true).orderBy("sort_order").orderBy("name").execute();
}

export const coreModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "core");

  routes.handle("config.get", {}, async ({ ctx, now }): Promise<ConfigResponse> => {
    const [flags, policy, stores] = await Promise.all([ctx.flags.all(), currentPolicy(ctx.db, now), activeStores(ctx.db)]);
    return {
      apiVersion: API_VERSION,
      minClientVersion: ctx.env.minClientVersion,
      ruleVersion: RULE_VERSION,
      flags,
      maintenance: flags.maintenance,
      policy: policy ? toPolicyView(policy) : null,
      stores: stores.map(toStoreView),
      signup: { open: flags.signup_open && !flags.maintenance, inviteRequired: flags.invite_required },
      // schema 18: a card from the phone needs the flag and a provider (`PAYMENTS_PROVIDER`)
      cardPayments: flags.payments && ctx.payments !== null,
      // 29-Dec: the door by phone as this server has it; the secret keys stay here, the site key is public by design
      otp: {
        countries: ctx.env.otp.allowedCountries.flatMap((code): OtpCountry[] => {
          const dial = dialCodeOf(code);
          return dial ? [{ code, dial }] : [];
        }),
        defaultCountry: ctx.env.otp.allowedCountries[0] ?? "CO",
        resendSeconds: OTP_RESEND_SECONDS,
        codeMinutes: LOGIN_CODE_MINUTES,
        turnstileSiteKey: ctx.env.otp.turnstile?.siteKey ?? null,
        available: ctx.otp !== null,
        emailDoor: ctx.otp !== null && ctx.env.otp.emailDoor,
      },
      serverTime: now.toISOString(),
    };
  });
};

export default coreModule;
