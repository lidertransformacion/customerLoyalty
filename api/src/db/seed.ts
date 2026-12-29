import { FLAG_DEFAULTS, FLAG_KEYS } from "@/src/contract/flags";

import { loadEnv } from "../env";
import { cedulaHmac, normaliseCedula } from "../lib/cedula";
import { initPasswordHashing } from "../lib/password";
import { createDb } from "./client";
import { withTransaction } from "./tx";

/**
 * Local development data: `npm run seed`, after `npm run migrate`. Safe to run again.
 *
 *   stores   Calle 93 and Zona G become pilot stores (they already exist from the migration)
 *   staff    admin (admin), encargado (store_lead, both stores), cajero (cashier, Calle 93)
 *   invites  EQUIPO (50 uses), AMIGOS-93 (100 uses, Calle 93), PRUEBA-1 (a single use)
 *   policy   version dev-1
 *   flags    any missing switch gets its Monday default
 *
 * The three passwords come from SEED_ADMIN_PASSWORD, SEED_LEAD_PASSWORD and SEED_CASHIER_PASSWORD
 * (api/.env) and are never printed. The lead and the cashier also get their own cedula on file,
 * from SEED_LEAD_CEDULA and SEED_CASHIER_CEDULA (fake numbers; the counter refuses a cashier or a
 * lead without one since schema 3): set on creation, and on an existing account that has none. This script refuses to run in production: real staff are
 * created by an admin from the panel, and the first admin by BOOTSTRAP_ADMIN_*.
 *
 * An account that already exists is left as it is. The last lines say, per account, whether the
 * password in api/.env still opens it: it does not when somebody changed it from the page, or
 * when PASSWORD_PEPPER or the SEED_* value changed after the first seed (`--reset-passwords`
 * puts the three back to the values of api/.env).
 */

const PILOT_STORES = ["calle-93", "zona-g"] as const;

type SeedStaff = { username: string; name: string; role: "admin" | "store_lead" | "cashier"; stores: readonly string[]; passwordVar: string; cedulaVar: string | null };

const STAFF: readonly SeedStaff[] = [
  { username: "admin", name: "Admin local", role: "admin", stores: [], passwordVar: "SEED_ADMIN_PASSWORD", cedulaVar: null },
  { username: "encargado", name: "Encargado local", role: "store_lead", stores: PILOT_STORES, passwordVar: "SEED_LEAD_PASSWORD", cedulaVar: "SEED_LEAD_CEDULA" },
  { username: "cajero", name: "Cajero local", role: "cashier", stores: ["calle-93"], passwordVar: "SEED_CASHIER_PASSWORD", cedulaVar: "SEED_CASHIER_CEDULA" },
];

const INVITES = [
  { code: "EQUIPO", label: "Equipo Libertario (local)", max_uses: 50, store_id: null },
  { code: "AMIGOS-93", label: "Invitados Calle 93 (local)", max_uses: 100, store_id: "calle-93" },
  { code: "PRUEBA-1", label: "Un solo uso (local)", max_uses: 1, store_id: null },
] as const;

