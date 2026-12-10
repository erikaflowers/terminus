// Project-first view: every folder in the projects dir, with git status, and a read-only file
// browser. File NAMES are listed; only Markdown can be opened (repo.ts readDoc). Nothing is written.

import { execFile } from 'node:child_process';
import { readdirSync, statSync, existsSync, lstatSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { PROJECTS, detectServices } from './repo.ts';

const run = (dir: string, args: string[]): Promise<string> => new Promise((res) =>
  execFile('git', ['-C', dir, ...args], { timeout: 6000, maxBuffer: 4 << 20 }, (err, out) => res(err ? '' : String(out).trim())));

export interface ProjectRow {
  name: string; dir: string; git: boolean; worktree: boolean; worktreeOf?: string;
  branch?: string; changed: number; ahead?: number; behind?: number;
  lastCommit?: { when: string; subject: string }; mtime: number;
  services: { id: string; name: string }[];
}

let cache: { at: number; rows: ProjectRow[] } | null = null;
let building: Promise<ProjectRow[]> | null = null;

async function row(name: string): Promise<ProjectRow> {
  const dir = join(PROJECTS, name);
  const gitPath = join(dir, '.git');
  const git = existsSync(gitPath);
  let mtime = 0; try { mtime = statSync(dir).mtimeMs; } catch { /* gone */ }
  const r: ProjectRow = { name, dir, git, worktree: false, changed: 0, mtime, services: [] };
  if (!git) return r;
  r.worktree = lstatSync(gitPath).isFile();
  const [branch, status, ab, last, common, remote] = await Promise.all([
    run(dir, ['branch', '--show-current']),
    run(dir, ['status', '--porcelain']),
    run(dir, ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']),
    run(dir, ['log', '-1', '--format=%cI%x1f%s']),
    r.worktree ? run(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']) : Promise.resolve(''),
    run(dir, ['remote', 'get-url', 'origin']),
  ]);
  r.branch = branch || '(detached)';
  r.changed = status ? status.split('\n').length : 0;
  const [behind, ahead] = ab.split(/\s+/).map(Number);
  if (!Number.isNaN(ahead)) { r.ahead = ahead; r.behind = behind; }
  if (last) { const [when, subject] = last.split('\x1f'); r.lastCommit = { when, subject }; }
  if (common.endsWith('/.git')) r.worktreeOf = common.slice(0, -5).split('/').pop();
  const slug = remote.match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/)?.[1];
  r.services = detectServices(dir, slug).map((s) => ({ id: s.id, name: s.name }));
  return r;
}

export async function listProjects(force = false): Promise<ProjectRow[]> {
  if (!force && cache && Date.now() - cache.at < 45000) return cache.rows;
  if (building) return building;
  building = (async () => {
    const names = readdirSync(PROJECTS, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
    const rows: ProjectRow[] = [];
    for (let i = 0; i < names.length; i += 8) rows.push(...(await Promise.all(names.slice(i, i + 8).map(row))));
    cache = { at: Date.now(), rows };
    return rows;
  })();
  try { return await building; } finally { building = null; }
}

export interface Entry { name: string; dir: boolean; size?: number; mtime?: number; status?: string; md?: boolean }

/** One folder level inside a project, with git status letters. Names only. */
export async function browse(projectDir: string, sub: string): Promise<{ path: string; entries: Entry[] } | null> {
  if (sub.split('/').some((p) => p === '..')) return null;
  const root = realpathSync(projectDir);
  let full: string;
  try { full = realpathSync(join(root, sub)); } catch { return null; }
  if (full !== root && !full.startsWith(root + sep)) return null;
  let ents: any[];
  try { ents = readdirSync(full, { withFileTypes: true }); } catch { return null; }
  const st = existsSync(join(root, '.git')) ? await run(root, ['status', '--porcelain', '--ignored=no', '-uall', '--', sub || '.']) : '';
  const byPath = new Map<string, string>();
  for (const l of st.split('\n')) if (l) byPath.set(l.slice(3).replace(/^"|"$/g, ''), l.slice(0, 2).trim() || '?');
  const prefix = sub ? sub.replace(/\/$/, '') + '/' : '';
  const entries: Entry[] = ents.filter((e) => e.name !== '.git' && e.name !== '.DS_Store').map((e) => {
    const rel = prefix + e.name;
    const isDir = e.isDirectory();
    let status: string | undefined = byPath.get(rel);
    if (!status && isDir) for (const [p, s] of byPath) if (p.startsWith(rel + '/')) { status = '•'; break; }
    let size: number | undefined, mtime: number | undefined;
    try { const s = statSync(join(full, e.name)); size = isDir ? undefined : s.size; mtime = s.mtimeMs; } catch { /* broken link */ }
    return { name: e.name, dir: isDir, size, mtime, status, md: !isDir && e.name.endsWith('.md') && !e.name.startsWith('.') };
  }).sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  return { path: sub, entries };
}
