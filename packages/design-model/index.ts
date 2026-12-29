/** Units are millimetres. Files are referenced by id, never embedded. */
export type Gradient = { angle: number; stops: { offset: number; hex: string }[] };
export type Paint = { swatch: string } | { hex: string } | { gradient: Gradient } | { pattern: { fileId: string; scale: number } };
type Base = { id: string; name: string; x: number; y: number; rotation: number; opacity: number; locked: boolean; hidden: boolean };
export type Element = Base & (
  | { kind: 'rect'; width: number; height: number; fill: Paint }
  | { kind: 'text'; text: string; fontFileId?: string; size: number; weight?: number; lineHeight?: number; align?: 'start' | 'center' | 'end'; dir: 'rtl' | 'ltr'; fill: Paint }
  | { kind: 'path'; d: string; fill?: Paint; stroke?: Paint }
  | { kind: 'image'; fileId: string; width: number; height: number }
  | { kind: 'group'; children: Element[] });
export type Layer = { id: string; name: string; elements: Element[] };
export type Face = { id: string; role: string; width: number; height: number; materialId?: string; layers: Layer[] };
export type DesignDocument = { schemaVersion: 2; id: string; brief: string; swatches: { id: string; hex: string }[];
  materials: { id: string; name: string; thickness: number }[]; faces: Face[] };

const isObj = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: any) => typeof v === 'string';
const num = (v: any) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6;
const pos = (v: any) => num(v) && v > 0;
const hex = (v: any) => str(v) && /^#[0-9a-f]{6}$/i.test(v);

export function validate(doc: any, fileIds: Set<string>): string[] {
  const errors: string[] = [], ids = new Set<string>(), swatches = new Set<string>(), materials = new Set<string>();
  const check = (ok: unknown, code: string, at: unknown) => { if (!ok) errors.push(code + ':' + at); return !!ok; };
  const list = (v: any, code: string): any[] => check(Array.isArray(v), code, 'list') ? v.filter((x: any) => check(isObj(x), code, 'item')) : [];
  const unique = (v: any) => { check(str(v.id) && v.id && !ids.has(v.id), 'bad_id', v.id); ids.add(v.id); };
  const paint = (p: any, at: string) => {
    if (!isObj(p)) return check(false, 'bad_paint', at);
    if ('swatch' in p) check(swatches.has(p.swatch), 'missing_swatch', at);
    else if ('hex' in p) check(hex(p.hex), 'bad_color', at);
    else if ('pattern' in p) check(fileIds.has(p.pattern?.fileId) && pos(p.pattern.scale), 'bad_pattern', at);
    else { const g = p.gradient, st = g?.stops; check(num(g?.angle) && Array.isArray(st) && st.length >= 2 && st.every((s: any, i: number) =>
      hex(s?.hex) && num(s.offset) && s.offset >= 0 && s.offset <= 1 && (!i || s.offset >= st[i - 1].offset)), 'bad_gradient', at); }
  };
  const element = (e: any, depth: number) => {
    unique(e);
    check(str(e.name) && typeof e.locked === 'boolean' && typeof e.hidden === 'boolean', 'bad_element', e.id);
    check([e.x, e.y, e.rotation, e.opacity].every(num) && e.opacity >= 0 && e.opacity <= 1, 'bad_transform', e.id);
    if (e.kind === 'rect') { check(pos(e.width) && pos(e.height), 'bad_size', e.id); paint(e.fill, e.id); }
    else if (e.kind === 'image') { check(pos(e.width) && pos(e.height), 'bad_size', e.id); check(fileIds.has(e.fileId), 'missing_file', e.fileId); }
    else if (e.kind === 'text') { check((e.weight === undefined || (num(e.weight) && e.weight >= 1 && e.weight <= 1000)) && (e.lineHeight === undefined || pos(e.lineHeight)) && (e.align === undefined || ['start', 'center', 'end'].includes(e.align)), 'bad_typography', e.id);
      check(str(e.text) && pos(e.size) && (e.dir === 'rtl' || e.dir === 'ltr'), 'bad_text', e.id); paint(e.fill, e.id);
      if (e.fontFileId !== undefined) check(fileIds.has(e.fontFileId), 'missing_file', e.fontFileId); }
    else if (e.kind === 'path') { check(str(e.d) && /^\s*[Mm][MmLlHhVvCcSsQqTtAaZzeE0-9+\-.,\s]*$/.test(e.d), 'bad_path', e.id);
      if (e.fill !== undefined) paint(e.fill, e.id); if (e.stroke !== undefined) paint(e.stroke, e.id); }
    else if (e.kind === 'group') { if (check(depth < 32, 'too_deep', e.id)) list(e.children, 'bad_group').forEach(c => element(c, depth + 1)); }
    else check(false, 'bad_kind', e.id);
  };
  if (!check(isObj(doc) && doc.schemaVersion === 2 && str(doc.id) && str(doc.brief), 'bad_document', 'root')) return errors;
  for (const s of list(doc.swatches, 'bad_swatches')) { unique(s); check(hex(s.hex), 'bad_color', s.id); swatches.add(s.id); }
  for (const m of list(doc.materials, 'bad_materials')) { unique(m); check(str(m.name) && pos(m.thickness), 'bad_material', m.id); materials.add(m.id); }
  for (const f of list(doc.faces, 'bad_faces')) {
    unique(f); check(str(f.role), 'bad_face', f.id); check(pos(f.width) && pos(f.height), 'bad_size', f.id);
    if (f.materialId !== undefined) check(materials.has(f.materialId), 'missing_material', f.materialId);
    for (const l of list(f.layers, 'bad_layers')) { unique(l); check(str(l.name), 'bad_layer', l.id); list(l.elements, 'bad_elements').forEach(e => element(e, 0)); }
  }
  return errors;
}

