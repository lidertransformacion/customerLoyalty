import { mkdtempSync, copyFileSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CONSENT_PURPOSES,
  GENDERS,
  LEDGER_KINDS,
  MEMBER_EVENT_TYPES,
  PROFILE_CONSENT_PURPOSES,
  IDENTITY_CONSENT_PURPOSES,
  IDENTITY_REASONS,
  ORDER_CANCEL_REASONS,
  ORDER_MODES,
  ORDER_PAYMENTS,
  ORDER_STATUSES,
  PRINTER_PAPERS,
  REDEMPTION_VOID_REASONS,
  REVERSAL_REASONS,
  STAFF_ROLES,
  TASTE_QUESTIONS,
  TOPUP_METHODS,
  TOPUP_STATUSES,
} from "@/src/contract/api";
import { FLAG_DEFAULTS } from "@/src/contract/flags";
import { FEEDBACK_TOPICS, REWARD_IDS, STAMP_FAMILIES, STORES } from "@/src/data/rules";

import { EXPECTED_SCHEMA_VERSION, migrate, readMigrations } from "../src/db/migrate";
import { createTestDatabase, type TestDatabase } from "./helpers/db";
import { TEST_SOURCE } from "./helpers/env";

const MIGRATIONS_DIR = TEST_SOURCE.MIGRATIONS_DIR ?? "";

let database: TestDatabase;
let memberId: string;
let staffId: string;

/** The SQLSTATE and message of a statement that must fail. */
async function failure(work: Promise<unknown>): Promise<{ code: string; message: string; constraint?: string }> {
  try {
    await work;
  } catch (error) {
    const pgError = error as { code?: string; message: string; constraint?: string };
    return { code: pgError.code ?? "", message: pgError.message, ...(pgError.constraint ? { constraint: pgError.constraint } : {}) };
  }
  throw new Error("the statement was expected to fail and did not");
}

async function newMember(): Promise<string> {
  const row = await database.db
    .insertInto("members")
    .values({ name: "Prueba", cedula_hmac: Buffer.from(crypto.getRandomValues(new Uint8Array(32))), cedula_last4: "1234", password_hash: "x" })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}

async function post(member: string, delta: number, balanceAfter: number, source: string, kind: "welcome" | "purchase" | "redemption" = "purchase") {
  return sql`
    INSERT INTO cereza_ledger (member_id, delta, balance_after, kind, source_type, source_id, actor_type, rule_version)
    VALUES (${member}, ${delta}, ${balanceAfter}, ${kind}, 'purchase', ${source}, 'system', 1)
  `.execute(database.db);
}

async function newPurchase(overrides: Record<string, unknown> = {}) {
  const values = {
    member_id: memberId,
    store_id: "calle-93",
    business_date: "2026-11-30",
    receipt_raw: "Orden 36725-033-0118",
    receipt_ref: "367250330118",
    amount_cop: 50_000,
    identified_by: "qr",
    staff_id: staffId,
    idempotency_key: crypto.randomUUID(),
    rule_version: 1,
    ...overrides,
  };
  return database.db
    .insertInto("purchases")
    .values(values as never)
    .returning(["id", "status", "business_date"])
    .executeTakeFirstOrThrow();
}

beforeAll(async () => {
  // the schema's own tests: as the owner, who meets the triggers (the service role meets the grants first)
  database = await createTestDatabase({ role: "owner", storesAsMigrated: true });
  memberId = await newMember();
  const staff = await database.db
    .insertInto("staff_users")
    .values({ username: "cajero.prueba", name: "Cajero", role: "cashier" })
    .returning("id")
    .executeTakeFirstOrThrow();
  staffId = staff.id;
});

afterAll(() => database.drop());

describe("migration runner", () => {
  it("applied every migration in order and recorded each with a checksum", async () => {
    const rows = await database.db.selectFrom("schema_migrations").selectAll().orderBy("version").execute();
    expect(rows).toHaveLength(readMigrations(MIGRATIONS_DIR).length);
    expect(rows.map((row) => row.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]);
    expect(rows[0]).toMatchObject({ version: 1, name: "init" });
    expect(rows[1]).toMatchObject({ version: 2, name: "dashboard_counter_profile" });
    expect(rows[2]).toMatchObject({ version: 3, name: "debt_receipts_roles" });
    expect(rows[3]).toMatchObject({ version: 4, name: "orders_comandas" });
    expect(rows[4]).toMatchObject({ version: 5, name: "taste_quiz" });
    expect(rows[5]).toMatchObject({ version: 6, name: "feedback_ai" });
    for (const row of rows) expect(row.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it("the build expects exactly the newest migration file", () => {
    const files = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith(".sql"));
    expect(EXPECTED_SCHEMA_VERSION).toBe(files.length);
    expect(readMigrations(MIGRATIONS_DIR).at(-1)?.version).toBe(EXPECTED_SCHEMA_VERSION);
  });

  it("running it again changes nothing", async () => {
    const result = await migrate({ connectionString: database.url, dir: MIGRATIONS_DIR });
    expect(result).toEqual({ applied: [], current: EXPECTED_SCHEMA_VERSION });
  });

  it("two runners at once take turns behind the advisory lock", async () => {
    const empty = await createTestDatabase({ migrated: false });
    try {
      const results = await Promise.all([
        migrate({ connectionString: empty.url, dir: MIGRATIONS_DIR }),
        migrate({ connectionString: empty.url, dir: MIGRATIONS_DIR }),
        migrate({ connectionString: empty.url, dir: MIGRATIONS_DIR }),
      ]);
      const files = readMigrations(MIGRATIONS_DIR).length;
      expect(results.map((result) => result.applied.length).sort()).toEqual([0, 0, files]);
      const rows = await empty.db.selectFrom("schema_migrations").selectAll().execute();
      expect(rows).toHaveLength(files);
    } finally {
      await empty.drop();
    }
  });

  it("refuses to continue when an applied migration was edited", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "loyalty-migrations-"));
    copyFileSync(path.join(MIGRATIONS_DIR, "0001_init.sql"), path.join(dir, "0001_init.sql"));
    writeFileSync(path.join(dir, "0001_init.sql"), `${readFileSync(path.join(dir, "0001_init.sql"), "utf8")}\n-- edited later\n`);
    await expect(migrate({ connectionString: database.url, dir })).rejects.toThrow(/edited after it was applied/);
  });

  it("a failing migration is rolled back whole and reports its file", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "loyalty-migrations-"));
    const existing = readMigrations(MIGRATIONS_DIR);
    for (const migration of existing) copyFileSync(path.join(MIGRATIONS_DIR, migration.file), path.join(dir, migration.file));
    const broken = `${String(existing.length + 1).padStart(4, "0")}_broken.sql`;
    writeFileSync(path.join(dir, broken), "CREATE TABLE half_done (id integer);\nSELECT 1 / 0;\n");
    await expect(migrate({ connectionString: database.url, dir })).rejects.toThrow(new RegExp(`${broken.replace(".", "\\.")} failed and was rolled back`));
    const table = await sql<{ found: string | null }>`SELECT to_regclass('half_done')::text AS found`.execute(database.db);
    expect(table.rows[0]?.found).toBeNull();
    const rows = await database.db.selectFrom("schema_migrations").select("version").orderBy("version").execute();
    expect(rows.map((row) => row.version)).toEqual(existing.map((migration) => migration.version));
  });

  it("refuses file names and numbering it does not understand", () => {
    const gap = mkdtempSync(path.join(tmpdir(), "loyalty-migrations-"));
    writeFileSync(path.join(gap, "0002_second.sql"), "SELECT 1;");
    expect(() => readMigrations(gap)).toThrow(/without gaps/);
    const named = mkdtempSync(path.join(tmpdir(), "loyalty-migrations-"));
    writeFileSync(path.join(named, "init.sql"), "SELECT 1;");
    expect(() => readMigrations(named)).toThrow(/NNNN_name\.sql/);
  });
});

