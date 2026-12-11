// The document pane: a file from a project, beside the chat. Markdown opens rich and can be edited
// (Allison's edits are saved straight into the repo file, with a version check so an agent's edit in
// between is never overwritten silently). Every other text file opens read-only.
//
// Safety: only inside a project folder (realpath checked), never dotfiles or dot-folders (.env, .git,
// .ssh…), node_modules, key/credential-looking names, binaries or anything over 512 KB. Text goes
// through redact() before it leaves the host; a Markdown file that redact() would change opens
// read-only, so saving can never write "[hidden]" over a real value.

import { readFileSync, writeFileSync, renameSync, statSync, realpathSync } from 'node:fs';
import { join, sep, extname } from 'node:path';
import { redact } from './redact.ts';

const MAX = 512 * 1024;
const SECRETISH = /(^|\/)(id_[a-z0-9]+|[^/]*\.(pem|key|p12|pfx|keystore|jks|der|crt|cer|kdbx)|credentials?(\.[a-z]+)?|secrets?(\.[a-z]+)?|[^/]*service[-_]?account[^/]*\.json|[^/]*\.(sqlite3?|db))$/i;
const LANG: Record<string, string> = { ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript', jsx: 'JavaScript', json: 'JSON', css: 'CSS', html: 'HTML', py: 'Python', sh: 'Shell', zsh: 'Shell', swift: 'Swift', rs: 'Rust', go: 'Go', sql: 'SQL', yml: 'YAML', yaml: 'YAML', toml: 'TOML', txt: 'Text', svg: 'SVG' };

const ver = (full: string) => { const s = statSync(full); return `${Math.round(s.mtimeMs)}-${s.size}`; };

function resolve(dir: string, rel: string): { full: string } | { error: string } {
  const parts = rel.split('/');
  if (!rel || parts.some((p) => !p || p === '..' || p.startsWith('.') || p === 'node_modules')) return { error: 'not available' };
  if (SECRETISH.test(rel)) return { error: 'That file looks like it holds keys or data, so Terminus won\'t open it.' };
  try {
    const root = realpathSync(dir);
    const full = realpathSync(join(root, rel));
    if (!full.startsWith(root + sep)) return { error: 'not available' };
    return { full };
  } catch { return { error: 'not found' }; }
}

export function readFile(dir: string, rel: string, since?: string) {
  const r = resolve(dir, rel);
  if ('error' in r) return r;
  let st; try { st = statSync(r.full); } catch { return { error: 'not found' }; }
  if (!st.isFile()) return { error: 'not a file' };
  if (st.size > MAX) return { error: 'too big to show (512 KB limit)' };
  const v = ver(r.full);
  if (since && since === v) return { path: rel, v, same: true };
  const buf = readFileSync(r.full);
  if (buf.subarray(0, 8000).includes(0)) return { error: 'binary file' };
  const raw = buf.toString('utf8');
  const text = redact(raw);
  const md = /\.(md|markdown)$/i.test(rel);
  return {
    path: rel, v, text, size: st.size, kind: md ? 'md' : 'code',
    lang: md ? 'Markdown' : LANG[extname(rel).slice(1).toLowerCase()] ?? 'Text',
    editable: md && text === raw,
    why: md && text !== raw ? 'Read-only: it contains something that looks like a key, which is hidden here.' : md ? undefined : 'Read-only: only Markdown is edited here.',
  };
}

/** Save Allison's edit to a Markdown file, unless it changed since `base`. */
export function saveFile(dir: string, rel: string, text: string, base: string) {
  if (!/\.(md|markdown)$/i.test(rel)) return { error: 'only Markdown files are edited here' };
  if (Buffer.byteLength(text) > MAX) return { error: 'too long (512 KB limit)' };
  const r = resolve(dir, rel);
  if ('error' in r) return r;
  const cur = readFile(dir, rel);
  if ('error' in cur) return cur;
  if (!cur.editable) return { error: cur.why ?? 'read-only' };
  if (cur.v !== base) return { conflict: true, ...cur };
  const tmp = r.full + '.terminus-tmp';
  writeFileSync(tmp, text);
  renameSync(tmp, r.full);
  return { ok: true, ...readFile(dir, rel) };
}
