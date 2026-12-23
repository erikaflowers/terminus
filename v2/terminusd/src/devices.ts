// Writes the list of devices allowed to view Terminus (see access.ts). Run it by hand from a
// terminal after adding or removing a device: `npm run devices`.
// Allowed: this machine plus every device owned by the same Tailscale user, minus the denied ones.
// --deny "Name,Other name" denies devices and --allow "Name" takes that back. Denied devices are kept in the
// file, by name and by Tailscale id, so a later plain run (or a renamed device) doesn't let them in again.
// Relic reads the same file.
// Shared-in nodes and other users' devices are never allowed.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEVICES_FILE } from './access.ts';

const TS = process.env.TAILSCALE_BIN ?? '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
const names = (flag: string) => { const i = process.argv.indexOf(flag); return i < 0 ? [] : (process.argv[i + 1] ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean); };
const argDeny = names('--deny'), argAllow = names('--allow');

interface Denied { name: string; id: string }
let before: Denied[] = [];
try { before = JSON.parse(readFileSync(DEVICES_FILE, 'utf8')).denied ?? []; }
catch (e: any) {
  // An unreadable file may have held denied devices, so don't write a new one over it.
  if (e.code !== 'ENOENT') { console.error(`Can't read ${DEVICES_FILE} (${e.message}). Fix or remove it, then run this again with --deny.`); process.exit(1); }
}
const denied: Denied[] = [];
const used = new Set<string>();

const d = JSON.parse(execFileSync(TS, ['status', '--json'], { encoding: 'utf8' }));
const me = d.Self?.UserID;
const devices: { name: string; os: string; ips: string[] }[] = [];
const skipped: string[] = [];
const seen = new Set<string>(); // the ids of every device decided on below
const consider = (p: any) => {
  const name = String(p.HostName ?? '');
  const short = String(p.DNSName ?? '').split('.')[0].toLowerCase();
  seen.add(p.ID);
  const isIn = (list: string[]) => { const hit = list.filter((n) => n === name.toLowerCase() || n === short); hit.forEach((n) => used.add(n)); return hit.length > 0; };
  const was = before.some((x) => x.id === p.ID || x.name === short);
  if (isIn(argDeny) || (was && !isIn(argAllow))) { denied.push({ name: short, id: p.ID }); skipped.push(`${name} (denied)`); return; }
  devices.push({ name: p.DNSName ? short : name, os: p.OS ?? '', ips: p.TailscaleIPs ?? [] });
};
consider(d.Self);
for (const p of Object.values<any>(d.Peer ?? {})) {
  if (p.ShareeNode) continue;
  if (p.UserID !== me) { skipped.push(`${p.HostName} (another user)`); continue; }
  consider(p);
}
const unknown = [...argDeny, ...argAllow].filter((n) => !used.has(n));
if (unknown.length) { console.error(`No change to make for: ${unknown.join(', ')}. Nothing was written. Your devices: ${[...devices, ...denied].map((x) => x.name).join(', ')}`); process.exit(1); }
// A denied device that is off the tailnet for now stays denied.
for (const x of before) if (!seen.has(x.id) && !denied.some((y) => y.name === x.name) && !devices.some((y) => y.name === x.name)) denied.push(x);
mkdirSync(dirname(DEVICES_FILE), { recursive: true });
writeFileSync(DEVICES_FILE + '.new', JSON.stringify({ written: new Date().toISOString(), devices, denied }, null, 2) + '\n', { mode: 0o600 });
renameSync(DEVICES_FILE + '.new', DEVICES_FILE);
console.log(`Allowed (${devices.length}): ${devices.map((x) => x.name).join(', ')}`);
console.log(`Not allowed: ${skipped.join(', ') || 'none'}`);
console.log(`Wrote ${DEVICES_FILE}`);
