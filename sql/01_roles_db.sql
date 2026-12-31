-- 01_roles_db.sql  -- run as a superuser, connected to the maintenance database (postgres)
-- Creates the three database roles and an empty apexledger_db owned by apex_owner.
-- The passwords are classroom placeholders: change them for anything real.
SET client_min_messages = warning;

-- ---- preflight: stop early with a clear message instead of half-building -----------------------------------------
SELECT current_setting('server_version_num')::int >= 160000 AS pg16_ok \gset
\if :pg16_ok
\else
  \echo 'ERROR: PostgreSQL 16 or newer is required (the report, pgbench --failures-detailed and all tests are for PostgreSQL 16).'
  DO $$ BEGIN RAISE EXCEPTION 'PostgreSQL 16 or newer is required'; END $$;
\endif
-- A UTF8 database needs a template0 whose locale can host UTF8.  On Windows PostgreSQL allows UTF8 with any locale
-- (e.g. English_United States.1252).  Elsewhere the locale must be C/POSIX or a UTF-8 locale.
SELECT (version() ~* 'windows|mingw|visual c') AS is_win,
       pg_encoding_to_char(encoding) AS t0_enc, datctype AS t0_ctype
  FROM pg_database WHERE datname = 'template0' \gset
SELECT (:'is_win'::boolean OR :'t0_enc' = 'UTF8' OR :'t0_ctype' IN ('C', 'POSIX') OR :'t0_ctype' ~* 'utf-?8') AS utf8_ok \gset
\if :utf8_ok
\else
  \echo 'ERROR: this cluster (template0 encoding' :t0_enc ', locale' :t0_ctype ') cannot host a UTF8 database.'
  \echo '       Create the cluster with: initdb -E UTF8 --locale=C   (or a UTF-8 locale such as en_US.UTF-8) and run again.'
  DO $$ BEGIN RAISE EXCEPTION 'cluster locale/encoding is not compatible with a UTF8 database'; END $$;
\endif

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'apex_owner') THEN
        CREATE ROLE apex_owner    LOGIN PASSWORD 'change_me_owner'   NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'apex_app_user') THEN
        CREATE ROLE apex_app_user LOGIN PASSWORD 'change_me_app'     NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'apex_auditor') THEN
        CREATE ROLE apex_auditor  LOGIN PASSWORD 'change_me_auditor' NOSUPERUSER NOCREATEDB NOCREATEROLE;
    END IF;
END $$;

-- the database name defaults to apexledger_db; build.sh/build.ps1 can override it:  psql -v dbname=apexledger_bench -f 01_roles_db.sql
\if :{?dbname}
\else
  \set dbname apexledger_db
\endif
DROP DATABASE IF EXISTS :"dbname";
CREATE DATABASE :"dbname" OWNER apex_owner ENCODING 'UTF8' TEMPLATE template0;   -- template0: required when template1 is not UTF8 (typical Windows WIN1252 installs)
ALTER DATABASE :"dbname" SET timezone TO 'UTC';
REVOKE CONNECT ON DATABASE :"dbname" FROM PUBLIC;
GRANT  CONNECT ON DATABASE :"dbname" TO apex_owner, apex_app_user, apex_auditor;