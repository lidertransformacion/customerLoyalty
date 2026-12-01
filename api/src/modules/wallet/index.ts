import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { createTopupBody, idParam, providerParam, sandboxDecisionBody, webhookBody } from "./schemas";
import { createTopup, getTopup, getWallet, pseBanks, sandboxDecide } from "./topups";
import { webhook } from "./webhook";

/**
 * The wallet (schema 9, `migrations/0009_wallet_topups.sql`): the member's prepaid balance in
 * pesos and its top-ups through a payment provider (`src/payments`, chosen by `PAYMENTS_PROVIDER`).
 *
 * - The member (`topups.ts`): the wallet (flag `wallet`), the PSE banks, starting a top-up and the
 *   sandbox decision (flag `payments`), following one top-up (flag `wallet`).
 * - The provider (`webhook.ts`): its signed notice, public, no flag (money already moved settles
 *   even while `payments` is off).
 * - Every path that learns a top-up's fate settles it in `settle.ts`, the only place that credits.
 */
export const walletModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "wallet");

  routes.handle("wallet.get", {}, getWallet); // GET /me/wallet
  routes.handle("wallet.pseBanks", {}, pseBanks); // GET /me/wallet/pse-banks
  routes.handle("wallet.createTopup", { body: createTopupBody }, createTopup); // POST /me/wallet/topups
  routes.handle("wallet.topup", { params: idParam }, getTopup); // GET /me/wallet/topups/:id
  routes.handle("wallet.sandboxDecide", { params: idParam, body: sandboxDecisionBody }, sandboxDecide); // POST /me/wallet/topups/:id/sandbox
  routes.handle("wallet.webhook", { params: providerParam, body: webhookBody }, webhook); // POST /payments/webhook/:provider
};

export default walletModule;
