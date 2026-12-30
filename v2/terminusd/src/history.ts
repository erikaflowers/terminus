// Past conversations, so Allison can pick one up again without Claude Code's /resume picker.
// Claude Code keeps each conversation as ~/.claude/projects/<folder>/<session id>.jsonl, the folder
// named after the working directory. Titles come from its own "ai-title" / "custom-title" records.
// Read only, cached by file size and mtime.

import { readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { redact } from './redact.ts';

const PROJECTS_DIR = join(homedir(), '.claude', 'projects');
export interface Past { id: string; cwd?: string; folder: string; title: string; first?: string; at: string; size: number; prs: string[] }
const cache = new Map<string, { k: string; p: Past }>();

function readSome(path: string, from: number, len: number): string {
  const fd = openSync(path, 'r');
  try { const b = Buffer.alloc(len); const n = readSync(fd, b, 0, len, from); return b.toString('utf8', 0, n); } finally { closeSync(fd); }
}

function describe(folder: string, file: string): Past | null {
  const path = join(PROJECTS_DIR, folder, file);
  let st; try { st = statSync(path); } catch { return null; }
  if (st.size < 200) return null;
  const k = `${st.size}:${st.mtimeMs}`;
  const hit = cache.get(path);
  if (hit && hit.k === k) return hit.p;
  // Titles and PR links can be anywhere; the head has the first prompt and the cwd. Read the head and
  // the last 2 MB (titles are rewritten as the conversation goes, so the last one is near the end).
  const head = readSome(path, 0, Math.min(st.size, 256 * 1024));
  const tail = st.size > 256 * 1024 ? readSome(path, Math.max(0, st.size - 2 * 1024 * 1024), Math.min(st.size, 2 * 1024 * 1024)) : '';
  const all = head + tail;
  const titles = [...all.matchAll(/"type":"(?:custom-title|ai-title)","(?:customTitle|aiTitle)":"((?:[^"\\]|\\.){1,200})"/g)];
  const custom = [...all.matchAll(/"type":"custom-title","customTitle":"((?:[^"\\]|\\.){1,200})"/g)];
  let first: string | undefined;
  for (const line of head.split('\n')) {
    if (!line.includes('"type":"user"')) continue;
    try {
      const d = JSON.parse(line);
      if (d.isMeta || d.isSidechain) continue;
      const c = d.message?.content;
      const t = typeof c === 'string' ? c : Array.isArray(c) ? c.find((b: any) => b?.type === 'text')?.text : '';
      if (t && !/^<(command|local-command|system-reminder|bash-|task-notification)/.test(t.trim())) { first = t.trim(); break; }
    } catch { /* partial line */ }
  }
  const cwd = head.match(/"cwd":"((?:[^"\\]|\\.)+)"/)?.[1];
  const unq = (s: string) => { try { return JSON.parse(`"${s}"`); } catch { return s; } };
  const prs = [...new Set([...all.matchAll(/"prUrl":"(https:\/\/github\.com\/[^"]+)"/g)].map((m) => m[1]))].slice(-5);
  const p: Past = {
    id: file.replace(/\.jsonl$/, ''), folder, cwd: cwd ? unq(cwd) : undefined,
    title: redact(unq((custom.at(-1) ?? titles.at(-1))?.[1] ?? '') || (first ?? '').replace(/\s+/g, ' ').slice(0, 80) || 'Untitled'),
    first: first ? redact(first.replace(/\s+/g, ' ').slice(0, 240)) : undefined,
    at: new Date(st.mtimeMs).toISOString(), size: st.size, prs,
  };
  cache.set(path, { k, p });
  return p;
}

/** Past conversations for one working directory (or every folder when cwd is empty), newest first. */
export function pastConversations(cwd: string | undefined, live: Set<string>, limit = 40): Past[] {
  let folders: string[];
  try { folders = readdirSync(PROJECTS_DIR); } catch { return []; }
  if (cwd) folders = folders.filter((f) => f === cwd.replace(/[^A-Za-z0-9]/g, '-'));
  const files: { folder: string; file: string; m: number }[] = [];
  for (const folder of folders) {
    let list: string[] = [];
    try { list = readdirSync(join(PROJECTS_DIR, folder)).filter((f) => /^[0-9a-f-]{36}\.jsonl$/.test(f)); } catch { continue; }
    for (const file of list) { try { files.push({ folder, file, m: statSync(join(PROJECTS_DIR, folder, file)).mtimeMs }); } catch {} }
  }
  files.sort((a, b) => b.m - a.m);
  const out: Past[] = [];
  for (const f of files) {
    if (live.has(f.file.slice(0, 36))) continue;
    const p = describe(f.folder, f.file);
    if (p) out.push(p);
    if (out.length >= limit) break;
  }
  return out;
}
