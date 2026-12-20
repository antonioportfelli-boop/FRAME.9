# Rebuilding the FRAME.9 web output

Use the same Linux architecture, Node 22.24.0, lockfile, build flags and
source epoch in clean directories. Review the dependency lock before building.
No deployment or database migrations are needed.

```sh
export SOURCE_DATE_EPOCH="$(git log -1 --format=%ct)"
export DATABASE_URL=''
npm ci --ignore-scripts --no-audit --no-fund
npm run build:repro
node scripts/check-repro-output.mjs
# Run the authentication fixture below after building.
```

The optional build normalizes generated route metadata and one SSR symbol
before Vite assigns chunk names. Nitro writes its metadata last, so the wrapper
sets only the date field to the supplied source epoch after a successful build.
Use the CI job timestamps for actual build times. No executable files are
rewritten after bundling. Review the virtual modules when upgrading TanStack or
Nitro. The narrow transforms reject unexpected formats.

The comparison job unpacks the candidate twice, installs dependencies
separately, and compares sorted relative file names and SHA-256 values across
the entire output, including dotfiles. Each build must preserve the tracked
route tree and serve the root and login routes through the built handler.
The existing authentication suite also runs against each build. File modes,
empty directories, ownership and mtimes are outside this comparison.
A match says nothing about signing, release authorization or the Linux CLI.
The default build, development server and migration commands are unchanged.

## Authentication fixture

The built authentication test needs schema introspection on the first
enabled request. Start an empty, isolated PostgreSQL 17 test instance
bound only to loopback with initial user frame9_setup and database
frame9_auth_test. No application database is accepted. Set PGPORT to the
temporary port and run the following against that instance once before
the authentication test. Discard the instance after both builds.

```sh
psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U frame9_setup -d frame9_auth_test \
  -f migrations/auth/0001_auth.sql -f scripts/auth-test-reader.sql
export FRAME9_AUTH_TEST_PORT="$PGPORT"
npm run test:auth-route
```

The test uses the separate frame9_reader fixture, with SELECT only on
the four empty tables. Disabled routes must still return 404. Missing or
invalid sessions must never read protected data. The build itself uses
no database URL and does not apply schema changes.
