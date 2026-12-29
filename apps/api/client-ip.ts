import { isIP } from 'node:net';
const clean = (ip: string) => ip.trim().replace(/^::ffff:/i, '');
/** X-Forwarded-For is read only when the TCP peer is a listed proxy, from right to left. */
export function clientIp(peer: string, forwarded: string | undefined, trusted: ReadonlySet<string>): string {
  let ip = clean(peer);
  const chain = (forwarded ?? '').split(',').map(clean);
  while (trusted.has(ip)) { const next = chain.pop(); if (!next || !isIP(next)) break; ip = next; }
  return ip;
}
