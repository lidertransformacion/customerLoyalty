import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { idParam, providerParam, sandboxBody, startBody, webhookBody } from "./schemas";
import { getIdentity, getSession, sandboxDecide, startIdentity } from "./sessions";
import { webhook } from "./webhook";

/**
 * Identity verification (schema 11, `migrations/0011_identity.sql`): verification level 2 through
 * a provider (document + liveness on the provider's own page; `src/identity`, chosen by
 * `IDENTITY_PROVIDER`). The other way to level 2, in person with the physical cédula, is the
 * counter's (`counter.identityInPerson`, `modules/counter/members.ts`).
 *
 * - The member (`sessions.ts`): the identity page, starting a check with the biometric consent,
 *   following one session, and the sandbox decision (all behind the flag `identity_verification`).
 * - The provider (`webhook.ts`): its signed notice, public, no flag (a decision already taken
 *   settles even while the flag is off), read back from the provider's API before it counts.
 * - Every path that learns a session's fate settles it in `settle.ts`, the only place that raises
 *   a member to level 2 for the provider's path.
 */
export const identityModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "identity");

  routes.handle("identity.get", {}, getIdentity); // GET /me/identity
  routes.handle("identity.start", { body: startBody }, startIdentity); // POST /me/identity/sessions
  routes.handle("identity.session", { params: idParam }, getSession); // GET /me/identity/sessions/:id
  routes.handle("identity.sandboxDecide", { params: idParam, body: sandboxBody }, sandboxDecide); // POST /me/identity/sessions/:id/sandbox
  routes.handle("identity.webhook", { params: providerParam, body: webhookBody }, webhook); // POST /identity/webhook/:provider
};

export default identityModule;
