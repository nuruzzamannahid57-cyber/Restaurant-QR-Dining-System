#!/bin/bash
# Three roles, three jobs — created once, on an empty data directory.
#
#   qrdining_migrate  owns the schema and runs `prisma migrate deploy`. It never
#                     serves requests.
#   qrdining_app      the API's role. DML only: no DDL, no TRUNCATE, no ownership.
#   qrdining_backup   `pg_read_all_data` and nothing else; it can dump, not change.
#
# Passwords arrive as environment variables from the compose file and are never
# written to a file or an image layer. `:name` below is a psql variable, so the
# values are quoted by psql rather than spliced into SQL by a shell.
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_password="$APP_DB_PASSWORD" \
  -v migrate_password="$MIGRATE_DB_PASSWORD" \
  -v backup_password="$BACKUP_DB_PASSWORD" <<'SQL'
CREATE ROLE qrdining_migrate LOGIN PASSWORD :'migrate_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE qrdining_app LOGIN PASSWORD :'app_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE qrdining_backup LOGIN PASSWORD :'backup_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;

-- The schema is owned by the migration role, so migrations can create and alter
-- tables while the application role cannot.
GRANT CONNECT ON DATABASE qrdining TO qrdining_app, qrdining_migrate, qrdining_backup;
ALTER DATABASE qrdining OWNER TO qrdining_migrate;

GRANT USAGE, CREATE ON SCHEMA public TO qrdining_migrate;
GRANT USAGE ON SCHEMA public TO qrdining_app;

-- Everything the migration role creates from now on is usable by the app role,
-- and only in the four DML ways. No ALTER, no DROP, no TRUNCATE, no TRIGGER.
ALTER DEFAULT PRIVILEGES FOR ROLE qrdining_migrate IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO qrdining_app;
ALTER DEFAULT PRIVILEGES FOR ROLE qrdining_migrate IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO qrdining_app;

-- Backups read everything and write nothing; `pg_read_all_data` covers tables
-- created later without a per-table grant.
GRANT pg_read_all_data TO qrdining_backup;
GRANT pg_read_all_settings TO qrdining_backup;

-- Belt and braces: the app role may not create objects even inside `public`.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL

echo "roles: qrdining_migrate (owner), qrdining_app (DML), qrdining_backup (read-only)"
