#!/usr/bin/env bash
# Needs psql and PG_ADMIN_URL, e.g. postgres://postgres:postgres@localhost:5432. Each test file gets an empty database.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${PG_ADMIN_URL:?set PG_ADMIN_URL}"
mkdir -p reports
for t in api hardening security; do
  psql "$PG_ADMIN_URL/postgres" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS sayaf_$t" -c "CREATE DATABASE sayaf_$t"
  EXPECT_DB=postgres EXPECT_DB_NAME="sayaf_$t" DATABASE_URL="$PG_ADMIN_URL/sayaf_$t" node --experimental-sqlite --experimental-strip-types --test --test-timeout=60000 "tests/$t.test.ts" 2>&1 | tee "reports/postgres-$t.log"
  # asked from psql, outside the application: the rows must be in this PostgreSQL database
  users=$(psql "$PG_ADMIN_URL/sayaf_$t" -v ON_ERROR_STOP=1 -tAc "SELECT count(*) FROM users")
  echo "PSQL database=sayaf_$t users=$users" | tee -a "reports/postgres-$t.log"
  [ "$users" -gt 0 ] || { echo "FAIL: no rows reached PostgreSQL"; exit 1; }
done
