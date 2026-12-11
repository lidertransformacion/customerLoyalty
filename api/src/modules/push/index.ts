import type { FastifyPluginAsync } from "fastify";

import { moduleRoutes } from "../../http/route";
import { registerDevice, unregisterDevice } from "./devices";
import { registerBody, unregisterBody } from "./schemas";

/**
 * Push notifications to the native app (schema 15, `migrations/0015_push_devices.sql`). This module
 * only keeps the member's phones (`devices.ts`, flag `push_notifications`); the sending lives in
 * `src/push` and is called by the modules whose change it announces, after their commit.
 */
export const pushModule: FastifyPluginAsync = async (app) => {
  const routes = moduleRoutes(app, "push");

  routes.handle("push.register", { body: registerBody }, registerDevice); // PUT /me/push-devices
  routes.handle("push.unregister", { body: unregisterBody }, unregisterDevice); // POST /me/push-devices/unregister
};

export default pushModule;
