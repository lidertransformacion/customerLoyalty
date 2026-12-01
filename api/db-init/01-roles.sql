-- Local development only: the two database roles of the API (30-Nov security review, S6).
--
--   loyalty          the Compose superuser. Owns the tables; `npm run migrate` connects as it
--                    (MIGRATION_DATABASE_URL in api/.env).
--   loyalty_service  a group without login. Migration 0003 grants it what the API needs:
--                    read and write the day's rows, never UPDATE, DELETE or TRUNCATE the books,
--                    never own or alter a table.
--   loyalty_api      the API's own login (DATABASE_URL in api/.env), a member of loyalty_service.
--
-- A fresh Compose volume runs this file by itself (docker-compose.yml mounts this folder as
-- /docker-entrypoint-initdb.d). On a volume made before, run it once, by hand:
--
--   docker compose exec -T db psql -U loyalty -d loyalty -v ON_ERROR_STOP=1 < api/db-init/01-roles.sql
--
-- Safe to run again. The password is a local throwaway, mirrored in api/.env.example; AWS creates
-- its own roles (infra/cfn/10-data.yaml, infra/README.md section 13).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'loyalty_service') THEN
    CREATE ROLE loyalty_service NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'loyalty_api') THEN
    CREATE ROLE loyalty_api LOGIN PASSWORD 'loyalty-api-local-only';
  END IF;
END $$;

GRANT loyalty_service TO loyalty_api;
