// Crew portraits: the illustrations in the Matilda repo's portraits/ folder (Renner.jpg, Heavy.jpg…),
// shown as agents' avatars. Served as 160px copies made with macOS `sips` and cached in
// ~/.terminus/portraits/, remade when the original changes. Read-only on the repo.

import { readdirSync, statSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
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

// Where the face is in each 1024px picture: left, top, side. Without one, the whole picture is used.
const FACE: Record<string, [number, number, number]> = {
  adoni: [164, 0, 696], clarke: [205, 0, 778], decker: [225, 41, 553], eliza: [205, 0, 614], gallow: [307, 41, 389], heavy: [279, 20, 442],
  julian: [295, 20, 459], kogan: [131, 0, 737], lee: [184, 12, 635], manu: [246, 20, 532], qin: [184, 33, 655], reed: [205, 49, 676],
  renic: [176, 41, 635], renner: [184, 0, 799], samantha: [156, 12, 758], sellivan: [225, 49, 532], siddig: [295, 20, 459],
};
/** The face alone at 128px, for the small marks on a Relic board. */
export function face(key: string): Buffer | null {
  const src = byKey().get(key);
  if (!src) return null;
  const out = join(CACHE, `${key}-face.jpg`), f = FACE[key];
  try {
    if (!existsSync(out) || statSync(out).mtimeMs < statSync(src).mtimeMs) {
      mkdirSync(CACHE, { recursive: true, mode: 0o700 });
      const crop = f ? ['-c', String(f[2]), String(f[2]), '--cropOffset', String(f[1]), String(f[0])] : [];
      const cut = spawnSync('/usr/bin/sips', [...crop, '-s', 'format', 'png', src, '--out', out + '.png'], { timeout: 10000, stdio: 'ignore' });
      const small = cut.status === 0 && spawnSync('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', '-Z', '128', out + '.png', '--out', out], { timeout: 10000, stdio: 'ignore' });
      rmSync(out + '.png', { force: true });
      if (!small || small.status !== 0) return null;
    }
    return readFileSync(out);
  } catch { return null; }
}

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
