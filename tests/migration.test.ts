import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { sqlite, migrate } from '../apps/api/db.ts';
import { repository } from '../apps/api/repository.ts';
import { deserialize, validate } from '../packages/design-model/index.ts';
test('a phase 1.5 database upgrades without losing data', async () => {
  const dir = mkdtempSync(tmpdir() + '/m-'), old = new DatabaseSync(dir + '/sayaf.db');
  old.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT UNIQUE,salt TEXT,hash TEXT);
  CREATE TABLE projects(id TEXT PRIMARY KEY,user TEXT REFERENCES users,name TEXT,type TEXT,content TEXT DEFAULT '',archived INTEGER DEFAULT 0,updated INTEGER);
  INSERT INTO users VALUES('u','a@b.co','s','h');`);
  const v1 = JSON.stringify({ schemaVersion: 1, id: 'p', brief: 'قديم', swatches: [], materials: [], faces: [] });
  old.prepare('INSERT INTO projects(id,user,name,content) VALUES(?,?,?,?)').run('p', 'u', 'n', v1); old.close();
  const db = sqlite(dir); await migrate(db); await migrate(db);
  const doc = deserialize((await repository(db).findProject('p', 'u'))!.content, 'p');
  assert.equal(doc.brief, 'قديم'); assert.equal(doc.schemaVersion, 2); assert.deepEqual(validate(doc, new Set()), []);
  assert.equal((await db.all('SELECT name FROM migrations')).length, 4);
});
