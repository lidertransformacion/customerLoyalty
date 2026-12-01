import { sql } from "kysely";

import type { Db } from "./client";

/**
 * Who the API is connected as (30-Nov review, S6). The append-only triggers stop bugs; they do not
 * stop the role that owns the tables, which may `ALTER TABLE … DISABLE TRIGGER`. So the service runs
 * as a member of `loyalty_service` (migration 0003: read and write what the API needs, never
 * UPDATE, DELETE or TRUNCATE on the books, never own or alter a table), and the migrations run as
 * the owner (`MIGRATION_DATABASE_URL`).
 *
 * `serviceRoleProblem` says what is wrong with the current connection, or null when it is right
 * (or when there is no schema yet to judge: the first deploy, before the migration task).
 */
export async function serviceRoleProblem(db: Db): Promise<string | null> {
  const result = await sql<{ me: string; superuser: boolean; owns: boolean | null; can_rewrite: boolean | null }>`
    SELECT current_user AS me,
           (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser,
           (SELECT tableowner = current_user FROM pg_tables WHERE schemaname = 'public' AND tablename = 'cereza_ledger') AS owns,
           CASE WHEN to_regclass('public.cereza_ledger') IS NULL THEN NULL
                ELSE has_table_privilege(current_user, 'public.cereza_ledger', 'UPDATE')
                  OR has_table_privilege(current_user, 'public.cereza_ledger', 'TRUNCATE') END AS can_rewrite
  `.execute(db);
  const row = result.rows[0];
  if (!row) return null;
  if (row.superuser) return `the API is connected as "${row.me}", a superuser: connect it as a member of loyalty_service`;
  if (row.owns === null) return null;
  if (row.owns) return `the API is connected as "${row.me}", the owner of the tables: connect it as a member of loyalty_service and run the migrations with MIGRATION_DATABASE_URL`;
  if (row.can_rewrite) return `the API's role "${row.me}" may rewrite the ledger: it must not have UPDATE or TRUNCATE on cereza_ledger`;
  return null;
}
