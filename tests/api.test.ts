import { assertDatabase } from './assert-db.ts';
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os';
process.env.DATA_DIR = mkdtempSync(tmpdir() + '/s-'); process.env.NODE_ENV = 'test';
test('phase 1 flow', async () => {
  const { server, db } = await import('../apps/api/server.ts');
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
  const a = (await call('/register', 'POST', creds)).c;
  const b = (await call('/register', 'POST', { ...creds, email: 'x@b.co' })).c;
  assert.equal((await call('/login', 'POST', { ...creds, password: 'wrongpass1' })).s, 401);
  const id = (await call('/projects', 'POST', { name: 'متجر', type: '2' }, a)).d.id;
  const P = '/projects/' + id;
  await call(P, 'PUT', { content: 'one', saveVersion: true }, a);
  await call(P, 'PUT', { content: 'two' }, a);
  assert.equal((await call(P, 'GET', undefined, b)).s, 404);
  const v = (await call(P, 'GET', undefined, a)).d.versions;
  const one = v[0].id;
  await call(`${P}/restore/${one}`, 'POST', undefined, a);
  const p = (await call(P, 'GET', undefined, a)).d;
  assert.equal(p.content, 'one'); assert.equal(p.versions.length, 3);
  assert.equal((await call(P + '/files?name=x.png', 'POST', new TextEncoder().encode('fake'), a)).s, 415);
  assert.equal((await call(P + '/files?name=l.svg', 'POST', new Uint8Array([0x89, 0x50, 0x4e, 0x47]), a)).s, 201);
  const doc = (await call(P, 'GET', undefined, a)).d.document;
  assert.equal(doc.faces.length, 5);
  doc.swatches = [{ id: 's', hex: '#8c6a3f' }];
  assert.equal((await call(P, 'PUT', { document: doc, saveVersion: true }, a)).s, 200);
  const saved = (await call(P, 'GET', undefined, a)).d.versions[0].id;
  await call(P, 'PUT', { document: { ...doc, swatches: [] } }, a);
  await call(`${P}/restore/${saved}`, 'POST', undefined, a);
  assert.equal((await call(P, 'GET', undefined, a)).d.document.swatches.length, 1);
  assert.equal((await call(P, 'PUT', { document: { ...doc, swatches: [{ id: 's', hex: 'red' }] } }, a)).s, 400);
  const fid = (await call(P, 'GET', undefined, a)).d.files[0].id;
  assert.equal((await call(`${P}/files/${fid}`, 'GET', undefined, b)).s, 404);
  assert.equal((await call(`${P}/files/${fid}`, 'DELETE', undefined, b)).s, 404);
  assert.equal((await call(P + '/copy', 'POST', undefined, a)).s, 201);
  assert.equal((await call(P, 'DELETE', undefined, a)).s, 200);
  await call('/logout', 'POST', undefined, a);
  assert.equal((await call('/projects', 'GET', undefined, a)).s, 401);

});
