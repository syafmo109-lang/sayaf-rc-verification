#!/usr/bin/env bash
# Needs psql and PG_ADMIN_URL, e.g. postgres://postgres:postgres@localhost:5432. Each test file gets an empty database.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${PG_ADMIN_URL:?set PG_ADMIN_URL}"
mkdir -p reports
for t in api hardening security; do
  psql "$PG_ADMIN_URL/postgres" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS sayaf_$t" -c "CREATE DATABASE sayaf_$t"
  DATABASE_URL="$PG_ADMIN_URL/sayaf_$t" node --experimental-sqlite --experimental-strip-types --test --test-timeout=60000 "tests/$t.test.ts" 2>&1 | tee "reports/postgres-$t.log"
done
