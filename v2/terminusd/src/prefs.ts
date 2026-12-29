// Allison's display preferences, kept on the Mini (~/.terminus/prefs.json) so every device she opens
// Terminus on looks the same. Only known keys and values are stored.

import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const DIR = join(homedir(), '.terminus');
const FILE = join(DIR, 'prefs.json');

export const SKINS = ['bauhaus', 'bauhaus-night', 'orbital', 'orbital-night', 'warm-earth'] as const;
export interface Prefs { skin: (typeof SKINS)[number] }
const DEFAULTS: Prefs = { skin: 'bauhaus' };

let cache: Prefs | null = null;

export function getPrefs(): Prefs {
  if (cache) return cache;
  try {
    const raw = JSON.parse(readFileSync(FILE, 'utf8'));
    cache = { ...DEFAULTS, ...(SKINS.includes(raw?.skin) ? { skin: raw.skin } : {}) };
  } catch { cache = { ...DEFAULTS }; }
  return cache;
}

/** Apply a partial update. Returns the new prefs, or an error for an unknown value. */
export function setPrefs(p: any): { prefs?: Prefs; error?: string } {
  const next = { ...getPrefs() };
  if (p?.skin !== undefined) {
    if (!SKINS.includes(p.skin)) return { error: 'unknown skin' };
    next.skin = p.skin;
  }
  mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const tmp = FILE + '.tmp';
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, FILE);
  cache = next;
  return { prefs: next };
}
