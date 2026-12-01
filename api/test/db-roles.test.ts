import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestApp, type TestApp } from "./helpers/app";
import { makeMember, makePilotStore } from "./helpers/factories";
import { register, standAtNoon, till } from "./counter/helpers";

/**
 * S6 of the 30-Nov security review: the API must not run as the role that owns the tables, or a
 * leaked DATABASE_URL could `ALTER TABLE … DISABLE TRIGGER` and rewrite the books. Migrations run
 * as the owner; the service runs as a member of `loyalty_service`, which may read and write what
 * the app needs and nothing more. The whole suite runs the app as that role (`test/helpers/db.ts`),
 * so a missing grant fails the test that needs it; this file checks what the role must NOT do.
 */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
});

afterAll(() => t.close());

async function sqlState(query: Promise<unknown>): Promise<string | null> {
  try {
    await query;
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
}

describe("the role the API runs as", () => {
  it("is not the owner of the books and is a member of loyalty_service", async () => {
    const who = await sql<{ me: string; owner: string; member: boolean }>`
      SELECT current_user AS me, (SELECT tableowner FROM pg_tables WHERE tablename = 'cereza_ledger') AS owner,
             pg_has_role(current_user, 'loyalty_service', 'MEMBER') AS member`.execute(t.db);
    const row = who.rows[0];
    expect(row?.me).not.toBe(row?.owner);
    expect(row?.member).toBe(true);
  });

  it("does the day's work: a purchase, its ledger rows and its audit line", async () => {
    standAtNoon(t);
    const member = await makeMember(t, { cerezas: 0 });
    const cashier = await till(t, "cashier");
    const res = await register(t, cashier, member.row.id);
    expect(res.status, JSON.stringify(res.error)).toBe(201);
    t.clock.reset();
  });

  it("cannot rewrite, empty or switch off the protection of the append-only tables", async () => {
    await makeMember(t, { cerezas: 100 });
    for (const table of ["cereza_ledger", "consents", "audit_log", "policies", "reward_values"]) {
      const column = sql.ref(table === "audit_log" ? "at" : "created_at");
      expect(await sqlState(sql`UPDATE ${sql.table(table)} SET ${column} = ${column} WHERE false`.execute(t.db)), `update ${table}`).toBe("42501");
      expect(await sqlState(sql`DELETE FROM ${sql.table(table)} WHERE false`.execute(t.db)), `delete ${table}`).toBe("42501");
      expect(await sqlState(sql`TRUNCATE ${sql.table(table)}`.execute(t.db)), `truncate ${table}`).toBe("42501");
    }
    expect(await sqlState(sql`ALTER TABLE cereza_ledger DISABLE TRIGGER cereza_ledger_append_only`.execute(t.db))).toBe("42501");
    expect(await sqlState(sql`ALTER TABLE members DISABLE TRIGGER members_cerezas_guard`.execute(t.db))).toBe("42501");
    expect(await sqlState(sql`DROP TRIGGER audit_log_append_only ON audit_log`.execute(t.db))).toBe("42501");
    expect(await sqlState(sql`CREATE TABLE intruder (id int)`.execute(t.db))).toBe("42501");
    expect(await sqlState(sql`UPDATE schema_migrations SET checksum = 'x' WHERE false`.execute(t.db))).toBe("42501");
  });

  it("schema 4: changes an order's status, but never deletes an order nor rewrites its lines or its events", async () => {
    expect(await sqlState(sql`UPDATE orders SET status = status WHERE false`.execute(t.db))).toBeNull();
    expect(await sqlState(sql`DELETE FROM orders WHERE false`.execute(t.db))).toBe("42501");
    expect(await sqlState(sql`TRUNCATE orders`.execute(t.db))).toBe("42501");
    for (const table of ["order_lines", "order_events"]) {
      expect(await sqlState(sql`UPDATE ${sql.table(table)} SET order_id = order_id WHERE false`.execute(t.db)), `update ${table}`).toBe("42501");
      expect(await sqlState(sql`DELETE FROM ${sql.table(table)} WHERE false`.execute(t.db)), `delete ${table}`).toBe("42501");
      expect(await sqlState(sql`TRUNCATE ${sql.table(table)}`.execute(t.db)), `truncate ${table}`).toBe("42501");
    }
    expect(await sqlState(sql`ALTER TABLE order_events DISABLE TRIGGER order_events_append_only`.execute(t.db))).toBe("42501");
  });

  it("still cannot move a balance except through a ledger row", async () => {
    const member = await makeMember(t, { cerezas: 100 });
    expect(await sqlState(sql`UPDATE members SET cerezas = 5000 WHERE id = ${member.row.id}`.execute(t.db))).toBe("23001");
  });
});
