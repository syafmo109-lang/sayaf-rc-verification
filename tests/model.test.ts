import test from 'node:test'; import assert from 'node:assert/strict';
import { validate, createDocument, deserialize } from '../packages/design-model/index.ts';
test('validation and migration', () => {
  const doc: any = createDocument('d', '0');
  assert.deepEqual(validate(doc, new Set()), []);
  const base = { name: '', x: 0, y: 0, rotation: 0, opacity: 1, locked: false, hidden: false };
  doc.faces[0].layers = [{ id: 'l', name: 'l', elements: [{ ...base, id: 'l', kind: 'group', children: [
    { ...base, id: 'p', kind: 'path', d: 'url(x)' }, { ...base, id: 'u', kind: 'video' },
    { ...base, id: 'r', kind: 'rect', width: -1, height: 1, fill: { gradient: { angle: 0, stops: [] } } }] }] }];
  const codes = validate(doc, new Set()).map(e => e.split(':')[0]);
  for (const c of ['bad_id', 'bad_path', 'bad_kind', 'bad_size', 'bad_gradient']) assert.ok(codes.includes(c), c);
  for (const junk of [null, 5, {}, { schemaVersion: 2, id: 'd', brief: '', faces: [null] }]) assert.ok(validate(junk, new Set()).length);
  assert.equal(deserialize('{"schemaVersion":1,"id":"d","swatches":[],"materials":[],"faces":[]}', 'd').schemaVersion, 2);
  assert.equal(deserialize('old notes', 'd').brief, 'old notes');
});
