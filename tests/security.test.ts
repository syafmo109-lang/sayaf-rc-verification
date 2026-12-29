import { assertDatabase } from './assert-db.ts';
import test from 'node:test'; import assert from 'node:assert/strict';
import { request } from 'node:http'; import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os';
Object.assign(process.env, { DATA_DIR: mkdtempSync(tmpdir() + '/x-'), NODE_ENV: 'test', MAX_FILES: '2', MAX_VERSIONS: '3', TRUSTED_PROXIES: '127.0.0.9' });
test('lockout, sessions, limits, concurrency', async () => {
  const { server, db } = await import('../apps/api/server.ts');
  await assertDatabase(db);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r)); test.after(() => { server.closeAllConnections(); server.close(); });
  const port = (server.address() as { port: number }).port;
  type Reply = { s: number; c: string; d: any };
  const call = (path: string, method = 'GET', body?: unknown, cookie = '', ip = '127.0.0.1', extra: Record<string, string> = {}): Promise<Reply> => new Promise<Reply>((ok, fail) => {
    const r = request({ port, host: '127.0.0.1', localAddress: ip, path: '/api' + path, method, agent: false, headers: { 'x-sayaf': '1', cookie, ...extra } }, res => {
      let text = ''; res.on('data', c => text += c); res.on('end', () => ok({ s: res.statusCode!, c: res.headers['set-cookie']?.[0].split(';')[0] ?? '', d: JSON.parse(text) })); });
    r.on('error', fail); r.end(body instanceof Uint8Array ? body : body ? JSON.stringify(body) : undefined);
  }).then(x => path === '/register' && x.s === 202 ? call('/login', method, body, '', ip, extra) : x);
  const me = { email: 'owner@b.co', password: 'password123' }, bad = { ...me, password: 'wrongpass1' };
  let a = (await call('/register', 'POST', me)).c;
  for (let i = 0; i < 8; i++) await call('/login', 'POST', bad, '', '127.0.0.2');
  assert.equal((await call('/login', 'POST', me, '', '127.0.0.2')).s, 429, 'attacker source blocked');
  assert.equal((await call('/login', 'POST', me)).s, 200, 'owner not locked out');
  assert.deepEqual((await call('/login', 'POST', { ...bad, email: 'nobody@b.co' })).d, (await call('/login', 'POST', bad)).d);
  assert.ok(!JSON.stringify(await db.all('SELECT * FROM limits')).includes('owner@'));
  let last = 0; for (let i = 0; i < 11; i++) last = (await call('/register', 'POST', { ...me, email: i + '@r.co' }, '', '127.0.0.3')).s;
  assert.equal(last, 429); assert.equal((await db.get('SELECT COUNT(*) AS n FROM users') as { n: number }).n, 11);

  // many sources against one account, then against an address that does not exist
  const first = await new Promise<string>(ok => request({ port, host: '127.0.0.1', path: '/api/login', method: 'POST', agent: false, headers: { 'x-sayaf': '1' } },
    res => ok(res.headers['set-cookie']![1].split(';')[0])).end(JSON.stringify(me)));
  for (const email of [me.email, 'ghost@b.co']) {
    for (let i = 0; i < 35; i++) await call('/login', 'POST', { ...bad, email }, '', '127.0.1.' + (1 + i % 7));
    assert.equal((await call('/login', 'POST', { ...me, email }, '', '127.0.2.1')).s, 429, email);
  }
  assert.equal((await call('/login', 'POST', me, first, '127.0.2.2')).s, 200, 'known device still signs in');
  // forwarded header: ignored from an untrusted peer, honoured from the trusted proxy
  const via = (peer: string, xff: string) => call('/login', 'POST', { ...bad, email: 'p@b.co' }, '', peer, { 'x-forwarded-for': xff }).then(r => r.s);
  for (let i = 0; i < 5; i++) await via('127.0.0.4', '1.1.1.' + i);
  assert.equal(await via('127.0.0.4', '9.9.9.9'), 429, 'spoofed header must not reset the limit');
  for (let i = 0; i < 5; i++) await via('127.0.0.9', '2.2.2.2');
  assert.equal(await via('127.0.0.9', '6.6.6.6, 2.2.2.2'), 429);
  assert.equal(await via('127.0.0.9', '3.3.3.3'), 401);
  const hashes = () => db.all('SELECT email,hash FROM users ORDER BY email').then(JSON.stringify);
  const before = await hashes();
  await call('/register', 'POST', { ...me, password: 'another-pass1' }, '', '127.0.0.5');
  assert.equal(await hashes(), before, 'registering a taken address changes nothing');

  const P = '/projects/' + (await call('/projects', 'POST', { name: 'n' }, a)).d.id;
  const get = async () => (await call(P, 'GET', undefined, a)).d;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  await call(P + '/files', 'POST', png, a);
  const both = await Promise.all([0, 1].map(() => call(P + '/files', 'POST', png, a)));
  assert.deepEqual(both.map(r => r.s).sort(), [201, 413]); assert.equal((await db.get('SELECT COUNT(*) AS n FROM files') as { n: number }).n, 2);
  assert.equal((await call(P + '/files', 'POST', new TextEncoder().encode('<svg></svg>'), a)).d.error, 'svg_disabled');

  const rev = (await get()).revision;
  const two = await Promise.all(['one', 'two'].map(content => call(P, 'PUT', { content, revision: rev }, a)));
  assert.deepEqual(two.map(r => r.s).sort(), [200, 409]);
  assert.equal((await get()).content, two[0].s === 200 ? 'one' : 'two');
  assert.equal((await call(P, 'PUT', { content: 'no revision' }, a)).s, 409);
  const save = async (content: string) => (await call(P, 'PUT', { content, saveVersion: true, revision: (await get()).revision }, a)).s;
  const codes = []; for (const c of ['v1', 'v2', 'v3', 'v4']) codes.push(await save(c));
  assert.deepEqual(codes, [200, 200, 200, 409]); assert.equal((await get()).content, 'v3');
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM versions WHERE manual=1') as { n: number }).n, 3);

  const ids = async () => (await get()).versions.map((v: { id: number }) => v.id);
  const [v3, v2, v1] = await ids();
  const del = async (v: number, cookie = a) => (await call(`${P}/versions/${v}`, 'DELETE', undefined, cookie)).d.error ?? 'ok';
  const restore = async () => call(`${P}/restore/${v1}`, 'POST', { revision: (await get()).revision }, a);
  const other = (await call('/register', 'POST', { ...me, email: 'z@b.co' }, '', '127.0.0.6')).c;
  assert.equal(await del(v3), 'version_is_current'); assert.equal(await del(v1, other), 'not_found');
  await call(P, 'PUT', { content: 'draft', revision: (await get()).revision }, a);
  assert.equal((await restore()).d.error, 'version_limit'); assert.equal((await get()).content, 'draft');
  assert.equal(await del(v2), 'ok'); assert.equal((await restore()).s, 200); assert.equal((await get()).content, 'v1');
  assert.ok((await db.all("SELECT content FROM versions")).some(v => (v as { content: string }).content.includes('draft')), 'draft kept');
  assert.equal(await del(v3), 'ok'); await call(P, 'PUT', { content: 'z', revision: (await get()).revision }, a);
  assert.equal(await del(v1), 'last_version');

  await db.run('UPDATE sessions SET expires=0');
  assert.equal((await call(P, 'GET', undefined, a)).s, 401, 'expired');
  a = (await call('/login', 'POST', me)).c; await call('/logout', 'POST', undefined, a);
  assert.equal((await call(P, 'GET', undefined, a)).s, 401, 'revoked');
});