describe("schema: every Monday table exists", () => {
  it("has the tables of the plan", async () => {
    const result = await sql<{ table_name: string }>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1
    `.execute(database.db);
    expect(result.rows.map((row) => row.table_name)).toEqual([
      "ai_batches",
      "ai_usage",
      "apple_pass_devices",
      "apple_pass_registrations",
      "audit_log",
      "auth_throttle",
      "bookings",
      "campaign_events",
      "campaigns",
      "cereza_ledger",
      "consents",
      "feature_flags",
      "feedback",
      "feedback_alerts",
      "feedback_analyses",
      "identity_events",
      "identity_sessions",
      "invite_codes",
      "login_codes",
      "member_ai_profiles",
      "member_contacts",
      "member_events",
      "member_tiers",
      "members",
      "order_counters",
      "order_events",
      "order_lines",
      "order_payments",
      "orders",
      "otp_requests",
      "password_resets",
      "payment_events",
      "phone_proofs",
      "policies",
      "product_ratings",
      "purchases",
      "push_devices",
      "redemptions",
      "reward_values",
      "schema_migrations",
      "sessions",
      "staff_stores",
      "staff_users",
      "stamps",
      "stores",
      "taste_answers",
      "tier_config_levels",
      "tier_configs",
      "tier_history",
      "topups",
      "wallet_ledger",
      "wallet_passes",
    ]);
  });

  it("does not have a column for the full cedula anywhere", async () => {
    const result = await sql<{ table_name: string; column_name: string }>`
      SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name ILIKE '%cedula%' ORDER BY 1, 2
    `.execute(database.db);
    expect(result.rows.map((row) => `${row.table_name}.${row.column_name}`)).toEqual([
      // 0011: a boolean (did the document's number hash to the account's), never a number
      "identity_sessions.cedula_match",
      "members.cedula_hmac",
      "members.cedula_last4",
      "staff_users.cedula_hmac",
    ]);
  });

  it("seeds the flags with exactly the Monday defaults of the contract", async () => {
    const rows = await database.db.selectFrom("feature_flags").select(["key", "enabled"]).execute();
    expect(Object.fromEntries(rows.map((row) => [row.key, row.enabled]))).toEqual(FLAG_DEFAULTS);
  });

  it("seeds every house the app knows (0001 and 0008), every one a pilot store (0014), Cartagena closed until it launches", async () => {
    const rows = await database.db.selectFrom("stores").select(["id", "pilot", "active", "city"]).orderBy("id").execute();
    expect(rows.map((row) => row.id)).toEqual(STORES.map((store) => store.id).sort());
    expect(rows.every((row) => row.pilot)).toBe(true);
    expect(rows.filter((row) => !row.active).map((row) => row.id)).toEqual(["getsemani"]);
    expect(rows.filter((row) => row.city === "Medellín").map((row) => row.id)).toEqual(["ciudad-del-rio", "laureles", "manila", "provenza"]);
  });

  it("accepts every value the contract lists and refuses anything else", async () => {
    const checks: [string, string, readonly string[]][] = [
      // 0002 widened it: the sign-up and settings purposes, and the optional details
      // 0011: and the biometric consent of identity verification
      ["consents", "purpose", [...CONSENT_PURPOSES, ...PROFILE_CONSENT_PURPOSES, ...IDENTITY_CONSENT_PURPOSES]],
      ["identity_sessions", "reason", IDENTITY_REASONS],
      ["cereza_ledger", "kind", LEDGER_KINDS],
      ["member_events", "type", MEMBER_EVENT_TYPES],
      ["purchases", "reversal_reason", REVERSAL_REASONS],
      ["staff_users", "role", STAFF_ROLES],
      ["redemptions", "reward_id", REWARD_IDS],
      ["stamps", "family", [...STAMP_FAMILIES, "welcome"]],
      ["members", "gender", GENDERS],
      ["redemptions", "initiated_by", ["member", "counter"]],
      ["redemptions", "presence_input", ["camera", "keyboard"]],
      ["redemptions", "void_reason", REDEMPTION_VOID_REASONS],
      ["reward_values", "reward_id", REWARD_IDS],
      // 0004: orders from the menu
      ["orders", "mode", ORDER_MODES],
      ["orders", "status", ORDER_STATUSES],
      ["orders", "cancel_reason", ORDER_CANCEL_REASONS],
      ["stores", "printer_paper", PRINTER_PAPERS],
      // 0018: an order paid from the phone
      ["orders", "payment", ORDER_PAYMENTS],
      ["orders", "payment_status", ["none", "pending", "paid", "failed"]],
    ];
    for (const [table, column, expected] of checks) {
      const result = await sql<{ definition: string }>`
        SELECT pg_get_constraintdef(c.oid) AS definition
          FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
         WHERE t.relname = ${table} AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE ${`%(${column} = ANY (ARRAY%`}
      `.execute(database.db);
      const definition = result.rows.map((row) => row.definition).join(" ");
      const found = [...definition.matchAll(/'([^']+)'::text/g)].map((match) => match[1]).sort();
      expect(found, `${table}.${column}`).toEqual([...expected].sort());
    }
  });

  it("0005: taste_answers takes the contract's questions, each with its own answers, and several answers per question", async () => {
    const result = await sql<{ name: string; definition: string }>`
      SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition
        FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
       WHERE t.relname = 'taste_answers' ORDER BY c.conname
    `.execute(database.db);
    const byName = Object.fromEntries(result.rows.map((row) => [row.name, row.definition]));
    const questions = [...(byName.taste_answers_question_check ?? "").matchAll(/'([^']+)'::text/g)].map((match) => match[1]).sort();
    expect(questions).toEqual(Object.keys(TASTE_QUESTIONS).sort());
    const pairs = byName.taste_answers_pair_check ?? "";
    for (const [question, answers] of Object.entries(TASTE_QUESTIONS)) {
      expect(pairs, question).toContain(`'${question}'::text`);
      for (const answer of answers) expect(pairs, `${question}.${answer}`).toContain(`'${answer}'::text`);
    }
    expect(byName.taste_answers_pkey).toBe("PRIMARY KEY (member_id, question, answer)");
  });

  it("0006: the topics an analysis may hold are the contract's, the flags are seeded off, and feedback is append-only", async () => {
    const result = await sql<{ definition: string }>`
      SELECT pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
       WHERE t.relname = 'feedback_analyses' AND pg_get_constraintdef(c.oid) LIKE '%topics%'
    `.execute(database.db);
    const topics = [...result.rows.map((row) => row.definition).join(" ").matchAll(/'([^']+)'::text/g)].map((match) => match[1]).sort();
    expect(topics).toEqual([...FEEDBACK_TOPICS].sort());
    const flags = await database.db.selectFrom("feature_flags").select(["key", "enabled"]).where("key", "in", ["ai_recommendations", "ai_sentiment"]).orderBy("key").execute();
    expect(flags).toEqual([
      { key: "ai_recommendations", enabled: false },
      { key: "ai_sentiment", enabled: false },
    ]);
    expect(await failure(sql`TRUNCATE feedback_alerts`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`TRUNCATE feedback_analyses`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`TRUNCATE ai_usage`.execute(database.db))).toMatchObject({ code: "23001" });
  });
});

describe("append-only books", () => {
  it("cereza_ledger rejects UPDATE, DELETE and TRUNCATE", async () => {
    const member = await newMember();
    await post(member, 100, 100, "append-only-1", "welcome");
    expect(await failure(sql`UPDATE cereza_ledger SET delta = 999 WHERE member_id = ${member}`.execute(database.db))).toMatchObject({
      code: "23001",
      message: expect.stringContaining("append-only table cereza_ledger: UPDATE is not allowed"),
    });
    expect(await failure(sql`DELETE FROM cereza_ledger WHERE member_id = ${member}`.execute(database.db))).toMatchObject({
      code: "23001",
      message: expect.stringContaining("DELETE is not allowed"),
    });
    expect(await failure(sql`TRUNCATE cereza_ledger`.execute(database.db))).toMatchObject({ code: "23001" });
    const rows = await database.db.selectFrom("cereza_ledger").select("delta").where("member_id", "=", member).execute();
    expect(rows).toEqual([{ delta: 100 }]);
  });

  it("consents rejects UPDATE, DELETE and TRUNCATE", async () => {
    await sql`INSERT INTO policies (version, data_policy_url, terms_url, effective_from) VALUES ('p1', 'https://x.test/a', 'https://x.test/b', now())`.execute(database.db);
    await database.db.insertInto("consents").values({ member_id: memberId, purpose: "terms", granted: true, policy_version: "p1", source: "signup" }).execute();
    expect(await failure(sql`UPDATE consents SET granted = false WHERE member_id = ${memberId}`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`DELETE FROM consents WHERE member_id = ${memberId}`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`TRUNCATE consents`.execute(database.db))).toMatchObject({ code: "23001" });
    // withdrawing is a new row; the view shows the answer in force
    await database.db.insertInto("consents").values({ member_id: memberId, purpose: "terms", granted: false, policy_version: "p1", source: "settings" }).execute();
    const current = await database.db.selectFrom("member_consents_current").selectAll().where("member_id", "=", memberId).execute();
    expect(current).toHaveLength(1);
    expect(current[0]).toMatchObject({ purpose: "terms", granted: false, source: "settings" });
    const history = await database.db.selectFrom("consents").select("id").where("member_id", "=", memberId).execute();
    expect(history).toHaveLength(2);
  });

  it("audit_log rejects UPDATE, DELETE and TRUNCATE", async () => {
    await sql`INSERT INTO audit_log (actor_type, action) VALUES ('system', 'flag.updated')`.execute(database.db);
    expect(await failure(sql`UPDATE audit_log SET action = 'x.y'`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`DELETE FROM audit_log`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`TRUNCATE audit_log`.execute(database.db))).toMatchObject({ code: "23001" });
    const count = await sql<{ n: number }>`SELECT count(*)::int AS n FROM audit_log`.execute(database.db);
    expect(count.rows[0]?.n).toBe(1);
  });

  it("a published policy version is never rewritten", async () => {
    expect(await failure(sql`UPDATE policies SET terms_url = 'https://x.test/other' WHERE version = 'p1'`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`DELETE FROM policies WHERE version = 'p1'`.execute(database.db))).toMatchObject({ code: "23001" });
  });
});

describe("the balance", () => {
  it("can never go below zero: the cerezas >= 0 check", async () => {
    const member = await newMember();
    await post(member, 30, 30, "check-1");
    // A row that continues the ledger correctly but would land below zero. The row's own
    // CHECK (balance_after >= 0) says no before the cached balance is touched; CHECK (cerezas >= 0)
    // on members stands behind it.
    expect(await failure(post(member, -50, -20, "check-2", "redemption"))).toMatchObject({
      code: "23514",
      constraint: "cereza_ledger_balance_after_check",
    });
    const checks = await sql<{ conname: string; definition: string }>`
      SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
       WHERE conname IN ('members_cerezas_check', 'cereza_ledger_balance_after_check') ORDER BY conname
    `.execute(database.db);
    expect(checks.rows).toEqual([
      { conname: "cereza_ledger_balance_after_check", definition: "CHECK ((balance_after >= 0))" },
      { conname: "members_cerezas_check", definition: "CHECK ((cerezas >= 0))" },
    ]);
    // nothing of the refused movement stayed behind
    const ledger = await database.db.selectFrom("cereza_ledger").select("delta").where("member_id", "=", member).execute();
    expect(ledger).toEqual([{ delta: 30 }]);
    const row = await database.db.selectFrom("members").select("cerezas").where("id", "=", member).executeTakeFirstOrThrow();
    expect(row.cerezas).toBe(30);
  });

  it("moves only through the ledger: a direct UPDATE is refused", async () => {
    const member = await newMember();
    expect(await failure(sql`UPDATE members SET cerezas = 5000 WHERE id = ${member}`.execute(database.db))).toMatchObject({
      code: "23001",
      message: expect.stringContaining("changes only through cereza_ledger"),
    });
    expect(await failure(sql`UPDATE members SET cerezas = -1 WHERE id = ${member}`.execute(database.db))).toMatchObject({ code: "23001" });
    // other columns are free, and setting the same balance is not a change
    await sql`UPDATE members SET name = 'Otro', cerezas = cerezas WHERE id = ${member}`.execute(database.db);
  });

  it("a member cannot be created with cerezas already in the account", async () => {
    expect(
      await failure(
        sql`INSERT INTO members (cedula_hmac, password_hash, cerezas) VALUES (${Buffer.alloc(32, 7)}, 'x', 500)`.execute(database.db),
      ),
    ).toMatchObject({ code: "23001", message: expect.stringContaining("starts at zero") });
  });

  it("each ledger row must continue the balance exactly, and the cached balance follows", async () => {
    const member = await newMember();
    await post(member, 100, 100, "chain-1", "welcome");
    await post(member, 50, 150, "chain-2");
    expect(await failure(post(member, 20, 999, "chain-3"))).toMatchObject({ code: "23514", message: expect.stringContaining("ledger out of step") });
    expect(await failure(post(member, 20, 120, "chain-4"))).toMatchObject({ code: "23514" });
    await post(member, -150, 0, "chain-5", "redemption");
    const row = await database.db.selectFrom("members").select("cerezas").where("id", "=", member).executeTakeFirstOrThrow();
    expect(row.cerezas).toBe(0);
    const ledger = await database.db.selectFrom("cereza_ledger").select(["delta", "balance_after"]).where("member_id", "=", member).orderBy("id").execute();
    expect(ledger).toEqual([
      { delta: 100, balance_after: 100 },
      { delta: 50, balance_after: 150 },
      { delta: -150, balance_after: 0 },
    ]);
  });

  it("the same source never posts twice, and a zero movement is not a movement", async () => {
    const member = await newMember();
    await post(member, 10, 10, "dup-1");
    expect(await failure(post(member, 10, 20, "dup-1"))).toMatchObject({
      code: "23505",
      constraint: "cereza_ledger_source_type_source_id_kind_seq_key",
    });
    expect(await failure(post(member, 0, 10, "dup-2"))).toMatchObject({ code: "23514" });
    expect(await failure(post(crypto.randomUUID(), 10, 10, "dup-3"))).toMatchObject({ code: "23503" });
  });

  it("a replayed source with ON CONFLICT DO NOTHING leaves the balance alone", async () => {
    // The idiom the seed and the bootstrap use for "insert unless it is there". On the ledger it
    // must never move the cached balance without writing a row: with the balance update in a
    // BEFORE trigger it did (the trigger's UPDATE survived the skipped insert).
    const member = await newMember();
    const replay = (balanceAfter: number) =>
      sql`
        INSERT INTO cereza_ledger (member_id, delta, balance_after, kind, source_type, source_id, actor_type, rule_version)
        VALUES (${member}, 100, ${balanceAfter}, 'purchase', 'purchase', 'adj-key-1', 'system', 1)
        ON CONFLICT (source_type, source_id, kind, seq) DO NOTHING
      `.execute(database.db);
    const state = async () => {
      const balance = (await database.db.selectFrom("members").select("cerezas").where("id", "=", member).executeTakeFirstOrThrow()).cerezas;
      const ledger = await sql<{ rows: number; total: number }>`SELECT count(*)::int AS rows, coalesce(sum(delta), 0)::int AS total FROM cereza_ledger WHERE member_id = ${member}`.execute(database.db);
      return { balance, ...ledger.rows[0] };
    };
    expect(Number((await replay(100)).numAffectedRows)).toBe(1);
    expect(await state()).toEqual({ balance: 100, rows: 1, total: 100 });
    // the replay written as if the first had not happened: skipped, and nothing moves
    expect(Number((await replay(200)).numAffectedRows)).toBe(0);
    expect(await state()).toEqual({ balance: 100, rows: 1, total: 100 });
    expect(Number((await replay(200)).numAffectedRows)).toBe(0);
    expect(await state()).toEqual({ balance: 100, rows: 1, total: 100 });
    // the replay with the balance it had the first time is out of step and refused outright
    expect(await failure(replay(100))).toMatchObject({ code: "23514", message: expect.stringContaining("ledger out of step") });
    expect(await state()).toEqual({ balance: 100, rows: 1, total: 100 });
  });

  it("the balance is moved by an AFTER trigger and checked by a BEFORE trigger", async () => {
    const triggers = await sql<{ tgname: string; timing: string }>`
      SELECT tgname, CASE WHEN tgtype & 2 = 2 THEN 'BEFORE' ELSE 'AFTER' END AS timing
        FROM pg_trigger WHERE tgrelid = 'cereza_ledger'::regclass AND NOT tgisinternal AND tgtype & 4 = 4 ORDER BY tgname
    `.execute(database.db);
    expect(triggers.rows).toEqual([
      { tgname: "cereza_ledger_apply", timing: "AFTER" },
      { tgname: "cereza_ledger_check", timing: "BEFORE" },
      // 0010: queues the member's Wallet card (an UPDATE of wallet_passes, never of the balance)
      { tgname: "cereza_ledger_wallet_pass", timing: "AFTER" },
    ]);
  });

  it("writers that never lock first still end with the balance equal to the ledger, and none deadlocks", async () => {
    const member = await newMember();
    await post(member, 100, 100, "race-seed", "welcome");
    const spend = async (index: number): Promise<string> => {
      const client = new pg.Client({ connectionString: database.url });
      await client.connect();
      try {
        // read without a lock, then insert: the trigger must serialise these by itself
        await client.query("BEGIN");
        const read = await client.query<{ cerezas: number }>("SELECT cerezas FROM members WHERE id = $1", [member]);
        await client.query(
          `INSERT INTO cereza_ledger (member_id, delta, balance_after, kind, source_type, source_id, actor_type, rule_version)
           VALUES ($1, -30, $2, 'redemption', 'redemption', $3, 'system', 1)`,
          [member, (read.rows[0]?.cerezas ?? 0) - 30, `race-${index}`],
        );
        await client.query("COMMIT");
        return "spent";
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        return (error as { code?: string }).code ?? "error";
      } finally {
        await client.end();
      }
    };
    // sixteen connections at once: enough to race, few enough to share the server with other runs
    const results = await Promise.all(Array.from({ length: 16 }, (_unused, index) => spend(index)));
    expect(results).not.toContain("40P01");
    const spent = results.filter((result) => result === "spent").length;
    expect(spent).toBeGreaterThanOrEqual(1);
    expect(spent).toBeLessThanOrEqual(3);
    const balance = (await database.db.selectFrom("members").select("cerezas").where("id", "=", member).executeTakeFirstOrThrow()).cerezas;
    const total = await sql<{ total: number }>`SELECT sum(delta)::int AS total FROM cereza_ledger WHERE member_id = ${member}`.execute(database.db);
    expect(balance).toBe(100 - spent * 30);
    expect(total.rows[0]?.total).toBe(balance);
  });

  it("holding a member's balance does not hold up rows that merely point at the member", async () => {
    const member = await newMember();
    const holder = new pg.Client({ connectionString: database.url });
    await holder.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM members WHERE id = $1 FOR NO KEY UPDATE", [member]);
      const started = Date.now();
      // a usage event: its foreign key takes FOR KEY SHARE on the member, which NO KEY UPDATE lets through
      await sql`INSERT INTO member_events (event_id, member_id, type, occurred_at) VALUES (${crypto.randomUUID()}, ${member}, 'app_open', now())`.execute(database.db);
      expect(Date.now() - started).toBeLessThan(500);
    } finally {
      await holder.query("ROLLBACK");
      await holder.end();
    }
  });

  it("an adjustment without its reason is refused", async () => {
    const member = await newMember();
    expect(
      await failure(
        sql`INSERT INTO cereza_ledger (member_id, delta, balance_after, kind, source_type, source_id, actor_type, rule_version)
            VALUES (${member}, 10, 10, 'adjustment', 'adjustment', 'adj-1', 'staff', 1)`.execute(database.db),
      ),
    ).toMatchObject({ code: "23514" });
  });
});

describe("purchases", () => {
  it("a receipt earns once per country while it stands", async () => {
    await newPurchase({ receipt_ref: "100000000001" });
    // the same receipt at another store, for another member, by another cashier's device
    const other = await newMember();
    expect(await failure(newPurchase({ receipt_ref: "100000000001", store_id: "zona-g", member_id: other }))).toMatchObject({
      code: "23505",
      constraint: "purchases_receipt_uq",
    });
  });

  it("reversing a purchase frees its receipt number", async () => {
    const first = await newPurchase({ receipt_ref: "100000000002" });
    await database.db
      .updateTable("purchases")
      .set({ status: "reversed", reversed_at: new Date(), reversed_by: staffId, reversal_reason: "wrong_member" })
      .where("id", "=", first.id)
      .execute();
    const again = await newPurchase({ receipt_ref: "100000000002" });
    expect(again.status).toBe("posted");
    expect(await failure(newPurchase({ receipt_ref: "100000000002" }))).toMatchObject({ constraint: "purchases_receipt_uq" });
  });

  it("a receipt reference is a whole order number in its one spelling: digits, no leading zero, never a fragment", async () => {
    for (const bad of ["36725-033-0118", "Orden 367250330118", "ABC", "123", "", "0367250330118", "0330118", "0118", "1234567", "1".repeat(25)]) {
      expect(await failure(newPurchase({ receipt_ref: bad })), bad).toMatchObject({ code: "23514" });
    }
    expect((await newPurchase({ receipt_ref: "36703301" })).status).toBe("posted");
    expect((await newPurchase({ receipt_ref: "367250330118" })).status).toBe("posted");
  });

  it("an idempotency key registers once", async () => {
    const key = crypto.randomUUID();
    await newPurchase({ receipt_ref: "100000000003", idempotency_key: key });
    expect(await failure(newPurchase({ receipt_ref: "100000000004", idempotency_key: key }))).toMatchObject({
      code: "23505",
      constraint: "purchases_idempotency_key_key",
    });
  });

  it("keeps nonsense amounts out and a reversal whole", async () => {
    expect(await failure(newPurchase({ receipt_ref: "100000000005", amount_cop: 0 }))).toMatchObject({ code: "23514" });
    expect(await failure(newPurchase({ receipt_ref: "100000000005", amount_cop: 10_000, grain_amount_cop: 20_000 }))).toMatchObject({ code: "23514" });
    expect(await failure(newPurchase({ receipt_ref: "100000000005", identified_by: "guess" }))).toMatchObject({ code: "23514" });
    const purchase = await newPurchase({ receipt_ref: "100000000006" });
    // reversed without saying who or why
    expect(await failure(sql`UPDATE purchases SET status = 'reversed', reversed_at = now() WHERE id = ${purchase.id}`.execute(database.db))).toMatchObject({ code: "23514" });
  });

  it("returns a business date as plain text, not shifted by a time zone", async () => {
    const purchase = await newPurchase({ receipt_ref: "100000000007", business_date: "2026-11-30" });
    expect(purchase.business_date).toBe("2026-11-30");
  });
});

describe("stamps and redemptions", () => {
  const stamp = (member: string, key: string, earned: string, fresh: string) =>
    sql`INSERT INTO stamps (member_id, family, stamp_key, earned_at, fresh_until, rule_version)
        VALUES (${member}, 'place', ${key}, ${earned}, ${fresh}, 1)`.execute(database.db);

  it("one live stamp per key per twelve months, by the database itself", async () => {
    const member = await newMember();
    await stamp(member, "place:calle-93", "2026-11-30T15:00:00Z", "2027-11-30T15:00:00Z");
    expect(await failure(stamp(member, "place:calle-93", "2027-03-01T15:00:00Z", "2028-03-01T15:00:00Z"))).toMatchObject({ code: "23P01" });
    // another house, or the same house a year later, is a new first time
    await stamp(member, "place:zona-g", "2027-03-01T15:00:00Z", "2028-03-01T15:00:00Z");
    await stamp(member, "place:calle-93", "2027-11-30T15:00:00Z", "2028-11-30T15:00:00Z");
    // a revoked stamp does not block the next one
    const other = await newMember();
    await stamp(other, "place:calle-93", "2026-11-30T15:00:00Z", "2027-11-30T15:00:00Z");
    await sql`UPDATE stamps SET revoked_at = now(), revoked_reason = 'purchase_reversed' WHERE member_id = ${other}`.execute(database.db);
    await stamp(other, "place:calle-93", "2026-12-01T15:00:00Z", "2027-12-01T15:00:00Z");
  });

  it("one reward waiting per member", async () => {
    const member = await newMember();
    const hold = () =>
      sql`INSERT INTO redemptions (member_id, reward_id, cost, idempotency_key, expires_at, rule_version)
          VALUES (${member}, 'invite', 150, ${crypto.randomUUID()}, now() + interval '10 minutes', 1)`.execute(database.db);
    await hold();
    expect(await failure(hold())).toMatchObject({ code: "23505", constraint: "redemptions_one_held" });
    await sql`UPDATE redemptions SET status = 'released', closed_at = now() WHERE member_id = ${member}`.execute(database.db);
    await hold();
    // consumed needs who and when
    expect(await failure(sql`UPDATE redemptions SET status = 'consumed' WHERE member_id = ${member} AND status = 'held'`.execute(database.db))).toMatchObject({ code: "23514" });
  });
});

describe("members, staff, sessions and invites", () => {
  it("one account per cedula per country", async () => {
    const hmac = Buffer.alloc(32, 9);
    await sql`INSERT INTO members (cedula_hmac, password_hash) VALUES (${hmac}, 'x')`.execute(database.db);
    expect(await failure(sql`INSERT INTO members (cedula_hmac, password_hash) VALUES (${hmac}, 'y')`.execute(database.db))).toMatchObject({
      code: "23505",
      constraint: "members_cedula_uq",
    });
    expect(await failure(sql`INSERT INTO members (cedula_hmac, password_hash) VALUES (${Buffer.alloc(8)}, 'y')`.execute(database.db))).toMatchObject({ code: "23514" });
  });

  it("verification level is 0, 1 or 2, and level 1 says when the cedula was seen", async () => {
    const member = await newMember();
    expect(await failure(sql`UPDATE members SET verification_level = 3 WHERE id = ${member}`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`UPDATE members SET verification_level = 1 WHERE id = ${member}`.execute(database.db))).toMatchObject({ code: "23514" });
    await sql`UPDATE members SET verification_level = 1, id_seen_at = now(), id_seen_by = ${staffId} WHERE id = ${member}`.execute(database.db);
  });

  it("usernames are unique whatever the case and stored lower case", async () => {
    expect(await failure(sql`INSERT INTO staff_users (username, name, role) VALUES ('CAJERO.PRUEBA', 'Otro', 'cashier')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`INSERT INTO staff_users (username, name, role) VALUES ('cajero.prueba', 'Otro', 'cashier')`.execute(database.db))).toMatchObject({ code: "23505" });
    expect(await failure(sql`INSERT INTO staff_users (username, name, role) VALUES ('jefe', 'Otro', 'owner')`.execute(database.db))).toMatchObject({ code: "23514" });
  });

  it("a session belongs to a member or to a staff member, never both or neither", async () => {
    const base = sql`now() + interval '1 hour'`;
    expect(
      await failure(
        sql`INSERT INTO sessions (token_hash, subject_type, idle_expires_at, absolute_expires_at) VALUES (${Buffer.alloc(32, 1)}, 'member', ${base}, ${base})`.execute(database.db),
      ),
    ).toMatchObject({ code: "23514" });
    expect(
      await failure(
        sql`INSERT INTO sessions (token_hash, subject_type, member_id, staff_id, idle_expires_at, absolute_expires_at)
            VALUES (${Buffer.alloc(32, 2)}, 'member', ${memberId}, ${staffId}, ${base}, ${base})`.execute(database.db),
      ),
    ).toMatchObject({ code: "23514" });
    expect(
      await failure(
        sql`INSERT INTO sessions (token_hash, subject_type, member_id, store_id, idle_expires_at, absolute_expires_at)
            VALUES (${Buffer.alloc(32, 3)}, 'member', ${memberId}, 'calle-93', ${base}, ${base})`.execute(database.db),
      ),
    ).toMatchObject({ code: "23514" });
  });

  it("an invite code cannot be used more often than it allows, even in a race", async () => {
    await sql`INSERT INTO invite_codes (code, label, max_uses) VALUES ('UNO-SOLO', 'Prueba', 1)`.execute(database.db);
    await sql`UPDATE invite_codes SET uses = uses + 1 WHERE code = 'UNO-SOLO'`.execute(database.db);
    expect(await failure(sql`UPDATE invite_codes SET uses = uses + 1 WHERE code = 'UNO-SOLO'`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`INSERT INTO invite_codes (code, label, max_uses) VALUES ('minusculas', 'Prueba', 1)`.execute(database.db))).toMatchObject({ code: "23514" });
  });

  it("a contact is a phone in E.164 or a lower-case email, one of each kind", async () => {
    const contact = (kind: string, value: string) =>
      sql`INSERT INTO member_contacts (member_id, kind, value) VALUES (${memberId}, ${kind}, ${value})`.execute(database.db);
    await contact("phone", "+573001234567");
    await contact("email", "laura@example.com");
    expect(await failure(contact("phone", "+573009999999"))).toMatchObject({ code: "23505", constraint: "member_contacts_one_live" });
    await sql`UPDATE member_contacts SET removed_at = now() WHERE member_id = ${memberId} AND kind = 'phone'`.execute(database.db);
    await contact("phone", "+573009999999");
    const other = await newMember();
    const bad = (kind: string, value: string) => sql`INSERT INTO member_contacts (member_id, kind, value) VALUES (${other}, ${kind}, ${value})`.execute(database.db);
    for (const [kind, value] of [["phone", "3001234567"], ["phone", "+57 300 123 4567"], ["email", "Laura@Example.com"], ["email", "no-at-sign"], ["fax", "+573001234567"]] as const) {
      expect(await failure(bad(kind, value)), `${kind} ${value}`).toMatchObject({ code: "23514" });
    }
  });
});

