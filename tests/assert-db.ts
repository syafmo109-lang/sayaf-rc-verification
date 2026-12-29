import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from '../apps/api/db.ts';
/** EXPECT_DB is set by the runner, independently of DATABASE_URL which the server reads. */
export async function assertDatabase(db: Database) {
  const expected = process.env.EXPECT_DB ?? 'sqlite';
  assert.equal(db.dialect, expected, `server is using ${db.dialect}, expected ${expected}`);
  const sql = expected === 'postgres' ? 'SELECT current_database() AS name, version() AS version' : "SELECT 'local' AS name, sqlite_version() AS version";
  const info = await db.get(sql) as { name: string; version: string };
  console.log(`DATABASE adapter=${db.dialect} name=${info.name} version=${info.version}`);
  if (expected === 'postgres') {
    assert.equal(info.name, process.env.EXPECT_DB_NAME, 'connected to the wrong database');
    assert.ok(!existsSync(join(process.env.DATA_DIR!, 'sayaf.db')), 'a SQLite file was created');
  }
}
