import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { sqlite, postgres, migrate, type Database, type Pool, type Query } from './db.ts';
import { clientIp } from './client-ip.ts';
import { repository, type Repository } from './repository.ts';
import { localStorage, type StorageProvider } from './storage.ts';
import { createDocument, deserialize, serialize, validate, cloneDocument, fileRefs } from '../../packages/design-model/index.ts';

const DATA = process.env.DATA_DIR ?? './data';
mkdirSync(DATA, { recursive: true });
/* PostgreSQL when DATABASE_URL is set, otherwise SQLite. */
async function open(url: string | undefined): Promise<Database> {
  if (!url) return sqlite(DATA);
  const driver: string = 'pg'; // loaded only when used
  const { default: pg } = await import(driver) as { default: { types: { setTypeParser(oid: number, parse: (v: string) => number): void };
    Pool: new (o: { connectionString: string; allowExitOnIdle: boolean }) => Pool } };
  pg.types.setTypeParser(20, Number); // BIGINT
  return postgres(new pg.Pool({ connectionString: url, allowExitOnIdle: true }));
}
export const db = await open(process.env.DATABASE_URL);
export const storage: StorageProvider = localStorage(join(DATA, 'files'));
await migrate(db);
const repo = repository(db);
const QUOTA = Number(process.env.QUOTA_BYTES ?? 100 * 1024 * 1024), MAX_FILES = Number(process.env.MAX_FILES ?? 200), MAX_VERSIONS = Number(process.env.MAX_VERSIONS ?? 100);
const TRUSTED = new Set((process.env.TRUSTED_PROXIES ?? '').split(',').map(x => x.trim()).filter(Boolean));
class HttpError extends Error { status: number; constructor(s: number, m: string) { super(m); this.status = s; } }
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
async function body(req: IncomingMessage, max: number): Promise<Buffer> {
  const parts: Buffer[] = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new HttpError(413, 'too_large'); parts.push(c); }
  return Buffer.concat(parts);
}
function sniff(b: Buffer): string | null {
  if (b.subarray(0, 4).toString('hex') === '89504e47') return 'image/png';
  if (b.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (b.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (/^\s*(<\?xml[\s\S]*?)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(b.subarray(0, 2000).toString())) return 'image/svg+xml';
  return null;
}
function send(res: ServerResponse, status: number, data: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}
async function limit(key: string, max: number, ms: number) {
  const now = Date.now();
  if ((await repo.hit(key, now + ms, now, now)).n > max) throw new HttpError(429, 'too_many_attempts');
}
const inTx = <T>(user: string, fn: (r: Repository) => Promise<T>) => db.tx(async (q: Query) => { const r = repository(q); await r.lockUser(user); return fn(r); });
/* Every key is listed in `trash` before it is written, and leaves the list only when its row commits. */
async function stage(key: string, data: Buffer) { await repo.addTrash(key, Date.now()); await storage.put(key, data); }
async function drop(keys: string[]) {
  for (const k of keys) try { await storage.delete(k); await repo.dropTrash(k); } catch (e) { console.error('cleanup pending', k, e); }
}
export async function sweep(before = Date.now() - 6e5) { await drop((await repo.oldTrash(before)).map(x => x.key)); await repo.purgeSessions(Date.now()); await repo.purgeDevices(Date.now()); }
async function checkQuota(r: Repository, user: string, count: number, bytes: number) {
  const u = await r.usage(user);
  if (u.n + count > MAX_FILES || u.total + bytes > QUOTA) throw new HttpError(413, 'quota_exceeded');
}
/* Manual versions are never deleted automatically. At the limit only the oldest non-manual one makes room. */
async function snapshot(r: Repository, id: string, content: string, kind: 'auto' | 'manual' | 'safety') {
  const last = await r.lastVersion(id), manual = kind === 'manual' ? 1 : 0;
  if (last?.content === content) { if (manual) await r.keepVersion(last.id); return; }
  if (kind === 'auto' && last && Date.now() - last.created < 60000) return;
  if ((await r.countVersions(id)).n >= MAX_VERSIONS) {
    const old = await r.oldestAuto(id);
    if (old) await r.removeVersion(old.id);
    else if (kind === 'auto') return;
    else throw new HttpError(409, 'version_limit');
  }
  await r.addVersion(id, content, Date.now(), manual);
}
async function session(res: ServerResponse, user: string, newDevice: boolean) {
  const t = randomBytes(32).toString('hex');
  await repo.purgeSessions(Date.now());
  await repo.addSession(sha(t), user, Date.now() + 7 * 864e5);
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  const cookies = [`sid=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800${secure}`];
  if (newDevice) {
    const d = randomBytes(32).toString('hex');
    await repo.addDevice(sha(d), user, Date.now() + 90 * 864e5);
    cookies.push(`dev=${d}; HttpOnly; SameSite=Strict; Path=/api/login; Max-Age=7776000${secure}`);
  }
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Set-Cookie': cookies });
  res.end('{"ok":true}');
}

async function api(req: IncomingMessage, res: ServerResponse, path: string) {
  const m = req.method!;
  if (m !== 'GET' && req.headers['x-sayaf'] !== '1') throw new HttpError(403, 'forbidden');
  const json = async (): Promise<Record<string, unknown>> => { try { return JSON.parse((await body(req, 1e6)).toString() || '{}') ?? {}; } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'bad_json'); } };
  const ip = clientIp(req.socket.remoteAddress ?? '', [req.headers['x-forwarded-for']].flat().join(','), TRUSTED);

  if (m === 'POST' && (path === '/register' || path === '/login')) {
    const b = await json(), email = String(b.email ?? '').trim().toLowerCase(), pw = String(b.password ?? '');
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 200 || pw.length < 8 || pw.length > 200) throw new HttpError(400, 'bad_credentials_format');
    if (path === '/register') {
      await limit('reg:' + ip, 10, 36e5);
      /* Same work and same answer whether or not the address is taken. */
      const id = randomUUID(), salt = randomBytes(16).toString('hex');
      const hashed = scryptSync(pw, salt, 64).toString('hex');
      try { await repo.addUser(id, email, salt, hashed); } catch (e) { if (!await repo.userByEmail(email)) throw e; }
      return send(res, 202, { ok: true });
    }
    const key = 'login:' + sha(ip + '|' + email);
    await limit('ip:' + ip, 50, 9e5); await limit(key, 5, 9e5);
    /* Guesses spread over many sources share one budget. A browser that signed in before has its own, so the owner stays in. */
    const device = /(?:^|; )dev=([a-f0-9]{64})/.exec(req.headers.cookie ?? '')?.[1];
    const known = device && await repo.findDevice(sha(device), email, Date.now());
    if (known) await limit('dev:' + known.token, 10, 9e5); else await limit('acct:' + sha(email), 30, 36e5);
    const u = await repo.userByEmail(email);
    const hash = scryptSync(pw, u?.salt ?? 'no-such-user', 64);
    if (!u || !timingSafeEqual(hash, Buffer.from(u.hash, 'hex'))) throw new HttpError(401, 'wrong_login');
    await repo.unhit(key); return session(res, u.id, !known);
  }

  const token = /(?:^|; )sid=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1];
  const s = token && await repo.sessionUser(sha(token), Date.now());
  if (!s) throw new HttpError(401, 'login_required');
  const user: string = s.user;
  await limit('api:' + user, 600, 6e4);
  if (m === 'POST' && path === '/logout') { await repo.endSession(sha(token!)); return send(res, 200, {}); }
  if (path === '/projects') {
    if (m === 'GET') return send(res, 200, await repo.listProjects(user));
    if (m === 'POST') {
      const b = await json(), name = String(b.name ?? '').trim().slice(0, 100), type = String(b.type ?? '13').slice(0, 30), id = randomUUID();
      if (!name) throw new HttpError(400, 'name_required');
      await inTx(user, async r => { await r.addProject(id, user, name, type, Date.now()); await r.setContent(serialize(createDocument(id, type)), Date.now(), id); });
      return send(res, 201, { id });
    }
  }
  const [, root, id, sub, subId] = path.split('/');
  const find = async (r: Repository) => { const p = root === 'projects' && await r.findProject(id, user); if (!p) throw new HttpError(404, 'not_found'); return p; };
  const p = await find(repo);

  if (!sub && m === 'GET') { const doc = deserialize(p.content, id); return send(res, 200, { ...p, document: doc, content: doc.brief, versions: await repo.listVersions(id), files: await repo.listFiles(id) }); }
  if (!sub && m === 'PUT') {
    const b = await json();
    await inTx(user, async r => {
      const p = await find(r);
      if ((b.content !== undefined || b.document || b.name !== undefined || b.saveVersion) && b.revision !== p.revision) throw new HttpError(409, 'conflict');
      const name = String(b.name ?? p.name).trim().slice(0, 100) || p.name;
      let content: string;
      try {
        const next = deserialize(b.document ? JSON.stringify(b.document) : p.content, id);
        if (b.content !== undefined) next.brief = String(b.content);
        const owned = new Set<string>((await r.listFiles(id)).map(x => x.id));
        if (next.id !== id || validate(next, owned).length) throw new Error();
        content = serialize(next);
      } catch { throw new HttpError(400, 'invalid_document'); }
      if (content !== p.content) await snapshot(r, id, p.content, 'auto');
      if (b.saveVersion) await snapshot(r, id, content, 'manual'); else if (content !== p.content) await snapshot(r, id, content, 'auto');
      await r.updateProject(name, content, Number(b.archived ?? p.archived) ? 1 : 0, Date.now(), id);
    }).then(async () => send(res, 200, { revision: (await find(repo)).revision }));
    return;
  }
  if (!sub && m === 'DELETE') {
    const keys = await inTx(user, async r => {
      await find(r);
      const keys: string[] = (await r.projectFiles(id)).map(f => f.id);
      for (const k of keys) await r.addTrash(k, Date.now());
      await r.deleteProject(id); return keys;
    });
    await drop(keys); return send(res, 200, {});
  }
  if (sub === 'restore' && m === 'POST') {
    const b = await json();
    await inTx(user, async r => {
      const p = await find(r), v = await r.versionContent(Number(subId), id);
      if (!v) throw new HttpError(404, 'not_found');
      if (b.revision !== p.revision) throw new HttpError(409, 'conflict');
      await snapshot(r, id, p.content, 'safety');
      await r.setContent(v.content, Date.now(), id);
    });
    return send(res, 200, {});
  }
  if (sub === 'versions' && m === 'DELETE') {
    await inTx(user, async r => {
      const p = await find(r), v = await r.versionById(Number(subId), id);
      if (!v) throw new HttpError(404, 'not_found');
      if (v.content === p.content) throw new HttpError(409, 'version_is_current');
      if (v.manual && (await r.countManual(id)).n <= 1) throw new HttpError(409, 'last_version');
      await r.removeVersion(v.id);
    });
    return send(res, 200, {});
  }
  if (sub === 'copy' && m === 'POST') {
    await limit('copy:' + user, 20, 36e5);
    const nid = randomUUID(), files = await repo.allFiles(id), ids = new Map<string, string>(files.map(f => [f.id, randomUUID()]));
    await checkQuota(repo, user, files.length, files.reduce((n, f) => n + f.size, 0));
    try {
      for (const f of files) await stage(ids.get(f.id)!, await storage.get(f.id));
      await inTx(user, async r => {
        const p = await find(r), copy = (raw: string) => serialize(cloneDocument(deserialize(raw, id), nid, ids, randomUUID));
        await checkQuota(r, user, files.length, files.reduce((n, f) => n + f.size, 0));
        await r.insertCopy(nid, user, p.name + ' (2)', p.type, copy(p.content), Date.now());
        for (const f of files) { await r.addFile(ids.get(f.id)!, nid, f.name, f.mime, f.size); await r.dropTrash(ids.get(f.id)!); }
        for (const v of await r.history(id)) await r.addVersion(nid, copy(v.content), v.created, v.manual);
      });
    } catch (e) { await drop(files.map(f => ids.get(f.id)!)); throw e; }
    return send(res, 201, { id: nid });
  }
  if (sub === 'files' && m === 'POST') {
    await limit('upload:' + user, 60, 36e5);
    const data = await body(req, 10 * 1024 * 1024), mime = sniff(data);
    if (!mime) throw new HttpError(415, 'unsupported_file');
    if (mime === 'image/svg+xml') throw new HttpError(415, 'svg_disabled');
    const fid = randomUUID(), name = String(new URL(req.url!, 'http://x').searchParams.get('name') ?? 'file').slice(0, 150);
    await checkQuota(repo, user, 1, data.length);
    try {
      await stage(fid, data);
      await inTx(user, async r => { await find(r); await checkQuota(r, user, 1, data.length); await r.addFile(fid, id, name, mime, data.length); await r.dropTrash(fid); });
    } catch (e) { await drop([fid]); throw e; }
    return send(res, 201, { id: fid });
  }
  if (sub === 'files' && m === 'DELETE') {
    await inTx(user, async r => {
      const p = await find(r);
      if (!await r.fileById(subId, id)) throw new HttpError(404, 'not_found');
      const docs = [p, ...await r.history(id)];
      if (docs.some(d => fileRefs(deserialize(d.content, id)).has(subId))) throw new HttpError(409, 'file_in_use');
      await r.addTrash(subId, Date.now()); await r.removeFile(subId);
    });
    await drop([subId]); return send(res, 200, {});
  }
  if (sub === 'files' && m === 'GET') {
    const f = await repo.fileById(subId, id);
    if (!f) throw new HttpError(404, 'not_found');
    const data = await storage.get(f.id);
    res.writeHead(200, { 'Content-Type': f.mime, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox', 'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}` });
    return res.end(data);
  }
  throw new HttpError(404, 'not_found');
}

const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const publicFiles = ['index.html', 'app.js', 'sw.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

export const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url!, 'http://x').pathname;
    if (path.startsWith('/api/')) return void await api(req, res, path.slice(4));
    const file = path === '/' ? 'index.html' : path.slice(1);
    if (!publicFiles.includes(file)) throw new HttpError(404, 'not_found');
    res.writeHead(200, { 'Content-Type': types[extname(file)], 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" });
    res.end(readFileSync(new URL('../web/dist/' + file, import.meta.url)));
  } catch (e) {
    if (!(e instanceof HttpError)) console.error(e);
    if (e instanceof HttpError && e.status === 413) res.setHeader('Connection', 'close');
    send(res, e instanceof HttpError ? e.status : 500, { error: e instanceof HttpError ? e.message : 'server_error' });
  }
});
server.requestTimeout = 30000;
if (process.env.NODE_ENV !== 'test') await sweep(), setInterval(() => sweep().catch(console.error), 36e5).unref();
if (process.env.NODE_ENV !== 'test') server.listen(Number(process.env.PORT ?? 3000), () => console.log('SAYAF: http://localhost:' + (process.env.PORT ?? 3000)));
