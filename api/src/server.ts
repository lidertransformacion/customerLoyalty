import { buildApp } from "./app";
import { ensureBootstrapAdmin } from "./db/bootstrap";
import { createDb } from "./db/client";
import { serviceRoleProblem } from "./db/roles";
import { createTierJobs } from "./domain/tiers";
import { EnvError, loadEnv } from "./env";
import { initPasswordHashing } from "./lib/password";

/**
 * The process: read the configuration (or stop), choose the password algorithm (or stop), open
 * the pool, build the app, listen. Migrations are NOT run here: on AWS they are a one-off task
 * that the deploy script waits for; locally it is `npm run migrate`. `/api/health/ready` says so
 * when the schema is behind.
 */
async function main(): Promise<void> {
  let env;
  try {
    env = loadEnv();
  } catch (error) {
    // no logger yet, and nothing secret in the message: names and reasons only
    console.error(error instanceof EnvError ? error.message : error);
    process.exit(1);
  }

  const hashing = await initPasswordHashing(env.passwordPepper);
  const handle = createDb(env);
  const app = await buildApp({ env, db: handle.db, hasher: hashing.hasher });

  if (hashing.degraded) app.log.warn(hashing.note);
  else app.log.info(hashing.note);

  // The service never runs as the owner of the books (30-Nov review, S6). In production that is a
  // refusal to start; locally a loud warning, so an old api/.env keeps working until it is updated.
  try {
    const problem = await serviceRoleProblem(handle.db);
    if (problem && env.isProduction) {
      app.log.fatal(problem);
      await handle.close().catch(() => undefined);
      process.exit(1);
    }
    if (problem) app.log.warn(`${problem} (api/README.md, "Database roles")`);
  } catch (error) {
    // the database is not reachable yet: readiness reports it
    app.log.warn({ err: error }, "database role check skipped");
  }

  try {
    const outcome = await ensureBootstrapAdmin(handle.db, env, hashing.hasher, new Date());
    if (outcome === "created") app.log.warn("first admin created from BOOTSTRAP_ADMIN_*; it must change its password at first sign-in");
  } catch (error) {
    // the schema may not be there yet (first deploy, before the migrate task): readiness reports it
    app.log.warn({ err: error }, "bootstrap admin skipped");
  }

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, "shutting down");
    // stop taking requests, let the ones in flight finish, then release the pool
    await app.close().catch(() => undefined);
    await handle.close().catch(() => undefined);
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));

  await app.listen({ host: env.host, port: env.port });
  // the AI layer's background work (the comment queue, the nightly refresh), each under an advisory lock
  app.ctx.ai.start();
  // schema 7: every member evaluated once at boot, then the daily run (the only way a card goes down)
  const tierJobs = createTierJobs(handle.db, app.ctx.clock, { info: (o, m) => app.log.info(o, m), warn: (o, m) => app.log.warn(o, m) });
  tierJobs.start();
  // schema 10: Apple pushes and Google updates of the Wallet cards, after each change is committed
  app.ctx.passes.updater.start();
  app.log.info({ apple: app.ctx.passes.appleConfigured, google: app.ctx.passes.googleConfigured, cardCode: app.ctx.passes.cardCodes !== null }, "wallet passes");
  app.log.info({ provider: app.ctx.push.provider }, "push notifications");
  app.log.info({ aiKey: app.ctx.ai.keyConfigured, aiJobs: env.aiJobs, aiBudgetUsd: env.aiMonthlyBudgetUsd }, "ai layer");
  app.log.info(
    { nodeEnv: env.nodeEnv, release: env.releaseId, publicOrigin: env.publicOrigin, servesWeb: app.hasPlugin("@fastify/static") },
    "loyalty api listening",
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
