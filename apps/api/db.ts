import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
export type Value = string | number | null;
export interface Query { run(sql: string, ...p: Value[]): Promise<void>; get(sql: string, ...p: Value[]): Promise<unknown>; all(sql: string, ...p: Value[]): Promise<unknown[]>; }
type Client = { query(sql: string, params?: Value[]): Promise<{ rows: Record<string, unknown>[] }> };
export type Pool = Client & { connect(): Promise<Client & { release(): void }> };
export interface Database extends Query { dialect: 'sqlite' | 'postgres'; tx<T>(fn: (q: Query) => Promise<T>): Promise<T>; }

export function sqlite(dir: string): Database {
  const db = new DatabaseSync(join(dir, 'sayaf.db'));
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  const raw: Query = {
    run: async (s, ...p) => { db.prepare(s).run(...p); }, get: async (s, ...p) => db.prepare(s).get(...p), all: async (s, ...p) => db.prepare(s).all(...p) };
  let tail: Promise<unknown> = Promise.resolve(); // one connection: nothing may interleave with a transaction
  const lock = <T>(fn: () => Promise<T>): Promise<T> => { const r = tail.then(fn); tail = r.catch(() => {}); return r; };
  return { dialect: 'sqlite', run: (s, ...p) => lock(() => raw.run(s, ...p)), get: (s, ...p) => lock(() => raw.get(s, ...p)), all: (s, ...p) => lock(() => raw.all(s, ...p)),
    tx: fn => lock(async () => { db.exec('BEGIN IMMEDIATE'); try { const r = await fn(raw); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } }) };
}

/** Pass a `pg` Pool. NOT yet tested against a real server. */
export function postgres(pool: Pool): Database {
  const bind = (c: Client): Query => {
    const q = async (s: string, p: Value[]) => { let i = 0; const { rows } = await c.query(s.replace(/\?/g, () => '$' + ++i), p);
      for (const r of rows) for (const k of ['updated', 'created', 'expires', 'n', 'total']) if (r[k] != null) r[k] = Number(r[k]);
      return rows; };
    return { run: async (s, ...p) => { await q(s, p); }, get: async (s, ...p) => (await q(s, p))[0], all: (s, ...p) => q(s, p) };
  };
  return { ...bind(pool), dialect: 'postgres', async tx(fn) {
    const c = await pool.connect();
    try { await c.query('BEGIN'); const r = await fn(bind(c)); await c.query('COMMIT'); return r; }
    catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); } } };
}

export async function migrate(db: Database) {
  await db.run('CREATE TABLE IF NOT EXISTS migrations(name TEXT PRIMARY KEY)');
  const dir = new URL('./migrations/', import.meta.url);
  for (const name of readdirSync(dir).sort()) await db.tx(async q => {
    if (await q.get('SELECT name FROM migrations WHERE name=?', name)) return;
    let sql = readFileSync(new URL(name, dir), 'utf8');
    if (db.dialect === 'postgres') sql = sql.replace('id INTEGER PRIMARY KEY', 'id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY');
    for (const s of sql.split(';')) if (s.trim()) await q.run(s);
    await q.run('INSERT INTO migrations VALUES(?)', name);
  });
}
