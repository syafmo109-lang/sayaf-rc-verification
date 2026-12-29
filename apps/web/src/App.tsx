import { useEffect, useRef, useState, type FormEvent } from 'react';
import { dict, type Key, type Lang } from './i18n';

type Project = { revision: number; id: string; name: string; type: string; archived: number; updated: number; content: string;
  files: { id: string; name: string; size: number }[]; versions: { id: number; created: number }[] };
type T = (k: Key) => string;
type Ctx = { t: T; lang: Lang; run: (fn: () => unknown) => void; say: (k: Key | '') => void };

async function api(path: string, method = 'GET', body?: unknown) {
  const r = await fetch('/api' + path, { method, headers: { 'X-Sayaf': '1' }, body: body instanceof Blob ? body : body ? JSON.stringify(body) : undefined });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
}

export function App() {
  const [lang, setLang] = useState<Lang>((localStorage.getItem('lang') as Lang) || 'ar');
  const [logged, setLogged] = useState<boolean | null>(null);
  const [openId, setOpenId] = useState('');
  const [msg, say] = useState<Key | ''>('');
  const flush = useRef(async () => {});
  const t: T = k => dict[lang][k] ?? k;
  const run = (fn: () => unknown) => { say(''); Promise.resolve().then(fn).catch(e => {
    if (e.message === 'login_required') { setLogged(false); setOpenId(''); }
    say(e instanceof TypeError ? 'offline' : e.message);
  }); };
  const ctx = { t, lang, run, say };
  useEffect(() => { document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr'; localStorage.setItem('lang', lang); }, [lang]);
  useEffect(() => { api('/projects').then(() => setLogged(true), () => setLogged(false)); }, []);
  return <>
    <header><b>SAYAF</b>
      <button onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'English' : 'العربية'}</button>
      {logged && <button onClick={() => run(async () => { await flush.current(); await api('/logout', 'POST'); setOpenId(''); setLogged(false); })}>{t('logout')}</button>}
    </header>
    <main><p id="msg" role="status">{msg && t(msg)}</p>
      {logged === false && <Auth {...ctx} done={() => setLogged(true)} />}
      {logged && !openId && <Dashboard {...ctx} open={setOpenId} />}
      {logged && openId && <Editor key={openId} {...ctx} id={openId} flush={flush} back={() => setOpenId('')} />}
    </main>
  </>;
}

function Auth({ t, run, done }: Ctx & { done: () => void }) {
  const [email, setEmail] = useState(''), [password, setPassword] = useState('');
  const go = (path: string) => run(async () => { if (path === '/register') await api(path, 'POST', { email, password });
    await api('/login', 'POST', { email, password }); done(); });
  return <form onSubmit={e => { e.preventDefault(); go('/login'); }}>
    <input type="email" required autoComplete="email" placeholder={t('email')} value={email} onChange={e => setEmail(e.target.value)} />
    <input type="password" required minLength={8} placeholder={t('password')} value={password} onChange={e => setPassword(e.target.value)} />
    <button className="main">{t('login')}</button>
    <button type="button" onClick={e => e.currentTarget.form!.reportValidity() && go('/register')}>{t('register')}</button>
  </form>;
}

function Dashboard({ t, lang, run, open }: Ctx & { open: (id: string) => void }) {
  const [all, setAll] = useState<Project[] | null>(null);
  const [name, setName] = useState(''), [type, setType] = useState('0'), [q, setQ] = useState(''), [archived, setArchived] = useState(false);
  const types = t('types').split(',');
  const load = async () => setAll(await api('/projects'));
  useEffect(() => run(load), []);
  const act = (path: string, method: string, body?: unknown) => run(async () => { await api(path, method, body); await load(); });
  const create = (e: FormEvent) => { e.preventDefault(); run(async () => open((await api('/projects', 'POST', { name, type })).id)); };
  const items = all?.filter(p => !!p.archived === archived && p.name.toLowerCase().includes(q.toLowerCase()));
  return <div className="col">
    <form onSubmit={create}>
      <input required maxLength={100} placeholder={t('name')} value={name} onChange={e => setName(e.target.value)} />
      <select value={type} onChange={e => setType(e.target.value)}>{types.map((x, i) => <option key={i} value={i}>{x}</option>)}</select>
      <button className="main">{t('create')}</button>
    </form>
    <input type="search" placeholder={t('search')} value={q} onChange={e => setQ(e.target.value)} />
    <button onClick={() => setArchived(!archived)}>{t(archived ? 'active' : 'archived')}</button>
    <ul>{items?.map(p => <li key={p.id}>
      <span><strong>{p.name}</strong><br />{types[Number(p.type)]} | {new Date(p.updated).toLocaleDateString(lang)}</span>
      <span className="row">
        <button onClick={() => open(p.id)}>{t('open')}</button>
        <button onClick={() => act(`/projects/${p.id}/copy`, 'POST')}>{t('copy')}</button>
        <button onClick={() => act(`/projects/${p.id}`, 'PUT', { archived: p.archived ? 0 : 1 })}>{t(p.archived ? 'unarchive' : 'archive')}</button>
        <button onClick={() => confirm(t('confirm')) && act(`/projects/${p.id}`, 'DELETE')}>{t('del')}</button>
      </span></li>)}
      {items?.length === 0 && <li>{t('empty')}</li>}
    </ul>
  </div>;
}

function Editor({ t, lang, run, say, id, flush, back }: Ctx & { id: string; flush: { current: () => Promise<void> }; back: () => void }) {
  const [p, setP] = useState<Project>();
  const [content, setContent] = useState(''), [name, setName] = useState('');
  const latest = useRef(''), dirty = useRef(false), rev = useRef(0), stale = useRef(false), queue = useRef(Promise.resolve()), timer = useRef<number>(undefined);
  const [conflict, setConflict] = useState(false);
  const key = 'draft:' + id, url = '/projects/' + id;
  const mark = (v: boolean) => { stale.current = v; setConflict(v); };
  const onError = (e: Error): never => { if (e.message === 'conflict') mark(true); throw e; };
  const save = (extra = {}) => queue.current = queue.current.catch(() => {}).then(async () => {
    const sent = latest.current; say('saving');
    rev.current = (await api(url, 'PUT', { content: sent, revision: rev.current, ...extra }).catch(onError)).revision;
    if (latest.current === sent) { dirty.current = false; localStorage.removeItem(key); }
    say('saved');
  });
  const edit = (v: string) => {
    setContent(v); latest.current = v; dirty.current = true; localStorage.setItem(key, JSON.stringify({ rev: rev.current, text: v }));
    clearTimeout(timer.current); if (!stale.current) timer.current = window.setTimeout(() => run(() => save()), 800);
  };
  const load = async (useDraft = false) => {
    const d: Project = await api(url); setP(d); setName(d.name);
    let draft: { rev: number; text: string } | null = null;
    const stored = useDraft ? localStorage.getItem(key) : null;
    if (stored !== null) try { draft = JSON.parse(stored); } catch { draft = { rev: 0, text: stored }; }
    if (draft && typeof draft.text === 'string' && draft.text !== d.content) {
      rev.current = draft.rev; mark(draft.rev !== d.revision); edit(draft.text); if (stale.current) say('conflict');
    } else if (!dirty.current) { rev.current = d.revision; setContent(d.content); latest.current = d.content; }
  };
  const reload = () => { if (confirm(t('discard'))) run(async () => { clearTimeout(timer.current); localStorage.removeItem(key); dirty.current = false; mark(false); await load(); }); };
  flush.current = async () => { clearTimeout(timer.current); if (dirty.current && !stale.current) await save(); };
  useEffect(() => { run(() => load(true)); return () => { clearTimeout(timer.current); flush.current = async () => {}; }; }, []);
  if (!p) return null;
  const then = (fn: () => Promise<unknown>) => run(async () => { await flush.current(); await fn(); await load(); });
  return <div className="col">
    <button onClick={() => run(async () => { await flush.current(); back(); })}>{t('back')}</button>
    <div className="row"><input aria-label={t('name')} maxLength={100} value={name} onChange={e => setName(e.target.value)} />
      <button onClick={() => then(() => api(url, 'PUT', { name, revision: rev.current }).then(r => { rev.current = r.revision; }, onError))}>{t('rename')}</button></div>
    {conflict && <div role="alert" className="col">{t('conflict')}<button onClick={reload}>{t('reload')}</button></div>}
    <textarea aria-label={t('notes')} placeholder={t('notes')} value={content} onChange={e => edit(e.target.value)} />
    <button className="main" onClick={() => run(async () => { clearTimeout(timer.current); await save({ saveVersion: true }); await load(); })}>{t('version')}</button>
    <label className="col">{t('upload')}<input type="file" accept=".png,.jpg,.jpeg,.pdf" onChange={e => {
      const input = e.target, f = input.files?.[0];
      if (f) then(() => api(`${url}/files?name=${encodeURIComponent(f.name)}`, 'POST', f)); input.value = ''; }} /></label>
    <ul>{p.files.map(f => <li key={f.id}><a href={`/api${url}/files/${f.id}`}>{f.name}</a>{Math.ceil(f.size / 1024)} KB <button onClick={() => confirm(t('delFile')) && then(() => api(`${url}/files/${f.id}`, 'DELETE'))}>{t('del')}</button></li>)}</ul>
    <ul className="versions">{p.versions.map(v => <li key={v.id}>{new Date(v.created).toLocaleString(lang)}
      <button onClick={() => then(() => api(`${url}/restore/${v.id}`, 'POST', { revision: rev.current }).catch(onError))}>{t('restore')}</button>
      <button onClick={() => confirm(t('delVersion')) && then(() => api(`${url}/versions/${v.id}`, 'DELETE'))}>{t('del')}</button></li>)}</ul>
  </div>;
}