describe("0002: dashboard, counter redemption, profile details", () => {
  it("applies to a database that already has 0001 and rows, and gives the old redemptions the seed's value", async () => {
    const only0001 = mkdtempSync(path.join(tmpdir(), "loyalty-migrations-"));
    copyFileSync(path.join(MIGRATIONS_DIR, "0001_init.sql"), path.join(only0001, "0001_init.sql"));
    const old = await createTestDatabase({ migrated: false });
    try {
      expect(await migrate({ connectionString: old.url, dir: only0001 })).toEqual({ applied: [1], current: 1 });
      const member = await sql<{ id: string }>`
        INSERT INTO members (name, cedula_hmac, cedula_last4, password_hash) VALUES ('Ana-María Gómez', ${Buffer.alloc(32, 4)}, '4321', 'x') RETURNING id
      `.execute(old.db);
      const memberId = member.rows[0]?.id ?? "";
      await sql`
        INSERT INTO redemptions (member_id, reward_id, cost, idempotency_key, expires_at, rule_version)
        VALUES (${memberId}, 'cappuccino', 300, ${crypto.randomUUID()}, now() + interval '10 minutes', 1)
      `.execute(old.db);

      expect(await migrate({ connectionString: old.url, dir: MIGRATIONS_DIR })).toEqual({ applied: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22], current: 22 });
      const redemption = await old.db.selectFrom("redemptions").selectAll().where("member_id", "=", memberId).executeTakeFirstOrThrow();
      expect(redemption).toMatchObject({ initiated_by: "member", value_cop: 12_500, cost_cop: null, presence_proof: null, voided_at: null });
      const row = await old.db.selectFrom("members").select(["name_folded", "gender", "birth_year", "demographics_asked_at"]).where("id", "=", memberId).executeTakeFirstOrThrow();
      expect(row).toEqual({ name_folded: " ana maria gomez", gender: null, birth_year: null, demographics_asked_at: null });
    } finally {
      await old.drop();
    }
  });

  it("lbt_fold: lower case, no accents, every run of non-letters one space", async () => {
    const fold = async (text: string) => (await sql<{ f: string }>`SELECT lbt_fold(${text}) AS f`.execute(database.db)).rows[0]?.f;
    expect(await fold("Ana-María")).toBe("ana maria");
    expect(await fold("MUÑOZ")).toBe("munoz");
    expect(await fold("Ñandú Pérez")).toBe("nandu perez");
    expect(await fold("O'Brien")).toBe("o brien");
    expect(await fold("  José   Ángel.  ")).toBe("jose angel");
    // a wildcard typed into a search box never survives the fold
    expect(await fold("la%u_ra")).toBe("la u ra");
    expect((await sql<{ f: string | null }>`SELECT lbt_fold(NULL) AS f`.execute(database.db)).rows[0]?.f).toBeNull();
  });

  it("the folded name is kept by the database itself, with a leading space for word prefixes", async () => {
    const id = await newMember();
    await sql`UPDATE members SET name = 'Laura Gómez-Muñoz' WHERE id = ${id}`.execute(database.db);
    const row = await database.db.selectFrom("members").select("name_folded").where("id", "=", id).executeTakeFirstOrThrow();
    expect(row.name_folded).toBe(" laura gomez munoz");
    expect(await failure(sql`UPDATE members SET name_folded = 'x' WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "428C9" });
    const found = await sql<{ id: string }>`SELECT id FROM members WHERE name_folded LIKE '% ' || lbt_fold('MUÑ') || '%'`.execute(database.db);
    expect(found.rows.map((r) => r.id)).toContain(id);
  });

  it("a deleted account keeps no gender or birth year, and the answers are what the contract lists", async () => {
    const id = await newMember();
    await sql`UPDATE members SET gender = 'woman', birth_year = 1990 WHERE id = ${id}`.execute(database.db);
    expect(await failure(sql`UPDATE members SET gender = 'female' WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`UPDATE members SET birth_year = 1850 WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(
      await failure(sql`UPDATE members SET status = 'deleted', deleted_at = now(), name = NULL WHERE id = ${id}`.execute(database.db)),
    ).toMatchObject({ code: "23514", constraint: "members_deleted_no_details" });
    await sql`UPDATE members SET status = 'deleted', deleted_at = now(), name = NULL, gender = NULL, birth_year = NULL WHERE id = ${id}`.execute(database.db);
  });

  it("consents take the demographics purpose", async () => {
    await makePolicyRow("p-0002");
    await database.db.insertInto("consents").values({ member_id: memberId, purpose: "demographics", granted: true, policy_version: "p-0002", source: "settings" }).execute();
    expect(
      await failure(sql`INSERT INTO consents (member_id, purpose, granted, policy_version, source) VALUES (${memberId}, 'gender', true, 'p-0002', 'settings')`.execute(database.db)),
    ).toMatchObject({ code: "23514" });
  });

  it("reward_values: seeded with the menu prices, provisional, append-only; the newest row is in force", async () => {
    const current = await database.db.selectFrom("reward_values_current").selectAll().orderBy("reward_id").execute();
    expect(current.map((row) => [row.reward_id, row.menu_price_cop, row.cost_cop, row.set_by])).toEqual([
      ["bagPaz", 44_100, null, null],
      ["cappuccino", 12_500, null, null],
      ["invite", 12_500, null, null],
      // 0012: the welcome experience, a placeholder price nobody confirmed
      ["welcome", 16_000, null, null],
    ]);
    expect(await failure(sql`UPDATE reward_values SET menu_price_cop = 1`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`DELETE FROM reward_values`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`TRUNCATE reward_values`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`INSERT INTO reward_values (reward_id, menu_price_cop) VALUES ('latte', 9000)`.execute(database.db))).toMatchObject({ code: "23514" });
    await database.db.insertInto("reward_values").values({ reward_id: "cappuccino", menu_price_cop: 13_500, cost_cop: 4_000, set_by: staffId }).execute();
    const cappuccino = await database.db.selectFrom("reward_values_current").selectAll().where("reward_id", "=", "cappuccino").executeTakeFirstOrThrow();
    expect(cappuccino).toMatchObject({ menu_price_cop: 13_500, cost_cop: 4_000, set_by: staffId });
  });

  it("a redemption started at the till is born consumed with its proof; one code pays for one reward", async () => {
    const member = await newMember();
    await post(member, 1000, 1000, `till-${member}`, "welcome");
    const proof = Buffer.alloc(16, 3);
    const atTill = (key: string, overrides: { proof?: Buffer | null; input?: string | null; status?: string } = {}) =>
      sql`INSERT INTO redemptions (member_id, reward_id, cost, idempotency_key, expires_at, rule_version, status, consumed_at, consumed_by, consumed_store_id,
                                   initiated_by, presence_proof, presence_input)
          VALUES (${member}, 'invite', 150, ${key}, now() + interval '10 minutes', 2, ${overrides.status ?? "consumed"},
                  ${overrides.status === "held" ? null : new Date()}, ${overrides.status === "held" ? null : staffId}, 'calle-93',
                  'counter', ${overrides.proof === undefined ? proof : overrides.proof}, ${overrides.input === undefined ? "camera" : overrides.input})`.execute(database.db);
    await atTill(crypto.randomUUID());
    expect(await failure(atTill(crypto.randomUUID()))).toMatchObject({ code: "23505", constraint: "redemptions_presence_uq" });
    // a till redemption has its proof and its input, and is never a hold
    expect(await failure(atTill(crypto.randomUUID(), { proof: null }))).toMatchObject({ constraint: "redemptions_counter_shape" });
    expect(await failure(atTill(crypto.randomUUID(), { proof: Buffer.alloc(16, 4), input: null }))).toMatchObject({ constraint: "redemptions_counter_shape" });
    expect(await failure(atTill(crypto.randomUUID(), { proof: Buffer.alloc(16, 5), status: "held" }))).toMatchObject({ constraint: "redemptions_counter_shape" });
    expect(await failure(atTill(crypto.randomUUID(), { proof: Buffer.alloc(8, 6) }))).toMatchObject({ code: "23514" });
  });

  it("a void says who, when and why, and only on a consumed redemption", async () => {
    const member = await newMember();
    const held = await sql<{ id: string }>`
      INSERT INTO redemptions (member_id, reward_id, cost, idempotency_key, expires_at, rule_version)
      VALUES (${member}, 'invite', 150, ${crypto.randomUUID()}, now() + interval '10 minutes', 2) RETURNING id
    `.execute(database.db);
    const id = held.rows[0]?.id ?? "";
    expect(
      await failure(sql`UPDATE redemptions SET voided_at = now(), voided_by = ${staffId}, void_reason = 'other' WHERE id = ${id}`.execute(database.db)),
    ).toMatchObject({ constraint: "redemptions_void_shape" });
    await sql`UPDATE redemptions SET status = 'consumed', consumed_at = now(), consumed_by = ${staffId}, consumed_store_id = 'calle-93' WHERE id = ${id}`.execute(database.db);
    expect(await failure(sql`UPDATE redemptions SET voided_at = now() WHERE id = ${id}`.execute(database.db))).toMatchObject({ constraint: "redemptions_void_shape" });
    expect(
      await failure(sql`UPDATE redemptions SET voided_at = now(), voided_by = ${staffId}, void_reason = 'changed_mind' WHERE id = ${id}`.execute(database.db)),
    ).toMatchObject({ code: "23514" });
    await sql`UPDATE redemptions SET voided_at = now(), voided_by = ${staffId}, void_reason = 'wrong_reward' WHERE id = ${id}`.execute(database.db);
  });

  it("analytics_visit_days: one row per member and business date, whatever the stores; reversed and test accounts left out", async () => {
    const member = await newMember();
    const testMember = await newMember();
    await sql`UPDATE members SET is_test = true WHERE id = ${testMember}`.execute(database.db);
    const buy = (who: string, store: string, date: string, amount: number, receipt: string) =>
      newPurchase({ member_id: who, store_id: store, business_date: date, amount_cop: amount, receipt_ref: receipt });
    await buy(member, "calle-93", "2026-12-01", 10_000, "200000000001");
    await buy(member, "zona-g", "2026-12-01", 20_000, "200000000002");
    await buy(member, "calle-93", "2026-12-02", 5_000, "200000000003");
    const reversed = await buy(member, "calle-93", "2026-12-03", 7_000, "200000000004");
    await database.db
      .updateTable("purchases")
      .set({ status: "reversed", reversed_at: new Date(), reversed_by: staffId, reversal_reason: "refund" })
      .where("id", "=", reversed.id)
      .execute();
    await buy(testMember, "calle-93", "2026-12-01", 9_000, "200000000005");

    const days = await database.db.selectFrom("analytics_visit_days").selectAll().where("member_id", "in", [member, testMember]).orderBy("business_date").execute();
    expect(days.map((day) => [day.business_date, day.purchases, Number(day.amount_cop), day.first_store_id])).toEqual([
      ["2026-12-01", 2, 30_000, "calle-93"],
      ["2026-12-02", 1, 5_000, "calle-93"],
    ]);
    const perStore = await database.db.selectFrom("analytics_store_visit_days").selectAll().where("member_id", "=", member).orderBy("business_date").orderBy("store_id").execute();
    expect(perStore.map((day) => [day.business_date, day.store_id, day.purchases])).toEqual([
      ["2026-12-01", "calle-93", 1],
      ["2026-12-01", "zona-g", 1],
      ["2026-12-02", "calle-93", 1],
    ]);
  });
});

async function makePolicyRow(version: string): Promise<void> {
  await sql`INSERT INTO policies (version, data_policy_url, terms_url, effective_from) VALUES (${version}, 'https://x.test/a', 'https://x.test/b', now())
            ON CONFLICT (version) DO NOTHING`.execute(database.db);
}

describe("0003: debt, receipts, the service role", () => {
  it("applies to a database that already has 0002 and rows: old shortfalls burn their receipt, the books owe nothing", async () => {
    const upTo0002 = mkdtempSync(path.join(tmpdir(), "loyalty-migrations-"));
    for (const file of ["0001_init.sql", "0002_dashboard_counter_profile.sql"]) copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(upTo0002, file));
    const old = await createTestDatabase({ migrated: false });
    try {
      expect(await migrate({ connectionString: old.url, dir: upTo0002 })).toEqual({ applied: [1, 2], current: 2 });
      const member = await sql<{ id: string }>`
        INSERT INTO members (name, cedula_hmac, cedula_last4, password_hash) VALUES ('Ana Gómez', ${Buffer.alloc(32, 7)}, '4321', 'x') RETURNING id
      `.execute(old.db);
      const memberId = member.rows[0]?.id ?? "";
      const staff = await sql<{ id: string }>`INSERT INTO staff_users (username, name, role) VALUES ('cajera', 'Cajera', 'cashier') RETURNING id`.execute(old.db);
      const staffId = staff.rows[0]?.id ?? "";
      await sql`INSERT INTO cereza_ledger (member_id, delta, balance_after, kind, source_type, source_id, actor_type, rule_version) VALUES (${memberId}, 100, 100, 'welcome', 'signup', ${memberId}, 'system', 2)`.execute(old.db);
      const purchase = (receipt: string, status: "posted" | "reversed", shortfall: number | null) => sql`
        INSERT INTO purchases (member_id, store_id, business_date, receipt_raw, receipt_ref, amount_cop, identified_by, staff_id, idempotency_key, rule_version,
                               status, reversed_at, reversed_by, reversal_reason, reversal_shortfall)
        VALUES (${memberId}, 'calle-93', current_date, ${receipt}, ${receipt}, 50000, 'qr', ${staffId}, ${crypto.randomUUID()}, 2,
                ${status}, ${status === "reversed" ? new Date() : null}, ${status === "reversed" ? staffId : null}, ${status === "reversed" ? "refund" : null}, ${shortfall})
      `.execute(old.db);
      await purchase("367250330118", "reversed", 50); // a shortfall, receipt never used again: burnt
      await purchase("367250330119", "reversed", 50); // a shortfall, and the receipt registered again since:
      await purchase("367250330119", "posted", null); //   the standing one stays, nothing is burnt
      await purchase("367250330120", "reversed", 0);

      expect(await migrate({ connectionString: old.url, dir: MIGRATIONS_DIR })).toEqual({ applied: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22], current: 22 });
      const rows = await old.db.selectFrom("purchases").select(["receipt_ref", "status", "receipt_burnt"]).orderBy("receipt_ref").orderBy("status").execute();
      expect(rows).toEqual([
        { receipt_ref: "367250330118", status: "reversed", receipt_burnt: true },
        { receipt_ref: "367250330119", status: "posted", receipt_burnt: false },
        { receipt_ref: "367250330119", status: "reversed", receipt_burnt: false },
        { receipt_ref: "367250330120", status: "reversed", receipt_burnt: false },
      ]);
      // the burnt receipt is refused by the index itself
      expect(await failure(purchase("367250330118", "posted", null))).toMatchObject({ code: "23505", constraint: "purchases_receipt_uq" });
      expect(await old.db.selectFrom("members").select(["cerezas", "debt"]).where("id", "=", memberId).executeTakeFirstOrThrow()).toEqual({ cerezas: 100, debt: 0 });
      const ledger = await old.db.selectFrom("cereza_ledger").select(["debt_delta", "debt_after"]).execute();
      expect(ledger).toEqual([{ debt_delta: 0, debt_after: 0 }]);
      expect((await old.db.selectFrom("feature_flags").select("enabled").where("key", "=", "grain_at_counter").executeTakeFirstOrThrow()).enabled).toBe(false);
    } finally {
      await old.drop();
    }
  });

  it("the debt has one door, and a member who owes holds no cerezas (checked at commit)", async () => {
    const id = await newMember();
    await post(id, 100, 100, crypto.randomUUID(), "welcome");
    expect(await failure(sql`UPDATE members SET debt = 10 WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "23001" });
    // a debt row that leaves cerezas beside the debt (no repayment after it): refused when the transaction ends
    const owe = (debt: number, balanceAfter: number) =>
      sql`INSERT INTO cereza_ledger (member_id, delta, balance_after, debt_delta, debt_after, kind, source_type, source_id, actor_type, rule_version)
          VALUES (${id}, ${balanceAfter - 100}, ${balanceAfter}, ${debt}, ${debt}, 'reversal', 'purchase', ${crypto.randomUUID()}, 'system', 3)`;
    expect(await failure(database.db.transaction().execute((trx) => owe(5, 100).execute(trx)))).toMatchObject({ code: "23514" });
    // taking the whole balance and owing the rest is the shape a reversal leaves
    await database.db.transaction().execute((trx) => owe(5, 0).execute(trx));
    expect(await database.db.selectFrom("members").select(["cerezas", "debt"]).where("id", "=", id).executeTakeFirstOrThrow()).toEqual({ cerezas: 0, debt: 5 });
    // only a reversal raises the debt, only a repayment lowers it
    expect(
      await failure(sql`INSERT INTO cereza_ledger (member_id, delta, balance_after, debt_delta, debt_after, kind, source_type, source_id, actor_type, rule_version)
                        VALUES (${id}, 0, 0, 5, 10, 'purchase', 'purchase', ${crypto.randomUUID()}, 'system', 3)`.execute(database.db)),
    ).toMatchObject({ code: "23514" });
  });

  it("grants: loyalty_service may write the day's rows and never rewrite the books", async () => {
    const privileges = await sql<{ table_name: string; privilege_type: string }>`
      SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'loyalty_service' AND table_schema = 'public'
    `.execute(database.db);
    const of = (table: string) => privileges.rows.filter((row) => row.table_name === table).map((row) => row.privilege_type).sort();
    for (const book of ["cereza_ledger", "consents", "audit_log", "policies", "reward_values", "product_ratings"]) expect(of(book), book).toEqual(["INSERT", "SELECT"]);
    expect(of("bookings")).toEqual(["INSERT", "SELECT", "UPDATE"]);
    // 0018: a payment attempt is updated in place (status forward only) and never removed
    expect(of("order_payments")).toEqual(["INSERT", "SELECT", "UPDATE"]);
    expect(of("payment_events")).toEqual(["INSERT", "SELECT"]);
    expect(of("schema_migrations")).toEqual(["SELECT"]);
    expect(of("members")).toEqual(["DELETE", "INSERT", "SELECT", "UPDATE"]);
    const owner = await sql<{ owns: boolean }>`SELECT bool_and(tableowner <> 'loyalty_service') AS owns FROM pg_tables WHERE schemaname = 'public'`.execute(database.db);
    expect(owner.rows[0]?.owns).toBe(true);
  });
});

