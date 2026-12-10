// Who may look. Transcripts are private, and the tailnet also holds family devices.
// Tailscale serve proxies tailnet requests to us from 127.0.0.1 with the caller's tailnet IP in
// X-Forwarded-For. Only IPs listed in the devices file are allowed. The file is written by
// `npm run devices` (src/devices.ts), because the Mac App Store Tailscale CLI can't run from a
// LaunchAgent. Fails closed: no file, or an unknown IP, means 403. Direct loopback requests
// (no forwarding headers) come from this machine and are allowed.

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { IncomingMessage } from 'node:http';

export const DEVICES_FILE = process.env.TERMINUS_DEVICES_FILE ?? join(homedir(), '.config', 'terminus', 'devices.json');

let allowed = new Map<string, string>(); // ip -> device name
let mtime = 0;

function load() {
  try {
    const m = statSync(DEVICES_FILE).mtimeMs;
    if (m === mtime) return;
    const d = JSON.parse(readFileSync(DEVICES_FILE, 'utf8'));
    const next = new Map<string, string>();
    for (const dev of d.devices ?? []) for (const ip of dev.ips ?? []) next.set(ip, dev.name);
    allowed = next; mtime = m;
    console.log(`${new Date().toISOString()} allowed devices: ${[...new Set(next.values())].join(', ')}`);
  } catch {
    if (mtime !== -1) console.error(`${new Date().toISOString()} no readable devices file at ${DEVICES_FILE}; tailnet access refused`);
    allowed = new Map(); mtime = -1;
  }
}

export function check(req: IncomingMessage): { ok: boolean; who: string } {
  const fwd = req.headers['x-forwarded-for'];
  if (!fwd) {
    // Anything carrying Tailscale's identity headers came through the tailnet; without an IP we can't vet it.
    if (Object.keys(req.headers).some((h) => h.startsWith('tailscale-'))) return { ok: false, who: 'tailnet (no address)' };
    return { ok: true, who: 'local' };
  }
  load();
  // Tailscale appends the real caller to whatever X-Forwarded-For the client sent, so only the last entry is trustworthy.
  const ip = String(Array.isArray(fwd) ? fwd[fwd.length - 1] : fwd).split(',').pop()!.trim();
  const name = allowed.get(ip);
  return name ? { ok: true, who: name } : { ok: false, who: ip };
}
