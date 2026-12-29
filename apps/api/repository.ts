import type { Query, Value } from './db.ts';
export type UserRow = { id: string; email: string; salt: string; hash: string };
export type ProjectRow = { id: string; user: string; name: string; type: string; content: string; archived: number; updated: number; revision: number };
export type FileRow = { id: string; project: string; name: string; mime: string; size: number };
export type VersionRow = { id: number; manual: number; content: string; created: number };
type Run<A extends Value[]> = (...a: A) => Promise<void>;
type One<A extends Value[], T> = (...a: A) => Promise<T | undefined>;
type Get<A extends Value[], T> = (...a: A) => Promise<T>;
type N = { n: number };
export interface Repository {
  addSession: Run<[string, string, number]>; lastVersion: One<[string], VersionRow>; addVersion: Run<[string, string, number, number]>;
  userByEmail: One<[string], UserRow>; addUser: Run<[string, string, string, string]>; sessionUser: One<[string, number], { user: string }>;
  endSession: Run<[string]>; listProjects: Get<[string], Omit<ProjectRow, 'content'>[]>; addProject: Run<[string, string, string, string, number]>;
  findProject: One<[string, string], ProjectRow>; listVersions: Get<[string], Pick<VersionRow, 'id' | 'created'>[]>;
  listFiles: Get<[string], Pick<FileRow, 'id' | 'name' | 'size'>[]>; updateProject: Run<[string, string, number, number, string]>;
  projectFiles: Get<[string], { id: string }[]>; deleteProject: Run<[string]>; versionContent: One<[number, string], { content: string }>;
  setContent: Run<[string, number, string]>; insertCopy: Run<[string, string, string, string, string, number]>; allFiles: Get<[string], FileRow[]>;
  addFile: Run<[string, string, string, string, number]>; fileById: One<[string, string], FileRow>; removeFile: Run<[string]>; purgeSessions: Run<[number]>;
  keepVersion: Run<[number]>; countVersions: Get<[string], N>; oldestAuto: One<[string], { id: number }>; removeVersion: Run<[number]>;
  versionById: One<[number, string], Omit<VersionRow, 'created'>>; countManual: Get<[string], N>;
  addDevice: Run<[string, string, number]>; findDevice: One<[string, string, number], { token: string }>; purgeDevices: Run<[number]>;
  lockUser: Run<[string]>; usage: Get<[string], N & { total: number }>; history: Get<[string], Omit<VersionRow, 'id'>[]>;
  addTrash: Run<[string, number]>; dropTrash: Run<[string]>; oldTrash: Get<[number], { key: string }[]>; hit: Get<[string, number, number, number], N>; unhit: Run<[string]>;
}
const queries = {
  addSession: ["INSERT INTO sessions VALUES(?,?,?)", 'run'],
  lastVersion: ["SELECT id,manual,content,created FROM versions WHERE project=? ORDER BY id DESC LIMIT 1", 'get'],
  addVersion: ["INSERT INTO versions(project,content,created,manual) VALUES(?,?,?,?)", 'run'],
  userByEmail: ["SELECT * FROM users WHERE email=?", 'get'],
  addUser: ["INSERT INTO users VALUES(?,?,?,?)", 'run'],
  sessionUser: ["SELECT \"user\" FROM sessions WHERE token=? AND expires>?", 'get'],
  endSession: ["DELETE FROM sessions WHERE token=?", 'run'],
  listProjects: ["SELECT id,name,type,archived,updated FROM projects WHERE \"user\"=? ORDER BY updated DESC", 'all'],
  addProject: ["INSERT INTO projects(id,\"user\",name,type,updated) VALUES(?,?,?,?,?)", 'run'],
  findProject: ["SELECT * FROM projects WHERE id=? AND \"user\"=?", 'get'],
  listVersions: ["SELECT id,created FROM versions WHERE project=? ORDER BY id DESC LIMIT 500", 'all'],
  listFiles: ["SELECT id,name,size FROM files WHERE project=?", 'all'],
  updateProject: ["UPDATE projects SET name=?,content=?,archived=?,updated=?,revision=revision+1 WHERE id=?", 'run'],
  projectFiles: ["SELECT id FROM files WHERE project=?", 'all'],
  deleteProject: ["DELETE FROM projects WHERE id=?", 'run'],
  versionContent: ["SELECT content FROM versions WHERE id=? AND project=?", 'get'],
  setContent: ["UPDATE projects SET content=?,updated=?,revision=revision+1 WHERE id=?", 'run'],
  insertCopy: ["INSERT INTO projects(id,\"user\",name,type,content,updated) VALUES(?,?,?,?,?,?)", 'run'],
  allFiles: ["SELECT * FROM files WHERE project=?", 'all'],
  addFile: ["INSERT INTO files VALUES(?,?,?,?,?)", 'run'],
  fileById: ["SELECT * FROM files WHERE id=? AND project=?", 'get'],
  removeFile: ["DELETE FROM files WHERE id=?", 'run'],
  purgeSessions: ["DELETE FROM sessions WHERE expires<?", 'run'],
  keepVersion: ["UPDATE versions SET manual=1 WHERE id=?", 'run'],
  countVersions: ["SELECT COUNT(*) AS n FROM versions WHERE project=?", 'get'],
  oldestAuto: ["SELECT id FROM versions WHERE project=? AND manual=0 ORDER BY id LIMIT 1", 'get'],
  removeVersion: ["DELETE FROM versions WHERE id=?", 'run'],
  versionById: ["SELECT id,manual,content FROM versions WHERE id=? AND project=?", 'get'],
  countManual: ["SELECT COUNT(*) AS n FROM versions WHERE project=? AND manual=1", 'get'],
  addDevice: ["INSERT INTO devices VALUES(?,?,?)", 'run'],
  findDevice: ["SELECT d.token FROM devices d JOIN users u ON u.id=d.\"user\" WHERE d.token=? AND u.email=? AND d.expires>?", 'get'],
  purgeDevices: ["DELETE FROM devices WHERE expires<?", 'run'],
  lockUser: ["UPDATE users SET email=email WHERE id=?", 'run'],
  usage: ["SELECT COUNT(*) AS n, COALESCE(SUM(f.size),0) AS total FROM files f JOIN projects p ON p.id=f.project WHERE p.\"user\"=?", 'get'],
  history: ["SELECT content,created,manual FROM versions WHERE project=? ORDER BY id", 'all'],
  addTrash: ["INSERT INTO trash VALUES(?,?)", 'run'],
  dropTrash: ["DELETE FROM trash WHERE key=?", 'run'],
  oldTrash: ["SELECT key FROM trash WHERE created<?", 'all'],
  hit: ["INSERT INTO limits VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET n=CASE WHEN limits.reset<? THEN 1 ELSE limits.n+1 END, reset=CASE WHEN limits.reset<? THEN excluded.reset ELSE limits.reset END RETURNING n", 'get'],
  unhit: ["DELETE FROM limits WHERE key=?", 'run'],
} as const satisfies Record<keyof Repository, readonly [string, 'run' | 'get' | 'all']>;
export const repository = (q: Query): Repository => Object.fromEntries(Object.entries(queries).map(([name, [sql, mode]]) =>
  [name, (...args: Value[]) => q[mode](sql, ...args)])) as unknown as Repository;