async function main(): Promise<void> {
  const env = loadEnv();
  if (env.isProduction) throw new Error("The seed is for local development and does not run in production.");
  const resetPasswords = process.argv.includes("--reset-passwords");

  const passwords = new Map<string, string>();
  const missing: string[] = [];
  for (const person of STAFF) {
    const value = process.env[person.passwordVar]?.trim();
    if (!value || value.length < 12) missing.push(person.passwordVar);
    else passwords.set(person.username, value);
  }
  if (missing.length > 0) throw new Error(`Set ${missing.join(", ")} in api/.env (12 characters or more each).`);

  const cedulas = new Map<string, Buffer>();
  const badCedulas: string[] = [];
  for (const person of STAFF) {
    if (!person.cedulaVar) continue;
    const digits = normaliseCedula(process.env[person.cedulaVar] ?? "");
    if (!digits) badCedulas.push(person.cedulaVar);
    else cedulas.set(person.username, cedulaHmac(env.cedulaHmacKey, digits));
  }
  if (badCedulas.length > 0) throw new Error(`Set ${badCedulas.join(", ")} in api/.env to a fake cedula (6 to 10 digits; see .env.example).`);

  const { hasher } = await initPasswordHashing(env.passwordPepper);
  const hashes = new Map<string, string>();
  for (const person of STAFF) hashes.set(person.username, await hasher.hash(passwords.get(person.username) ?? ""));

  const handle = createDb(env);
  try {
    const summary = await withTransaction(handle.db, async (trx) => {
      const now = new Date();

      await trx.updateTable("stores").set({ pilot: true, active: true }).where("id", "in", [...PILOT_STORES]).execute();

      for (const key of FLAG_KEYS) {
        await trx
          .insertInto("feature_flags")
          .values({ key, enabled: FLAG_DEFAULTS[key] })
          .onConflict((conflict) => conflict.column("key").doNothing())
          .execute();
      }

      await trx
        .insertInto("policies")
        .values({
          version: "dev-1",
          data_policy_url: "https://libertariocoffee.com/policies/privacy-policy",
          terms_url: "https://libertariocoffee.com/policies/terms-of-service",
          effective_from: new Date("2026-11-01T00:00:00Z"),
        })
        .onConflict((conflict) => conflict.column("version").doNothing())
        .execute();

      let staffCreated = 0;
      for (const person of STAFF) {
        const existing = await trx.selectFrom("staff_users").select("id").where("username", "=", person.username).executeTakeFirst();
        let staffId = existing?.id;
        if (!staffId) {
          const created = await trx
            .insertInto("staff_users")
            .values({
              username: person.username,
              name: person.name,
              role: person.role,
              password_hash: hashes.get(person.username) ?? null,
              password_changed_at: now,
              cedula_hmac: cedulas.get(person.username) ?? null,
            })
            .returning("id")
            .executeTakeFirstOrThrow();
          staffId = created.id;
          staffCreated += 1;
        } else if (resetPasswords) {
          // local only: the account opens again with the value of api/.env, and nothing is pending
          await trx
            .updateTable("staff_users")
            .set({
              password_hash: hashes.get(person.username) ?? null,
              password_changed_at: now,
              must_change_password: false,
              setup_code_hash: null,
              setup_code_expires_at: null,
              setup_code_attempts: 0,
              active: true,
              deactivated_at: null,
            })
            .where("id", "=", staffId)
            .execute();
        }
        // an account from before schema 3 gets its cedula now; one already on file is left alone
        const own = cedulas.get(person.username);
        if (own) await trx.updateTable("staff_users").set({ cedula_hmac: own }).where("id", "=", staffId).where("cedula_hmac", "is", null).execute();
        for (const storeId of person.stores) {
          await trx
            .insertInto("staff_stores")
            .values({ staff_id: staffId, store_id: storeId })
            .onConflict((conflict) => conflict.doNothing())
            .execute();
        }
      }

      let invitesCreated = 0;
      for (const invite of INVITES) {
        const result = await trx
          .insertInto("invite_codes")
          .values({ ...invite })
          .onConflict((conflict) => conflict.column("code").doNothing())
          .executeTakeFirst();
        invitesCreated += Number(result.numInsertedOrUpdatedRows ?? 0);
      }

      return { staffCreated, invitesCreated };
    });

    console.log(
      `[seed] pilot stores: ${PILOT_STORES.join(", ")} · staff created: ${summary.staffCreated} of ${STAFF.length} ` +
        `(${STAFF.map((person) => person.username).join(", ")}) · invite codes created: ${summary.invitesCreated} of ${INVITES.length} ` +
        `(${INVITES.map((invite) => invite.code).join(", ")}) · policy dev-1 · flags at their defaults where missing`,
    );
    // Does each sign-in of api/.env really open its account? Said per account, never the password.
    const rows = await handle.db
      .selectFrom("staff_users")
      .select(["username", "password_hash", "active", "must_change_password"])
      .where("username", "in", STAFF.map((person) => person.username))
      .execute();
    for (const person of STAFF) {
      const row = rows.find((candidate) => candidate.username === person.username);
      const opens = row?.password_hash ? await hasher.verify(passwords.get(person.username) ?? "", row.password_hash) : false;
      const state = !row ? "missing" : !row.active ? "DEACTIVATED" : !opens ? `does NOT open with ${person.passwordVar}` : row.must_change_password ? "opens, and must change its password" : "opens";
      console.log(`[seed] ${person.role.padEnd(10)} username "${person.username}", password in ${person.passwordVar}: ${state}`);
    }
    if (rows.some((row) => !row.active) || (await anyClosed(rows, passwords, hasher))) {
      console.log("[seed] to put the three accounts back to the values of api/.env: npm run seed -- --reset-passwords");
    }
  } finally {
    await handle.close();
  }
}

/** True when some seeded account no longer opens with the password of api/.env. */
async function anyClosed(
  rows: readonly { username: string; password_hash: string | null }[],
  passwords: ReadonlyMap<string, string>,
  hasher: { verify: (password: string, stored: string) => Promise<boolean> },
): Promise<boolean> {
  for (const row of rows) {
    if (!row.password_hash || !(await hasher.verify(passwords.get(row.username) ?? "", row.password_hash))) return true;
  }
  return false;
}

main().catch((error: unknown) => {
  console.error(`[seed] ${(error as Error).message}`);
  process.exit(1);
});
