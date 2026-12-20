-- CI test fixture only. Run once on a fresh, disposable PostgreSQL instance.
DO $$
BEGIN
  IF current_database() <> 'frame9_auth_test' OR current_user <> 'frame9_setup' THEN
    RAISE EXCEPTION 'Wrong FRAME.9 fixture';
  END IF;
END $$;
CREATE ROLE frame9_reader LOGIN PASSWORD 'local_fixture' NOSUPERUSER NOCREATEDB NOCREATEROLE;
GRANT USAGE ON SCHEMA public TO frame9_reader;
GRANT SELECT ON "user", "session", "account", "verification" TO frame9_reader;
ALTER ROLE frame9_reader SET default_transaction_read_only = on;
