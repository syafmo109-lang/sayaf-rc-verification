import { mkdirSync } from 'node:fs';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { join, basename } from 'node:path';
export interface StorageProvider { put(key: string, data: Buffer): Promise<void>; get(key: string): Promise<Buffer>; delete(key: string): Promise<void>; }
export function localStorage(dir: string): StorageProvider {
  mkdirSync(dir, { recursive: true });
  const at = (key: string) => join(dir, basename(key));
  return { put: (k, d) => writeFile(at(k), d), get: k => readFile(at(k)), delete: k => rm(at(k), { force: true }) };
}
