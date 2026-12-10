// Writes the list of devices allowed to view Terminus (see access.ts). Run it by hand from a
// terminal after adding or removing a device: `npm run devices`.
// Allowed: this machine plus every device owned by the same Tailscale user, minus the names in
// TERMINUS_DENY_DEVICES (comma-separated) or --deny "Name,Other name".
// Shared-in nodes and other users' devices are never allowed.

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEVICES_FILE } from './access.ts';

const TS = process.env.TAILSCALE_BIN ?? '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
const argDeny = process.argv.indexOf('--deny') > -1 ? process.argv[process.argv.indexOf('--deny') + 1] : '';
const deny = new Set(`${process.env.TERMINUS_DENY_DEVICES ?? ''},${argDeny}`.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));

const d = JSON.parse(execFileSync(TS, ['status', '--json'], { encoding: 'utf8' }));
const me = d.Self?.UserID;
const devices: { name: string; os: string; ips: string[] }[] = [];
const skipped: string[] = [];
const consider = (p: any) => {
  const name = String(p.HostName ?? '');
  const short = String(p.DNSName ?? '').split('.')[0].toLowerCase();
  if (deny.has(name.toLowerCase()) || deny.has(short)) { skipped.push(`${name} (denied)`); return; }
  devices.push({ name: p.DNSName ? short : name, os: p.OS ?? '', ips: p.TailscaleIPs ?? [] });
};
consider(d.Self);
for (const p of Object.values<any>(d.Peer ?? {})) {
  if (p.ShareeNode) continue;
  if (p.UserID !== me) { skipped.push(`${p.HostName} (another user)`); continue; }
  consider(p);
}
mkdirSync(dirname(DEVICES_FILE), { recursive: true });
writeFileSync(DEVICES_FILE, JSON.stringify({ written: new Date().toISOString(), devices }, null, 2) + '\n', { mode: 0o600 });
console.log(`Allowed (${devices.length}): ${devices.map((x) => x.name).join(', ')}`);
console.log(`Not allowed: ${skipped.join(', ') || 'none'}`);
console.log(`Wrote ${DEVICES_FILE}`);