describe("0007: the cards", () => {
  it("applies to a database that already has 0006 and members: each starts at Café with a line of history, the rules are seeded as a proposal", async () => {
    const upTo0006 = mkdtempSync(path.join(tmpdir(), "loyalty-migrations-"));
    for (const file of readdirSync(MIGRATIONS_DIR).filter((name) => name < "0007")) copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(upTo0006, file));
    const old = await createTestDatabase({ migrated: false });
    try {
      expect(await migrate({ connectionString: old.url, dir: upTo0006 })).toEqual({ applied: [1, 2, 3, 4, 5, 6], current: 6 });
      const member = await sql<{ id: string }>`
        INSERT INTO members (name, cedula_hmac, cedula_last4, password_hash) VALUES ('Ana Gómez', ${Buffer.alloc(32, 9)}, '4321', 'x') RETURNING id
      `.execute(old.db);
      const memberId = member.rows[0]?.id ?? "";

      expect(await migrate({ connectionString: old.url, dir: MIGRATIONS_DIR })).toEqual({ applied: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22], current: 22 });
      expect(await old.db.selectFrom("member_tiers").select(["tier", "grace_until", "evaluated_on"]).where("member_id", "=", memberId).executeTakeFirstOrThrow()).toEqual({
        tier: "cafe",
        grace_until: null,
        evaluated_on: null,
      });
      expect(await old.db.selectFrom("tier_history").select(["kind", "to_tier", "reason"]).where("member_id", "=", memberId).execute()).toEqual([
        { kind: "initial", to_tier: "cafe", reason: "migration" },
      ]);
      const configs = await old.db.selectFrom("tier_configs").select(["version", "window_days", "grace_days", "proposal"]).execute();
      expect(configs).toEqual([{ version: 1, window_days: 90, grace_days: 30, proposal: true }]);
      const levels = await old.db.selectFrom("tier_config_levels").select(["tier", "min_visits", "min_spend_cop", "min_stores", "multiplier_permille"]).orderBy("min_visits").execute();
      expect(levels).toEqual([
        { tier: "cafe", min_visits: 0, min_spend_cop: 0, min_stores: 0, multiplier_permille: 1000 },
        { tier: "plata", min_visits: 12, min_spend_cop: 600_000, min_stores: 1, multiplier_permille: 1100 },
        { tier: "oro", min_visits: 24, min_spend_cop: 1_500_000, min_stores: 1, multiplier_permille: 1250 },
        { tier: "negra", min_visits: 45, min_spend_cop: 3_500_000, min_stores: 2, multiplier_permille: 1500 },
      ]);
      // Café is where everyone starts: the schema itself refuses a Café with thresholds
      expect(await failure(sql`INSERT INTO tier_configs (version, window_days, grace_days) VALUES (2, 90, 30)`.execute(old.db).then(() =>
        sql`INSERT INTO tier_config_levels (version, tier, min_visits, min_spend_cop, min_stores, multiplier_permille) VALUES (2, 'cafe', 1, 0, 0, 1000)`.execute(old.db),
      ))).toMatchObject({ code: "23514" });
      // the books are append-only, the ledger takes the new kind
      expect(await failure(sql`UPDATE tier_configs SET grace_days = 10`.execute(old.db))).toMatchObject({ code: "23001" });
      expect(await failure(sql`TRUNCATE tier_history`.execute(old.db))).toMatchObject({ code: "23001" });
    } finally {
      await old.drop();
    }
  });
});

