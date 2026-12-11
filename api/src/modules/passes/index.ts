import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { changedSerials, deviceLog, latestPass, registerDevice, unregisterDevice } from "./apple";
import { heroImage } from "./hero";
import { applePass, getPasses, googlePass } from "./member";
import { deviceParams, heroParams, latestParams, logBody, registrationBody, serialsParams, serialsQuery } from "./schemas";

/**
 * The card in Apple Wallet and Google Wallet (schema 10, `migrations/0010_wallet_passes.sql`).
 * The passes themselves, the card code, the pushes and the Google updates live in `src/passes`
 * (its README has the setup checklist); this module only answers the contract's routes.
 *
 * - The member (`member.ts`, flag `wallet_passes`): which wallets are available, the `.pkpass`,
 *   the Google save link.
 * - Apple Wallet on a device (`apple.ts`, public, `ApplePass` token): Apple's pass web service.
 * - Google Wallet (`hero.ts`, public): the card's band with a count of seals, as a picture.
 */
export const passesModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "passes");

  routes.handle("passes.get", {}, getPasses); // GET /me/passes
  routes.handle("passes.apple", {}, applePass); // GET /me/passes/apple
  routes.handle("passes.google", {}, googlePass); // GET /me/passes/google
  routes.handle("passes.appleRegister", { params: deviceParams, body: registrationBody }, registerDevice);
  routes.handle("passes.appleUnregister", { params: deviceParams }, unregisterDevice);
  routes.handle("passes.appleSerials", { params: serialsParams, query: serialsQuery }, changedSerials);
  routes.handle("passes.appleLatest", { params: latestParams }, latestPass);
  routes.handle("passes.appleLog", { body: logBody }, deviceLog);
  routes.handle("passes.hero", { params: heroParams }, heroImage); // GET /passes/hero/:version/:name
};

export default passesModule;
