// The scratchpad: Allison's notes and prompt hopper, one pair per project (not per agent).
// Kept on the Mini at ~/.terminus/projects/<project>/{notes.md,prompts.md}, where <project> is the
// lower-cased name of the repo's main checkout, so every worktree and every agent on that repo shares
// them. Plain markdown on purpose: any Claude Code session can read and edit them (the
// `terminus-pad` script prints the paths for the folder it runs in).
//
// prompts.md: prompts separated by a line holding only "---". The comment at the top says so.

import { readFileSync, writeFileSync, mkdirSync, renameSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';

const ROOT = join(homedir(), '.terminus', 'projects');
const SEP = /^---\s*$/m;
const MAX = 512 * 1024;

export const validProject = (p: unknown): p is string => typeof p === 'string' && /^[a-z0-9][a-z0-9._-]{0,80}$/.test(p);
const dirOf = (p: string) => join(ROOT, p);
const fileOf = (p: string, f: 'notes' | 'prompts') => join(dirOf(p), `${f}.md`);
const tilde = (x: string) => x.replace(homedir(), '~');

function header(p: string) {
  return `<!-- Terminus prompt hopper for "${p}". Allison stacks prompts here and sends them to an agent's input box
     from Terminus. One prompt per entry; entries are separated by a line holding only "---".
     Agents: read or edit this only when she asks. Keep the separators. -->\n\n`;
}

function read(path: string): { text: string; v: string } {
  try { const st = statSync(path); return { text: readFileSync(path, 'utf8'), v: `${Math.round(st.mtimeMs)}-${st.size}` }; }
  catch { return { text: '', v: '0' }; }
}
function write(path: string, text: string) {
  if (Buffer.byteLength(text) > MAX) throw new Error('too long (512 KB limit)');
  mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 });
  const tmp = path + '.tmp';
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, path);
}

export interface Prompt { id: string; text: string }
function parsePrompts(text: string): Prompt[] {
  const body = text.replace(/^\s*<!--[\s\S]*?-->\s*/, '');
  const seen = new Map<string, number>();
  return body.split(SEP).map((x) => x.trim()).filter(Boolean).map((t) => {
    const h = createHash('sha1').update(t).digest('hex').slice(0, 10);
    const k = (seen.get(h) ?? 0) + 1; seen.set(h, k);
    return { id: k > 1 ? `${h}-${k}` : h, text: t };
  });
}
const joinPrompts = (p: string, list: Prompt[]) => header(p) + list.map((x) => x.text.trim()).join('\n\n---\n\n') + (list.length ? '\n' : '');

export function getPad(p: string) {
  const n = read(fileOf(p, 'notes')), q = read(fileOf(p, 'prompts'));
  return {
    project: p, notes: n.text, notesV: n.v, prompts: parsePrompts(q.text), promptsV: q.v,
    paths: { notes: tilde(fileOf(p, 'notes')), prompts: tilde(fileOf(p, 'prompts')) }, exists: existsSync(dirOf(p)),
  };
}

/** Save the notes, unless someone (an agent) changed them since `base`. */
export function saveNotes(p: string, text: string, base: string) {
  const cur = read(fileOf(p, 'notes'));
  if (base !== cur.v) return { conflict: true, ...getPad(p) };
  write(fileOf(p, 'notes'), text);
  return { ok: true, ...getPad(p) };
}

/** add / edit / delete / up / take. Works on the file as it is now, so an agent's edit isn't lost. */
export function promptOp(p: string, op: string, id?: string, text?: string, at?: number) {
  const list = parsePrompts(read(fileOf(p, 'prompts')).text);
  const i = id ? list.findIndex((x) => x.id === id) : -1;
  let taken: string | undefined;
  if (op === 'add') {
    const t = String(text ?? '').trim();
    if (!t) return { error: 'empty prompt' };
    if (SEP.test(t)) return { error: 'a prompt can\'t contain a line with only "---"' };
    if (Number.isInteger(at) && at! >= 0 && at! < list.length) list.splice(at!, 0, { id: '', text: t }); else list.push({ id: '', text: t });
  } else {
    if (i < 0) return { error: 'That prompt changed or is gone. Reloaded.', ...getPad(p) };
    if (op === 'edit') {
      const t = String(text ?? '').trim();
      if (!t) list.splice(i, 1);
      else if (SEP.test(t)) return { error: 'a prompt can\'t contain a line with only "---"' };
      else list[i] = { id: '', text: t };
    } else if (op === 'delete') list.splice(i, 1);
    else if (op === 'up') { if (i > 0) [list[i - 1], list[i]] = [list[i], list[i - 1]]; }
    else if (op === 'take') { taken = list[i].text; list.splice(i, 1); }
    else return { error: 'unknown action' };
  }
  write(fileOf(p, 'prompts'), joinPrompts(p, list));
  return { ok: true, taken, ...getPad(p) };
}