const allElements = (doc: DesignDocument) => { const out: any[] = [], walk = (e: any) => { out.push(e); e.children?.forEach(walk); };
  doc.faces.forEach(f => f.layers.forEach(l => l.elements.forEach(walk))); return out; };
export const fileRefs = (doc: DesignDocument) => new Set<string>(allElements(doc).flatMap(e => [e.fileId, e.fontFileId, e.fill?.pattern?.fileId, e.stroke?.pattern?.fileId].filter(Boolean)));

/** Changes identity fields only. Share `ids` across versions so the same object keeps the same new id. */
export function cloneDocument(doc: DesignDocument, id: string, ids: Map<string, string>, newId: () => string): DesignDocument {
  const copy = structuredClone(doc), map = (old: string) => ids.get(old) ?? (ids.set(old, newId()), ids.get(old)!);
  copy.id = id;
  for (const f of copy.faces) { f.id = map(f.id); for (const l of f.layers) l.id = map(l.id); }
  for (const e of allElements(copy)) { e.id = map(e.id); if (e.fileId) e.fileId = map(e.fileId); if (e.fontFileId) e.fontFileId = map(e.fontFileId);
    for (const p of [e.fill, e.stroke]) if (p?.pattern) p.pattern.fileId = map(p.pattern.fileId); }
  return copy;
}

export function createDocument(id: string, type: string): DesignDocument {
  const face = (role: string, width: number, height: number): Face => ({ id: role, role, width, height, layers: [] });
  const faces = type === '2' || type === '3'
    ? [face('front', 250, 320), face('back', 250, 320), face('left', 100, 320), face('right', 100, 320), face('bottom', 250, 100)]
    : [face('artboard', 210, 297)];
  return { schemaVersion: 2, id, brief: '', swatches: [], materials: [], faces };
}
export const serialize = (doc: DesignDocument): string => JSON.stringify(doc);
/** Upgrades older schemas. Text saved before documents existed becomes the brief. */
export function deserialize(raw: string, id: string): DesignDocument {
  let d: any; try { d = JSON.parse(raw); } catch {}
  if (!d?.schemaVersion) return { ...createDocument(id, '13'), brief: raw };
  if (d.schemaVersion === 1) d = { ...d, schemaVersion: 2, brief: d.brief ?? '' };
  if (d.schemaVersion !== 2) throw new Error('unsupported_schema');
  return d;
}
