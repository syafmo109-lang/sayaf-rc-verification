import { assertDatabase } from './assert-db.ts';
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs'; import { tmpdir } from 'node:os';
const dir = mkdtempSync(tmpdir() + '/h-');
Object.assign(process.env, { DATA_DIR: dir, NODE_ENV: 'test', QUOTA_BYTES: '1000', MAX_FILES: '20' });
test('copy, versions, quotas, failures, isolation', async () => {
  const { server, db, storage, sweep } = await import('../apps/api/server.ts');
  await assertDatabase(db);
  await new Promise<void>(r => server.listen(0, r)); test.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://localhost:${(server.address() as any).port}/api`;
  const call = async (path: string, method = 'GET', body?: any, cookie = '') => {
    if ((method === 'PUT' && body?.revision === undefined) || path.includes('/restore/'))
      body = { ...body, revision: (await (await fetch(base + path.split('/restore/')[0], { headers: { cookie } })).json() as any).revision };
    if (path === '/register') { await fetch(base + path, { method, headers: { 'x-sayaf': '1' }, body: JSON.stringify(body) }); path = '/login'; }
    const r = await fetch(base + path, { method, headers: { 'x-sayaf': '1', cookie }, body: body instanceof Uint8Array ? body : body && JSON.stringify(body) });
    return { s: r.status, c: r.headers.get('set-cookie')?.split(';')[0] ?? '', d: r.headers.get('content-type') === 'application/json' ? await r.json() as any : null };
  };
  const creds = { email: 'a@b.co', password: 'password123' };
  const a = (await call('/register', 'POST', creds)).c, b = (await call('/register', 'POST', { ...creds, email: 'x@b.co' })).c;
  const id = (await call('/projects', 'POST', { name: 'n', type: '2' }, a)).d.id, P = '/projects/' + id;
  const svg = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const up = () => call(P + '/files?name=a.svg', 'POST', svg, a), get = async (p = P) => (await call(p, 'GET', undefined, a)).d;
  const stored = () => readdirSync(dir + '/files').length;
  const f1 = (await up()).d.id, f2 = (await up()).d.id;

  const doc = (await get()).document;
  const el = { name: '', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false };
  doc.brief = `keep ${f1} ${id}`;
  doc.faces[0].layers = [{ id: 'L', name: f1, elements: [{ ...el, id: 'T', kind: 'text', text: f1, size: 5, dir: 'rtl', fill: { pattern: { fileId: f2, scale: 1 } }, weight: 700, align: 'center' },
    { ...el, id: 'I', kind: 'image', fileId: f1, width: 1, height: 1 }, { ...el, id: 'J', kind: 'image', fileId: f2, width: 1, height: 1 }] }];
  assert.equal((await call(P, 'PUT', { document: doc, saveVersion: true }, a)).s, 200);
  const n = (await get()).versions.length;
  await call(P, 'PUT', { saveVersion: true }, a);
  assert.equal((await get()).versions.length, n, 'no duplicate version');

  const copy = await get('/projects/' + (await call(P + '/copy', 'POST', undefined, a)).d.id);
  const [text, i1, i2] = copy.document.faces[0].layers[0].elements;
  assert.equal(copy.content, doc.brief); assert.equal(text.text, f1); assert.notEqual(text.id, 'T');
  assert.deepEqual([i1.fileId, i2.fileId].sort(), copy.files.map((f: any) => f.id).sort()); assert.notEqual(i1.fileId, f1);
  assert.equal(copy.versions.length, n); assert.equal(text.fill.pattern.fileId, i2.fileId); assert.equal(text.weight, 700);
  assert.deepEqual(await get().then(p => p.document), doc, 'original untouched');
  await call(`/projects/${copy.id}/restore/${copy.versions[0].id}`, 'POST', undefined, a);
  assert.equal((await get('/projects/' + copy.id)).document.faces[0].layers[0].elements[1].fileId, i1.fileId);

  assert.equal((await call(`${P}/files/${f1}`, 'DELETE', undefined, a)).s, 409);
  for (const [path, method] of [[P, 'GET'], [P, 'PUT'], [P, 'DELETE'], [P + '/copy', 'POST'], [`${P}/files/${f1}`, 'GET'], [P + '/files', 'POST'], [`${P}/restore/1`, 'POST']])
    assert.equal((await call(path, method, undefined, b)).s, 404, method + path);

  const before = stored(), put = storage.put, del = storage.delete, tx = db.tx;
  storage.put = async () => { throw new Error('disk'); };
  assert.equal((await up()).s, 500); assert.equal((await call(P + '/copy', 'POST', undefined, a)).s, 500);
  storage.put = put; db.tx = async () => { throw new Error('db'); };
  assert.equal((await up()).s, 500); assert.equal((await call(P, 'PUT', { content: 'lost' }, a)).s, 500); assert.equal((await call(P, 'DELETE', undefined, a)).s, 500);
  db.tx = tx;
  assert.equal(stored(), before); assert.equal((await get()).content, doc.brief);
  storage.delete = async () => { throw new Error('disk'); };
  assert.equal((await call(P, 'DELETE', undefined, a)).s, 200); assert.equal(stored(), before);
  storage.delete = del; await sweep(Date.now() + 1); assert.equal(stored(), before - 2);

  const q = '/projects/' + (await call('/projects', 'POST', { name: 'q' }, a)).d.id;
  assert.equal((await call(q + '/files', 'POST', new TextEncoder().encode('<svg onload="x()"/>'), a)).s, 415);
  assert.equal((await call(q + '/files', 'POST', new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Array(2000).fill(0)]), a)).s, 413);
  assert.equal((await call(q + '/files', 'POST', new Uint8Array(11 * 1024 * 1024), a).catch(() => ({ s: 413 }))).s, 413);
  let last = 0; for (let i = 0; i < 6; i++) last = (await call('/login', 'POST', { ...creds, password: 'wrongpass1' })).s;
  assert.equal(last, 429);
  assert.ok((await db.get("SELECT MAX(n) AS n FROM limits WHERE key LIKE 'login:%'") as { n: number }).n > 5);
});
