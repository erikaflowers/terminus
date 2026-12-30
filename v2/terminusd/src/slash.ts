// What the composer offers as you type: "/" commands and "@" files, like Claude Code's own input.
// Built-in commands come from commands.json (harvested from Claude Code's own "/" menu); custom
// commands and skills are read live from disk so new ones show up without a rebuild.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface Cmd { name: string; desc: string; kind: 'built-in' | 'custom' | 'skill' }

const HARVEST = (() => {
  try { return JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'commands.json'), 'utf8')).commands as { name: string; desc: string }[]; }
  catch { return []; }
})();

function frontDesc(file: string): string {
  try {
    const txt = readFileSync(file, 'utf8').slice(0, 4000);
    const fm = txt.match(/^---\n([\s\S]*?)\n---/);
    const d = fm?.[1].match(/^description:\s*["']?(.+?)["']?\s*$/m)?.[1];
    if (d) return d.slice(0, 110);
    return (txt.replace(/^---[\s\S]*?---\n/, '').split('\n').find((l) => l.trim() && !l.startsWith('#')) ?? '').slice(0, 110);
  } catch { return ''; }
}

function commandsIn(dir: string, prefix = ''): Cmd[] {
  const out: Cmd[] = [];
  let ents: any[] = [];
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (e.isDirectory()) out.push(...commandsIn(join(dir, e.name), prefix + e.name + ':'));
    else if (e.name.endsWith('.md')) out.push({ name: prefix + e.name.slice(0, -3), desc: frontDesc(join(dir, e.name)), kind: 'custom' });
  }
  return out;
}
function skillsIn(dir: string): Cmd[] {
  const out: Cmd[] = [];
  let ents: any[] = [];
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) if (e.isDirectory() && existsSync(join(dir, e.name, 'SKILL.md'))) out.push({ name: e.name, desc: frontDesc(join(dir, e.name, 'SKILL.md')), kind: 'skill' });
  return out;
}

export function commandsFor(cwd: string, repo?: string): Cmd[] {
  const seen = new Map<string, Cmd>();
  const add = (c: Cmd) => { if (!seen.has(c.name)) seen.set(c.name, c); };
  for (const base of [cwd, repo].filter(Boolean) as string[]) {
    commandsIn(join(base, '.claude', 'commands')).forEach(add);
    skillsIn(join(base, '.claude', 'skills')).forEach(add);
  }
  commandsIn(join(homedir(), '.claude', 'commands')).forEach(add);
  skillsIn(join(homedir(), '.claude', 'skills')).forEach(add);
  for (const c of HARVEST) add({ ...c, kind: 'built-in' });
  return [...seen.values()];
}

// ── @ files ─────────────────────────────────────────────────────────────────────
const lsCache = new Map<string, { at: number; files: string[] }>();
function lsFiles(dir: string): Promise<string[]> {
  const hit = lsCache.get(dir);
  if (hit && Date.now() - hit.at < 30_000) return Promise.resolve(hit.files);
  return new Promise((res) => execFile('git', ['-C', dir, 'ls-files', '-co', '--exclude-standard'], { maxBuffer: 16 << 20, timeout: 5000 }, (err, out) => {
    const files = err ? [] : String(out).split('\n').filter(Boolean);
    lsCache.set(dir, { at: Date.now(), files });
    res(files);
  }));
}

const SECRETISH = /(^|\/)(\.env(\..*)?|.*\.pem|.*\.key|id_[a-z0-9]+|.*credentials.*|.*secret.*)$/i;

/** Files in the repo matching q, with the text to insert so Claude Code resolves them from its own folder. */
export async function filesFor(q: string, cwd: string, repo?: string) {
  const dir = repo && existsSync(repo) ? repo : cwd;
  const files = (await lsFiles(dir)).filter((f) => !SECRETISH.test(f));
  const needle = q.toLowerCase();
  const score = (f: string) => {
    const l = f.toLowerCase(), b = basename(l);
    if (!needle) return 1;
    if (b.startsWith(needle)) return 4; if (b.includes(needle)) return 3; if (l.includes(needle)) return 2;
    let i = 0; for (const ch of l) if (ch === needle[i]) i++; return i === needle.length ? 1 : 0; // fuzzy
  };
  return files.map((f) => ({ f, s: score(f) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.f.length - b.f.length).slice(0, 30)
    .map(({ f }) => {
      const abs = join(dir, f);
      const rel = relative(cwd, abs);
      const path = rel.startsWith('..') ? abs : rel;
      return { path: f, insert: '@' + (/\s/.test(path) ? `"${path}"` : path) };
    });
}

