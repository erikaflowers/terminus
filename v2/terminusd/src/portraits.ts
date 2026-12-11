// Crew portraits: the illustrations in the Matilda repo's portraits/ folder (Renner.jpg, Heavy.jpg…),
// shown as agents' avatars. Served as 160px copies made with macOS `sips` and cached in
// ~/.terminus/portraits/, remade when the original changes. Read-only on the repo.

import { readdirSync, statSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { PROJECTS } from './repo.ts';

const SRC = join(PROJECTS, 'Matilda', 'portraits');
const CACHE = join(homedir(), '.terminus', 'portraits');
let list: { at: number; byKey: Map<string, string> } | null = null;

/** agentKey ("renner") → source file, for every portrait in the folder. */
function byKey(): Map<string, string> {
  if (list && Date.now() - list.at < 60000) return list.byKey;
  const m = new Map<string, string>();
  try { for (const f of readdirSync(SRC)) { const x = f.match(/^([A-Za-z][A-Za-z0-9-]*)\.(jpe?g|png)$/i); if (x) m.set(x[1].toLowerCase(), join(SRC, f)); } } catch { /* no folder */ }
  list = { at: Date.now(), byKey: m };
  return m;
}
export const portraitKeys = () => [...byKey().keys()];

/** The small JPEG for an agent key, or null. */
export function portrait(key: string): Buffer | null {
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(key)) return null;
  const src = byKey().get(key);
  if (!src) return null;
  const out = join(CACHE, `${key}.jpg`);
  try {
    const s = statSync(src);
    if (!existsSync(out) || statSync(out).mtimeMs < s.mtimeMs) {
      mkdirSync(CACHE, { recursive: true, mode: 0o700 });
      const r = spawnSync('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', '-Z', '160', src, '--out', out], { timeout: 10000, stdio: 'ignore' });
      if (r.status !== 0) return null;
    }
    return readFileSync(out);
  } catch { return null; }
}