describe("0009: the wallet", () => {
  async function newTopup(member: string, overrides: Record<string, unknown> = {}) {
    return database.db
      .insertInto("topups")
      .values({ member_id: member, reference: `R-${"ABCDEFGHJK"[Math.floor(Math.random() * 10)]}${crypto.randomUUID().replace(/[^2-9]/g, "").padEnd(5, "2").slice(0, 5)}`, amount_cop: 50_000, method: "card", provider: "sandbox", idempotency_key: crypto.randomUUID(), ...overrides } as never)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  async function credit(member: string, topupId: string, delta: number, balanceAfter: number) {
    return sql`
      INSERT INTO wallet_ledger (member_id, delta_cop, balance_after_cop, kind, source_type, source_id, topup_id, actor_type)
      VALUES (${member}, ${delta}, ${balanceAfter}, 'topup', 'topup', ${topupId}, ${topupId}, 'system')
    `.execute(database.db);
  }

  it("takes exactly the contract's statuses and methods", async () => {
    const result = await sql<{ name: string; definition: string }>`
      SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
       WHERE t.relname = 'topups' AND c.conname IN ('topups_status_check', 'topups_method_check')
    `.execute(database.db);
    const values = (name: string) => [...(result.rows.find((row) => row.name === name)?.definition ?? "").matchAll(/'([^']+)'::text/g)].map((match) => match[1]).sort();
    expect(values("topups_status_check")).toEqual([...TOPUP_STATUSES].sort());
    expect(values("topups_method_check")).toEqual([...TOPUP_METHODS].sort());
  });

  it("the wallet balance has one door, starts at zero and never leaves 0..2.000.000", async () => {
    const member = await newMember();
    expect(await failure(sql`UPDATE members SET wallet_balance_cop = 5000 WHERE id = ${member}`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(
      await failure(sql`INSERT INTO members (name, cedula_hmac, password_hash, wallet_balance_cop) VALUES ('X', ${Buffer.alloc(32, 7)}, 'x', 100)`.execute(database.db)),
    ).toMatchObject({ code: "23001" });
    const topup = await newTopup(member, { status: "pending", redirect_url: "https://pay.example/x", provider_ref: "p1" });
    // not approved yet: no credit
    expect(await failure(credit(member, topup.id, 50_000, 50_000))).toMatchObject({ code: "23514" });
    await database.db.updateTable("topups").set({ status: "approved", settled_at: new Date() }).where("id", "=", topup.id).execute();
    // the wrong amount, or a balance that does not follow: refused
    expect(await failure(credit(member, topup.id, 40_000, 40_000))).toMatchObject({ code: "23514" });
    expect(await failure(credit(member, topup.id, 50_000, 60_000))).toMatchObject({ code: "23514" });
    await credit(member, topup.id, 50_000, 50_000);
    expect((await database.db.selectFrom("members").select("wallet_balance_cop").where("id", "=", member).executeTakeFirstOrThrow()).wallet_balance_cop).toBe(50_000);
    // once
    expect(await failure(credit(member, topup.id, 50_000, 100_000))).toMatchObject({ code: "23505" });
    // append-only
    expect(await failure(sql`UPDATE wallet_ledger SET delta_cop = 1 WHERE member_id = ${member}`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`DELETE FROM wallet_ledger WHERE member_id = ${member}`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`TRUNCATE wallet_ledger`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`TRUNCATE payment_events`.execute(database.db))).toMatchObject({ code: "23001" });
    // the ceiling
    expect(
      await failure(sql`
        INSERT INTO wallet_ledger (member_id, delta_cop, balance_after_cop, kind, source_type, source_id, actor_type, note)
        VALUES (${member}, 1960000, 2010000, 'adjustment', 'adjustment', ${crypto.randomUUID()}, 'system', 'prueba')`.execute(database.db)),
    ).toMatchObject({ code: "23514" });
  });

  it("a top-up keeps what it is, moves forward only, and one is in flight per member", async () => {
    const member = await newMember();
    const topup = await newTopup(member);
    // pending needs the page the member was sent to
    expect(await failure(database.db.updateTable("topups").set({ status: "pending" }).where("id", "=", topup.id).execute())).toMatchObject({ code: "23514" });
    await database.db.updateTable("topups").set({ status: "pending", redirect_url: "https://pay.example/y" }).where("id", "=", topup.id).execute();
    expect(await failure(newTopup(member))).toMatchObject({ code: "23505" });
    expect(await failure(database.db.updateTable("topups").set({ status: "created" }).where("id", "=", topup.id).execute())).toMatchObject({ code: "23001" });
    expect(await failure(sql`UPDATE topups SET amount_cop = 1 WHERE id = ${topup.id}`.execute(database.db))).toMatchObject({ code: "23001" });
    await database.db.updateTable("topups").set({ status: "declined", settled_at: new Date() }).where("id", "=", topup.id).execute();
    expect(await failure(database.db.updateTable("topups").set({ status: "approved" }).where("id", "=", topup.id).execute())).toMatchObject({ code: "23001" });
    // settled, the next one may start
    await newTopup(member);
    // a card top-up carries no PSE fields
    expect(await failure(newTopup(await newMember(), { bank_code: "1007" }))).toMatchObject({ code: "23514" });
  });
});

describe("0010: the card in Apple Wallet and Google Wallet", () => {
  async function newPass(member: string, serial = "ABCDEFGHIJKLMNOP") {
    await database.db.insertInto("wallet_passes").values({ member_id: member, serial }).execute();
  }

  async function seq(member: string) {
    const row = await database.db.selectFrom("wallet_passes").select(["change_seq", "synced_seq"]).where("member_id", "=", member).executeTakeFirstOrThrow();
    return Number(row.change_seq) - Number(row.synced_seq);
  }

  it("seeds the wallet_passes flag, off", async () => {
    const row = await database.db.selectFrom("feature_flags").select("enabled").where("key", "=", "wallet_passes").executeTakeFirstOrThrow();
    expect(row.enabled).toBe(false);
  });

  it("a card keeps its member and serial, its code version only goes up, and the serial is 16 base32 characters", async () => {
    const member = await newMember();
    expect(await failure(newPass(member, "abc"))).toMatchObject({ code: "23514" });
    await newPass(member, "QRSTUVWXYZ234567");
    expect(await failure(sql`UPDATE wallet_passes SET serial = 'AAAAAAAAAAAAAAAA' WHERE member_id = ${member}`.execute(database.db))).toMatchObject({ code: "23001" });
    await sql`UPDATE wallet_passes SET code_version = code_version + 1 WHERE member_id = ${member}`.execute(database.db);
    expect(await failure(sql`UPDATE wallet_passes SET code_version = 1 WHERE member_id = ${member}`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(newPass(await newMember(), "QRSTUVWXYZ234567"))).toMatchObject({ code: "23505" });
  });

  it("a ledger row, a stamp, a new card or a new name queue the member's card; nothing else does", async () => {
    const member = await newMember();
    await newPass(member, "MNOPQRSTUVWXYZ23");
    expect(await seq(member)).toBe(0);
    await post(member, 10, 10, crypto.randomUUID(), "welcome");
    expect(await seq(member)).toBe(1);
    await sql`
      INSERT INTO stamps (member_id, family, stamp_key, fresh_until, rule_version)
      VALUES (${member}, 'learn', 'learn:migration', now() + interval '1 day', 1)
    `.execute(database.db);
    expect(await seq(member)).toBe(2);
    await sql`UPDATE member_tiers SET tier = 'plata' WHERE member_id = ${member}`.execute(database.db);
    expect(await seq(member)).toBe(3);
    await sql`UPDATE member_tiers SET tier = 'plata' WHERE member_id = ${member}`.execute(database.db);
    await sql`UPDATE members SET locale = 'en' WHERE id = ${member}`.execute(database.db);
    expect(await seq(member)).toBe(3);
    await sql`UPDATE members SET name = 'Otra' WHERE id = ${member}`.execute(database.db);
    expect(await seq(member)).toBe(4);
    // the queue only moves forward, and sent never passes changed
    expect(await failure(sql`UPDATE wallet_passes SET synced_seq = change_seq + 1 WHERE member_id = ${member}`.execute(database.db))).toMatchObject({ code: "23514" });
    await sql`UPDATE wallet_passes SET synced_seq = change_seq WHERE member_id = ${member}`.execute(database.db);
    expect(await failure(sql`UPDATE wallet_passes SET synced_seq = 0 WHERE member_id = ${member}`.execute(database.db))).toMatchObject({ code: "23001" });
  });

  it("a device's registrations go with it, and a registration names a real card", async () => {
    const member = await newMember();
    await newPass(member, "BCDEFGHIJKLMNOPQ");
    await sql`INSERT INTO apple_pass_devices (device_id, push_token) VALUES ('dev1', ${"a".repeat(64)})`.execute(database.db);
    expect(await failure(sql`INSERT INTO apple_pass_devices (device_id, push_token) VALUES ('dev2', ${"a".repeat(257)})`.execute(database.db))).toMatchObject({ code: "23514" });
    await sql`INSERT INTO apple_pass_registrations (device_id, serial) VALUES ('dev1', 'BCDEFGHIJKLMNOPQ')`.execute(database.db);
    expect(await failure(sql`INSERT INTO apple_pass_registrations (device_id, serial) VALUES ('dev1', 'ZZZZZZZZZZZZZZZZ')`.execute(database.db))).toMatchObject({ code: "23503" });
    await sql`DELETE FROM apple_pass_devices WHERE device_id = 'dev1'`.execute(database.db);
    expect((await sql`SELECT 1 FROM apple_pass_registrations WHERE device_id = 'dev1'`.execute(database.db)).rows).toHaveLength(0);
  });
});

describe("0011: identity verification", () => {
  async function newSession(member: string, values: Record<string, unknown> = {}) {
    return database.db
      .insertInto("identity_sessions")
      .values({ member_id: member, provider: "sandbox", consent_version: "biometria-2026-12-01", idempotency_key: crypto.randomUUID(), expires_at: new Date(Date.now() + 3_600_000), ...values })
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  it("a biometric consent names its text; the other purposes need none", async () => {
    const member = await newMember();
    await sql`INSERT INTO policies (version, data_policy_url, terms_url, effective_from) VALUES ('mig-11', 'https://x.test/p', 'https://x.test/t', now()) ON CONFLICT DO NOTHING`.execute(database.db);
    expect(await failure(sql`INSERT INTO consents (member_id, purpose, granted, policy_version, source) VALUES (${member}, 'biometrics', true, 'mig-11', 'settings')`.execute(database.db))).toMatchObject({ code: "23514" });
    await sql`INSERT INTO consents (member_id, purpose, granted, policy_version, source, text_version) VALUES (${member}, 'biometrics', true, 'mig-11', 'settings', 'biometria-2026-12-01')`.execute(database.db);
    await sql`INSERT INTO consents (member_id, purpose, granted, policy_version, source) VALUES (${member}, 'personalisation', true, 'mig-11', 'settings')`.execute(database.db);
    expect(await failure(sql`UPDATE consents SET text_version = 'x' WHERE member_id = ${member}`.execute(database.db))).toMatchObject({ code: "23001" });
  });

  it("one open session per member; its status only moves forward; an approval carries a matching cédula", async () => {
    const member = await newMember();
    const session = await newSession(member);
    expect(session.status).toBe("created");
    expect(await failure(newSession(member))).toMatchObject({ code: "23505" });
    await database.db.updateTable("identity_sessions").set({ status: "pending", provider_session_id: "p-1" }).where("id", "=", session.id).execute();
    expect(await failure(database.db.updateTable("identity_sessions").set({ status: "created" }).where("id", "=", session.id).execute())).toMatchObject({ code: "23001" });
    expect(await failure(database.db.updateTable("identity_sessions").set({ provider_session_id: "p-2" }).where("id", "=", session.id).execute())).toMatchObject({ code: "23001" });
    expect(await failure(sql`UPDATE identity_sessions SET member_id = ${await newMember()} WHERE id = ${session.id}`.execute(database.db))).toMatchObject({ code: "23001" });
    // final needs its date, and an approval needs the cédula to have matched
    expect(await failure(database.db.updateTable("identity_sessions").set({ status: "approved" }).where("id", "=", session.id).execute())).toMatchObject({ code: "23514" });
    expect(await failure(database.db.updateTable("identity_sessions").set({ status: "approved", decided_at: new Date(), cedula_match: false }).where("id", "=", session.id).execute())).toMatchObject({ code: "23514" });
    await database.db.updateTable("identity_sessions").set({ status: "resubmission" }).where("id", "=", session.id).execute();
    await database.db.updateTable("identity_sessions").set({ status: "expired", decided_at: new Date() }).where("id", "=", session.id).execute();
    // the provider's later word wins over the server's expiry
    await database.db.updateTable("identity_sessions").set({ status: "approved", decided_at: new Date(), cedula_match: true }).where("id", "=", session.id).execute();
    expect(await failure(database.db.updateTable("identity_sessions").set({ status: "declined" }).where("id", "=", session.id).execute())).toMatchObject({ code: "23001" });
    // closed, the next one may start; a provider's id names one session
    await newSession(member, { provider_session_id: "p-3" });
    expect(await failure(newSession(await newMember(), { provider_session_id: "p-3" }))).toMatchObject({ code: "23505" });
    expect(await failure(newSession(await newMember(), { reason: "bad_luck" }))).toMatchObject({ code: "23514" });
  });

  it("identity_events is append-only; members record how level 2 was reached, only at level 2", async () => {
    await sql`INSERT INTO identity_events (provider, source, status) VALUES ('sandbox', 'poll', 'pending')`.execute(database.db);
    expect(await failure(sql`UPDATE identity_events SET status = 'approved'`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`DELETE FROM identity_events`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`INSERT INTO identity_events (provider, source, signature_ok) VALUES ('sandbox', 'poll', true)`.execute(database.db))).toMatchObject({ code: "23514" });
    const member = await newMember();
    expect(await failure(sql`UPDATE members SET identity_verified_at = now(), identity_verified_via = 'provider' WHERE id = ${member}`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`UPDATE members SET verification_level = 2, identity_verified_at = now() WHERE id = ${member}`.execute(database.db))).toMatchObject({ code: "23514" });
    await sql`UPDATE members SET verification_level = 2, identity_verified_at = now(), identity_verified_via = 'in_person' WHERE id = ${member}`.execute(database.db);
  });
});

describe("0015: push devices", () => {
  it("seeds the push_notifications flag, on", async () => {
    const row = await database.db.selectFrom("feature_flags").select("enabled").where("key", "=", "push_notifications").executeTakeFirstOrThrow();
    expect(row.enabled).toBe(true);
  });

  it("one row per token, of the Expo shape; a revoked row says why", async () => {
    const member = await newMember();
    const token = `ExponentPushToken[${"a".repeat(22)}]`;
    await sql`INSERT INTO push_devices (member_id, token, platform) VALUES (${member}, ${token}, 'ios')`.execute(database.db);
    expect(await failure(sql`INSERT INTO push_devices (member_id, token, platform) VALUES (${member}, ${token}, 'android')`.execute(database.db))).toMatchObject({ code: "23505" });
    expect(await failure(sql`INSERT INTO push_devices (member_id, token, platform) VALUES (${member}, 'not-a-token-at-all-really', 'ios')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`INSERT INTO push_devices (member_id, token, platform) VALUES (${member}, ${`ExpoPushToken[${"b".repeat(22)}]`}, 'web')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`UPDATE push_devices SET revoked_at = now() WHERE token = ${token}`.execute(database.db))).toMatchObject({ code: "23514" });
    await sql`UPDATE push_devices SET revoked_at = now(), revoked_reason = 'logout' WHERE token = ${token}`.execute(database.db);
  });
});

describe("0017: bookings and product ratings", () => {
  it("seeds the bookings flag, on", async () => {
    const row = await database.db.selectFrom("feature_flags").select("enabled").where("key", "=", "bookings").executeTakeFirstOrThrow();
    expect(row.enabled).toBe(true);
  });

  it("a booking keeps what it was made with, is cancelled once, and is never deleted", async () => {
    const member = await newMember();
    const insert = (people: number, kind = "table") =>
      sql<{ id: string }>`INSERT INTO bookings (member_id, store_id, kind, people, hold_until) VALUES (${member}, 'calle-93', ${kind}, ${people}, now() + interval '90 minutes') RETURNING id`.execute(database.db);
    const { id } = (await insert(4)).rows[0]!;
    expect(await failure(insert(0))).toMatchObject({ code: "23514" });
    expect(await failure(insert(13))).toMatchObject({ code: "23514" });
    expect(await failure(insert(2, "coworking"))).toMatchObject({ code: "23514" });
    expect(await failure(sql`INSERT INTO bookings (member_id, store_id, kind, people, hold_until) VALUES (${member}, 'calle-93', 'table', 2, now() - interval '1 minute')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`UPDATE bookings SET people = 5 WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`UPDATE bookings SET store_id = 'zona-g' WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`UPDATE bookings SET hold_until = now() + interval '5 hours' WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "23001" });
    // the status and its instant go together
    expect(await failure(sql`UPDATE bookings SET status = 'cancelled' WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "23514" });
    await sql`UPDATE bookings SET status = 'cancelled', cancelled_at = now() WHERE id = ${id}`.execute(database.db);
    expect(await failure(sql`UPDATE bookings SET status = 'booked', cancelled_at = NULL WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`DELETE FROM bookings WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "23001" });
  });

  it("a product rating is one row per rating, within the menu's shapes, and append-only", async () => {
    const member = await newMember();
    const insert = (itemId: string, rating: number, comment: string | null = null) =>
      sql<{ id: string }>`INSERT INTO product_ratings (member_id, item_id, rating, comment) VALUES (${member}, ${itemId}, ${rating}, ${comment}) RETURNING id`.execute(database.db);
    const { id } = (await insert("co-latte-12-oz", 5, "rico")).rows[0]!;
    await insert("co-latte-12-oz", 3);
    expect(await failure(insert("co-latte-12-oz", 0))).toMatchObject({ code: "23514" });
    expect(await failure(insert("co-latte-12-oz", 6))).toMatchObject({ code: "23514" });
    expect(await failure(insert("Not An Id", 4))).toMatchObject({ code: "23514" });
    expect(await failure(insert("co-latte-12-oz", 4, ""))).toMatchObject({ code: "23514" });
    expect(await failure(insert("co-latte-12-oz", 4, "x".repeat(281)))).toMatchObject({ code: "23514" });
    expect(await failure(sql`UPDATE product_ratings SET rating = 1 WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "23001" });
    expect(await failure(sql`DELETE FROM product_ratings WHERE id = ${id}`.execute(database.db))).toMatchObject({ code: "23001" });
  });
});

describe("0018: an order paid from the phone", () => {
  async function newOrder(member: string, payment: "till" | "card") {
    const seq = Math.floor(Math.random() * 90) + 1;
    const date = `2026-12-${String(Math.floor(Math.random() * 28) + 1).padStart(2, "0")}`;
    return database.db
      .insertInto("orders")
      .values({
        member_id: member,
        store_id: "calle-93",
        business_date: date,
        seq,
        code: `${"ABCDEFGHJK"[Math.floor(Math.random() * 10)]}-${seq}`,
        mode: "pickup",
        table_number: null,
        total_cop: 31_900,
        payment,
        payment_status: payment === "card" ? "pending" : "none",
        idempotency_key: crypto.randomUUID(),
        request_hash: Buffer.alloc(32, 7),
      })
      .returning(["id", "payment", "payment_status"])
      .executeTakeFirstOrThrow();
  }

  function newPayment(order: string, member: string, overrides: Record<string, unknown> = {}) {
    const reference = `P-${"ABCDEFGHJK"[Math.floor(Math.random() * 10)]}${crypto.randomUUID().replace(/[^2-9]/g, "").padEnd(5, "2").slice(0, 5)}`;
    return database.db
      .insertInto("order_payments")
      .values({ order_id: order, member_id: member, provider: "sandbox", reference, amount_cop: 31_900, ...overrides } as never)
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  it("an old order reads as paid at the till; a card order is born pending and keeps its way of paying", async () => {
    const member = await newMember();
    const till = await newOrder(member, "till");
    expect(till).toMatchObject({ payment: "till", payment_status: "none" });
    // the two columns go together
    expect(await failure(sql`UPDATE orders SET payment_status = 'paid' WHERE id = ${till.id}`.execute(database.db))).toMatchObject({ code: "23514" });
    const card = await newOrder(member, "card");
    expect(card).toMatchObject({ payment: "card", payment_status: "pending" });
    expect(await failure(sql`UPDATE orders SET payment = 'till', payment_status = 'none' WHERE id = ${card.id}`.execute(database.db))).toMatchObject({ code: "23001" });
    await sql`UPDATE orders SET payment_status = 'paid' WHERE id = ${card.id}`.execute(database.db);
    expect(await failure(sql`INSERT INTO orders (member_id, store_id, business_date, seq, code, mode, total_cop, payment, payment_status, idempotency_key, request_hash)
                              VALUES (${member}, 'calle-93', '2026-12-30', 99, 'Z-99', 'pickup', 1, 'card', 'none', ${crypto.randomUUID()}, ${Buffer.alloc(32, 1)})`.execute(database.db))).toMatchObject({ code: "23514" });
  });

  it("a payment keeps its order, amount and reference, moves forward only, and is one at a time per order", async () => {
    const member = await newMember();
    const order = await newOrder(member, "card");
    const payment = await newPayment(order.id, member);
    expect(payment).toMatchObject({ status: "created", settled_at: null });
    expect(await failure(newPayment(order.id, member, { reference: "R-ABCDEF" }))).toMatchObject({ code: "23514" });
    expect(await failure(newPayment(order.id, member, { amount_cop: 0 }))).toMatchObject({ code: "23514" });
    // one in flight per order
    expect(await failure(newPayment(order.id, member))).toMatchObject({ code: "23505", constraint: "order_payments_one_open" });
    expect(await failure(sql`UPDATE order_payments SET amount_cop = 1 WHERE id = ${payment.id}`.execute(database.db))).toMatchObject({ code: "23001" });
    // pending needs a page to send the member to
    expect(await failure(database.db.updateTable("order_payments").set({ status: "pending" }).where("id", "=", payment.id).execute())).toMatchObject({ code: "23514" });
    await database.db.updateTable("order_payments").set({ status: "pending", redirect_url: "https://pay.example/p", provider_ref: "sbx_1" }).where("id", "=", payment.id).execute();
    expect(await failure(database.db.updateTable("order_payments").set({ provider_ref: "sbx_2" }).where("id", "=", payment.id).execute())).toMatchObject({ code: "23001" });
    expect(await failure(database.db.updateTable("order_payments").set({ status: "created" }).where("id", "=", payment.id).execute())).toMatchObject({ code: "23001" });
    expect(await failure(database.db.updateTable("order_payments").set({ status: "approved" }).where("id", "=", payment.id).execute())).toMatchObject({ code: "23514" });
    await database.db.updateTable("order_payments").set({ status: "declined", settled_at: new Date() }).where("id", "=", payment.id).execute();
    expect(await failure(database.db.updateTable("order_payments").set({ status: "approved" }).where("id", "=", payment.id).execute())).toMatchObject({ code: "23001" });
    expect(await failure(sql`DELETE FROM order_payments WHERE id = ${payment.id}`.execute(database.db))).toMatchObject({ code: "23001" });
    // the way is free for another attempt
    const second = await newPayment(order.id, member);
    expect(second.status).toBe("created");
    // a notice is about a top-up or an order payment, never both
    await sql`INSERT INTO payment_events (topup_id, order_payment_id, provider, source) VALUES (NULL, ${second.id}, 'sandbox', 'poll')`.execute(database.db);
    expect(await failure(sql`INSERT INTO payment_events (topup_id, order_payment_id, provider, source) VALUES (${crypto.randomUUID()}, ${second.id}, 'sandbox', 'poll')`.execute(database.db))).toMatchObject({ code: "23514" });
  });
});

describe("0019: the code to the mobile is the only door", () => {
  it("has the two tables, with the hashes and the proof's rules; loyalty_service may add and update, never delete", async () => {
    const hmac = Buffer.alloc(32, 1);
    const request = await sql<{ id: string; status: string }>`
      INSERT INTO otp_requests (contact_hmac, contact_last4, country, purpose, channel, ip_prefix) VALUES (${hmac}, '4567', 'CO', 'login', 'sms', '203.0.113.0/24') RETURNING id, status
    `.execute(database.db);
    expect(request.rows[0]?.status).toBe("pending");
    await sql`UPDATE otp_requests SET status = 'sent', verification_sid = ${"VE" + "a".repeat(32)} WHERE id = ${request.rows[0]?.id}`.execute(database.db);
    // the number itself never fits: 32 bytes of hash, four digits, a two-letter country, a known purpose and channel
    expect(await failure(sql`INSERT INTO otp_requests (contact_hmac, contact_last4, country, purpose, channel) VALUES (${Buffer.from("3001234567")}, '4567', 'CO', 'login', 'sms')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`INSERT INTO otp_requests (contact_hmac, contact_last4, country, purpose, channel) VALUES (${hmac}, '3001234567', 'CO', 'login', 'sms')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`INSERT INTO otp_requests (contact_hmac, contact_last4, country, purpose, channel) VALUES (${hmac}, '4567', 'COL', 'login', 'sms')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`INSERT INTO otp_requests (contact_hmac, contact_last4, country, purpose, channel) VALUES (${hmac}, '4567', 'CO', 'reset', 'sms')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`UPDATE otp_requests SET verification_sid = 'not-a-sid' WHERE id = ${request.rows[0]?.id}`.execute(database.db))).toMatchObject({ code: "23514" });

    // 0022: a code to an email: no country, no last four, by email (or the development log); a mobile never travels by email
    const byEmail = await sql<{ kind: string }>`INSERT INTO otp_requests (kind, contact_hmac, purpose, channel) VALUES ('email', ${hmac}, 'login', 'email') RETURNING kind`.execute(database.db);
    expect(byEmail.rows[0]?.kind).toBe("email");
    await sql`INSERT INTO otp_requests (kind, contact_hmac, purpose, channel) VALUES ('email', ${hmac}, 'contact', 'log')`.execute(database.db);
    expect(await failure(sql`INSERT INTO otp_requests (kind, contact_hmac, contact_last4, country, purpose, channel) VALUES ('email', ${hmac}, '4567', 'CO', 'login', 'email')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`INSERT INTO otp_requests (kind, contact_hmac, purpose, channel) VALUES ('email', ${hmac}, 'login', 'sms')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`INSERT INTO otp_requests (kind, contact_hmac, contact_last4, country, purpose, channel) VALUES ('phone', ${hmac}, '4567', 'CO', 'login', 'email')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`INSERT INTO otp_requests (kind, contact_hmac, purpose, channel) VALUES ('phone', ${hmac}, 'login', 'sms')`.execute(database.db))).toMatchObject({ code: "23514" });
    expect(await failure(sql`INSERT INTO otp_requests (kind, contact_hmac, purpose, channel) VALUES ('fax', ${hmac}, 'login', 'sms')`.execute(database.db))).toMatchObject({ code: "23514" });

    const member = await sql<{ id: string }>`INSERT INTO members (name, cedula_hmac, cedula_last4, password_hash) VALUES ('Puerta', NULL, NULL, NULL) RETURNING id`.execute(database.db);
    const proof = await sql<{ id: string }>`
      INSERT INTO phone_proofs (phone_hmac, token_hash, expires_at) VALUES (${hmac}, ${Buffer.alloc(32, 2)}, now() + interval '10 minutes') RETURNING id
    `.execute(database.db);
    // the same token twice is impossible; a member without a use is impossible
    expect(await failure(sql`INSERT INTO phone_proofs (phone_hmac, token_hash, expires_at) VALUES (${hmac}, ${Buffer.alloc(32, 2)}, now())`.execute(database.db))).toMatchObject({ code: "23505" });
    expect(await failure(sql`UPDATE phone_proofs SET member_id = ${member.rows[0]?.id} WHERE id = ${proof.rows[0]?.id}`.execute(database.db))).toMatchObject({ code: "23514" });
    await sql`UPDATE phone_proofs SET member_id = ${member.rows[0]?.id}, used_at = now() WHERE id = ${proof.rows[0]?.id}`.execute(database.db);

    const privileges = await sql<{ table_name: string; privilege_type: string }>`
      SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'loyalty_service' AND table_schema = 'public' AND table_name IN ('otp_requests', 'phone_proofs')
    `.execute(database.db);
    const of = (table: string) => privileges.rows.filter((row) => row.table_name === table).map((row) => row.privilege_type).sort();
    expect(of("otp_requests")).toEqual(["INSERT", "SELECT", "UPDATE"]);
    expect(of("phone_proofs")).toEqual(["INSERT", "SELECT", "UPDATE"]);
  });

  it("applied to a database at 0018, it closes every member session and push registration and leaves the staff's alone", async () => {
    const upTo0018 = mkdtempSync(path.join(tmpdir(), "loyalty-migrations-"));
    for (const file of readdirSync(MIGRATIONS_DIR).filter((name) => name < "0019")) copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(upTo0018, file));
    const old = await createTestDatabase({ migrated: false });
    try {
      expect((await migrate({ connectionString: old.url, dir: upTo0018 })).current).toBe(18);
      const member = (await sql<{ id: string }>`INSERT INTO members (name, cedula_hmac, cedula_last4, password_hash) VALUES ('Ana Gómez', ${Buffer.alloc(32, 9)}, '4321', 'x') RETURNING id`.execute(old.db)).rows[0]!.id;
      const staff = (await sql<{ id: string }>`INSERT INTO staff_users (username, name, role, password_hash) VALUES ('marcela', 'Marcela Ruiz', 'store_lead', 'x') RETURNING id`.execute(old.db)).rows[0]!.id;
      const later = sql`now() + interval '1 day'`;
      await sql`INSERT INTO sessions (token_hash, subject_type, member_id, idle_expires_at, absolute_expires_at) VALUES (${Buffer.alloc(32, 3)}, 'member', ${member}, ${later}, ${later})`.execute(old.db);
      await sql`INSERT INTO sessions (token_hash, subject_type, member_id, idle_expires_at, absolute_expires_at, revoked_at, revoked_reason) VALUES (${Buffer.alloc(32, 4)}, 'member', ${member}, ${later}, ${later}, now() - interval '1 hour', 'logout')`.execute(old.db);
      await sql`INSERT INTO sessions (token_hash, subject_type, staff_id, idle_expires_at, absolute_expires_at) VALUES (${Buffer.alloc(32, 5)}, 'staff', ${staff}, ${later}, ${later})`.execute(old.db);
      await sql`INSERT INTO push_devices (member_id, platform, token) VALUES (${member}, 'ios', 'ExponentPushToken[abcdefghijklmnopqrstuvwxyz]')`.execute(old.db);

      expect(await migrate({ connectionString: old.url, dir: MIGRATIONS_DIR })).toEqual({ applied: [19, 20, 21, 22], current: 22 });
      const sessions = await sql<{ subject_type: string; revoked_reason: string | null }>`SELECT subject_type, revoked_reason FROM sessions ORDER BY token_hash`.execute(old.db);
      expect(sessions.rows).toEqual([
        { subject_type: "member", revoked_reason: "otp_rollout" },
        // what was already closed keeps its own reason
        { subject_type: "member", revoked_reason: "logout" },
        { subject_type: "staff", revoked_reason: null },
      ]);
      const devices = await sql<{ revoked_reason: string | null }>`SELECT revoked_reason FROM push_devices`.execute(old.db);
      expect(devices.rows).toEqual([{ revoked_reason: "otp_rollout" }]);
    } finally {
      await old.drop();
    }
  });
});

describe("0022: the email as a second door", () => {
  it("one live VERIFIED email per account across the house; unverified copies are free", async () => {
    const a = (await sql<{ id: string }>`INSERT INTO members (name, cedula_hmac, cedula_last4, password_hash) VALUES ('Ana', NULL, NULL, NULL) RETURNING id`.execute(database.db)).rows[0]!.id;
    const b = (await sql<{ id: string }>`INSERT INTO members (name, cedula_hmac, cedula_last4, password_hash) VALUES ('Bea', NULL, NULL, NULL) RETURNING id`.execute(database.db)).rows[0]!.id;
    await sql`INSERT INTO member_contacts (member_id, kind, value, verified_at) VALUES (${a}, 'email', 'puerta@example.com', now())`.execute(database.db);
    // the same email, unverified, on another account: allowed (it opens nothing)
    const copy = (await sql<{ id: string }>`INSERT INTO member_contacts (member_id, kind, value) VALUES (${b}, 'email', 'puerta@example.com') RETURNING id`.execute(database.db)).rows[0]!.id;
    // verifying it would make two doors to two accounts: refused
    expect(await failure(sql`UPDATE member_contacts SET verified_at = now() WHERE id = ${copy}`.execute(database.db))).toMatchObject({ code: "23505", constraint: "member_contacts_email_identity" });
    // once the first is removed, the copy may be verified
    await sql`UPDATE member_contacts SET removed_at = now() WHERE member_id = ${a} AND kind = 'email'`.execute(database.db);
    await sql`UPDATE member_contacts SET verified_at = now() WHERE id = ${copy}`.execute(database.db);
  });
});
