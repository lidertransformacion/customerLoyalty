import type { Env } from "../env";
import { audit } from "../lib/audit";
import type { PasswordHasher } from "../lib/password";
import type { Db } from "./client";
import { withTransaction } from "./tx";

/**
 * The first admin. Nobody can create staff until somebody is an admin, and creating that one from
 * a command line would leave a password in shell history and task metadata. So: when
 * `BOOTSTRAP_ADMIN_USERNAME` and `BOOTSTRAP_ADMIN_PASSWORD` are set (from Secrets Manager) and
 * the database has no active admin, the server creates one at boot, flagged to change the password
 * at first sign-in. With an admin present this does nothing, however the variables are set.
 */
export async function ensureBootstrapAdmin(db: Db, env: Env, hasher: PasswordHasher, now: Date): Promise<"created" | "exists" | "not_configured"> {
  if (!env.bootstrapAdmin) return "not_configured";
  const { username, password } = env.bootstrapAdmin;
  // hash outside the transaction: it takes tens of milliseconds and holds no lock
  const passwordHash = await hasher.hash(password);
  return withTransaction(db, async (trx) => {
    // serialise two tasks booting at once
    await trx.selectFrom("feature_flags").select("key").where("key", "=", "maintenance").forUpdate().execute();
    const admin = await trx.selectFrom("staff_users").select("id").where("role", "=", "admin").where("active", "=", true).limit(1).executeTakeFirst();
    if (admin) return "exists";
    const created = await trx
      .insertInto("staff_users")
      .values({ username, name: "Administrador", role: "admin", password_hash: passwordHash, must_change_password: true, password_changed_at: now })
      .onConflict((conflict) => conflict.column("username").doNothing())
      .returning("id")
      .executeTakeFirst();
    if (!created) return "exists";
    await audit(trx, { action: "staff.bootstrapped", actor: { type: "system" }, target: { type: "staff", id: created.id } });
    return "created";
  });
}
