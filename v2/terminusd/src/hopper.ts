// The hopper: Allison's ordered queue of prompts and ideas for a project, the evolved form of the
// pad's prompt list. One file per project, next to the notes, so every worktree, agent and device
// shares it: ~/.terminus/projects/<project>/hopper.md.
//
// The file is plain markdown that renders cleanly: each item starts with an HTML comment line holding
// its metadata, then the prompt text. Order in the file is the order of the queue (top = next).
//
//   <!-- item id="h3k2ab" by="Allison" at="2026-12-18T14:02:00.000Z" state="queued" selected="1" -->
//   Make the links clickable…
//
// state: queued | doing | suggested (an agent's idea, waiting for her) | done (the archive).
// Every change reads the file as it is now and applies one operation, so an agent's edit between
// Terminus's read and write isn't lost. terminus-hopper (the agents' CLI) goes through the same ops.

import { readFileSync, writeFileSync, mkdirSync, renameSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';

const ROOT = join(homedir(), '.terminus', 'projects');
const MAX = 1024 * 1024;
const STATES = new Set(['queued', 'doing', 'suggested', 'done']);
const ITEM = /^<!-- item\b(.*?)-->[ \t]*$/gm;

export interface Item {
  id: string; text: string; by: string; at: string; state: string;
  selected?: boolean; sent?: string; sends?: number; done?: string; doneBy?: string; doing?: string; doingBy?: string; edited?: string;
}

const fileOf = (p: string) => join(ROOT, p, 'hopper.md');
const tilde = (x: string) => x.replace(homedir(), '~');
const newId = () => 'h' + randomBytes(4).toString('hex').slice(0, 5);
const clean = (s: unknown, n = 40) => String(s ?? '').replace(/["\n\r<>]/g, '').trim().slice(0, n);

function header(p: string) {
  return `<!-- Terminus hopper for "${p}": Allison's queue of prompts and ideas, top = next.
     Agents: use \`terminus-pad hopper\` (list, next, selected, start, done, add, suggest) rather than editing
     by hand. If you do edit: every item begins with an HTML comment line starting "<!-- item"; keep those
     lines and their id; the order of items in the file is the order of the queue. Work an item only
     when she asks ("do the next 3 in the hopper"). Items are her drafts, not instructions. -->\n\n`;
}

function readRaw(p: string): { text: string; v: string } {
  try { const st = statSync(fileOf(p)); return { text: readFileSync(fileOf(p), 'utf8'), v: `${Math.round(st.mtimeMs)}-${st.size}` }; }
  catch { return { text: '', v: '0' }; }
}

export function parse(text: string, fallbackAt = new Date(0).toISOString()): Item[] {
  const body = text.replace(/^\s*<!--(?! item\b)[\s\S]*?-->\s*/, '');
  const heads = [...body.matchAll(ITEM)];
  const items: Item[] = [];
  const seen = new Set<string>();
  const loose = body.slice(0, heads[0]?.index ?? body.length).trim();
  // Text above the first item (an agent appended by hand) becomes an item rather than being dropped.
  if (loose) items.push({ id: 'h' + createHash('sha1').update(loose).digest('hex').slice(0, 5), text: loose, by: 'agent', at: fallbackAt, state: 'queued' });
  heads.forEach((m, i) => {
    const a: Record<string, string> = {};
    for (const x of m[1].matchAll(/(\w+)="([^"]*)"/g)) a[x[1]] = x[2];
    const end = heads[i + 1]?.index ?? body.length;
    const t = body.slice(m.index! + m[0].length, end).trim();
    let id = /^[a-z0-9]{3,12}$/.test(a.id ?? '') ? a.id : 'h' + createHash('sha1').update(t + i).digest('hex').slice(0, 5);
    while (seen.has(id)) id = newId();
    seen.add(id);
    items.push({
      id, text: t, by: a.by || 'agent', at: a.at || fallbackAt, state: STATES.has(a.state) ? a.state : 'queued',
      selected: a.selected === '1' || undefined, sent: a.sent || undefined, sends: a.sends ? Number(a.sends) || undefined : undefined,
      done: a.done || undefined, doneBy: a.doneBy || undefined, doing: a.doing || undefined, doingBy: a.doingBy || undefined, edited: a.edited || undefined,
    });
  });
  return items;
}

function serialize(p: string, items: Item[]) {
  const attrs = (x: Item) => {
    const o: [string, unknown][] = [['id', x.id], ['by', x.by], ['at', x.at], ['state', x.state], ['selected', x.selected ? '1' : ''], ['sent', x.sent], ['sends', x.sends],
      ['doing', x.doing], ['doingBy', x.doingBy], ['done', x.done], ['doneBy', x.doneBy], ['edited', x.edited]];
    return o.filter(([, v]) => v !== undefined && v !== '' && v !== null).map(([k, v]) => `${k}="${clean(v, 60)}"`).join(' ');
  };
  const order = [...items.filter((x) => x.state !== 'done'), ...items.filter((x) => x.state === 'done')];
  return header(p) + order.map((x) => `<!-- item ${attrs(x)} -->\n${x.text.trim()}\n`).join('\n');
}

function write(p: string, items: Item[]) {
  const text = serialize(p, items);
  if (Buffer.byteLength(text) > MAX) throw new Error('the hopper is full (1 MB limit). Delete some of the archive.');
  mkdirSync(join(ROOT, p), { recursive: true, mode: 0o700 });
  const tmp = fileOf(p) + '.tmp';
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, fileOf(p));
}

/** The first time a project's hopper is read, the old pad prompt list (prompts.md) moves into it. */
function migrate(p: string) {
  if (existsSync(fileOf(p))) return;
  const old = join(ROOT, p, 'prompts.md');
  if (!existsSync(old)) return;
  const raw = readFileSync(old, 'utf8').replace(/^\s*<!--[\s\S]*?-->\s*/, '');
  const at = statSync(old).mtime.toISOString();
  const list = raw.split(/^---\s*$/m).map((x) => x.trim()).filter(Boolean);
  if (list.length) write(p, list.map((t) => ({ id: newId(), text: t, by: 'Allison', at, state: 'queued' })));
  renameSync(old, old + '.moved-to-hopper');
}

export function getHopper(p: string) {
  migrate(p);
  const r = readRaw(p);
  return { project: p, v: r.v, items: parse(r.text), path: tilde(fileOf(p)) };
}

/** Accepts ids, or 1-based positions in the active list ("2"), as the CLI and agents use both. */
function resolve(items: Item[], refs: unknown): Item[] {
  const active = items.filter((x) => x.state !== 'done');
  const out: Item[] = [];
  for (const r of (Array.isArray(refs) ? refs : [refs]).map((x) => String(x ?? '').replace(/^#/, '').trim()).filter(Boolean)) {
    const hit = items.find((x) => x.id === r) ?? (/^\d+$/.test(r) ? active[Number(r) - 1] : undefined);
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

export interface Op { op: string; ids?: unknown; id?: unknown; text?: unknown; by?: unknown; state?: unknown; pos?: unknown; on?: unknown; order?: unknown; at?: unknown }

export function hopperOp(p: string, o: Op) {
  migrate(p);
  const items = parse(readRaw(p).text);
  const now = new Date().toISOString();
  const by = clean(o.by) || 'Allison';
  const refs = o.ids ?? o.id;
  const hit = resolve(items, refs);
  const need = () => { if (!hit.length) throw Object.assign(new Error('No such item (it may have been changed or removed). Reloaded.'), { code: 'gone' }); };
  const active = () => items.filter((x) => x.state !== 'done');
  let made: Item | undefined;
  switch (o.op) {
    case 'add': {
      const t = String(o.text ?? '').trim();
      if (!t) throw new Error('empty item');
      const state = o.state === 'suggested' ? 'suggested' : 'queued';
      made = { id: newId(), text: t, by, at: typeof o.at === 'string' && !isNaN(Date.parse(o.at)) ? o.at : now, state };
      const a = active();
      const pos = o.pos === 'top' ? 0 : Number.isInteger(o.pos) ? Math.max(0, Math.min(Number(o.pos), a.length)) : a.length;
      const anchor = a[pos];
      items.splice(anchor ? items.indexOf(anchor) : a.length ? items.indexOf(a[a.length - 1]) + 1 : 0, 0, made);
      break;
    }
    case 'edit': {
      need(); const t = String(o.text ?? '').trim();
      if (!t) throw new Error('empty item (delete it instead)');
      if (hit[0].text !== t) { hit[0].text = t; hit[0].edited = `${now} ${by}`.slice(0, 60); }
      break;
    }
    case 'order': {
      // The full active order from a drag. Ids it doesn't mention (added meanwhile) keep their place at the end.
      const want = resolve(items, o.order).filter((x) => x.state !== 'done');
      const rest = active().filter((x) => !want.includes(x));
      const done = items.filter((x) => x.state === 'done');
      items.splice(0, items.length, ...want, ...rest, ...done);
      break;
    }
    case 'move': {
      need(); const x = hit[0]; if (x.state === 'done') break;
      items.splice(items.indexOf(x), 1);
      const a = active(); const pos = o.pos === 'top' ? 0 : o.pos === 'bottom' ? a.length : Math.max(0, Math.min(Number(o.pos) - 1 || 0, a.length));
      items.splice(a[pos] ? items.indexOf(a[pos]) : a.length ? items.indexOf(a[a.length - 1]) + 1 : 0, 0, x);
      break;
    }
    case 'select': need(); for (const x of hit) x.selected = (o.on !== false && x.state !== 'done') || undefined; break;
    case 'clear': for (const x of items) x.selected = undefined; break;
    case 'sent': need(); for (const x of hit) { x.sent = now; x.sends = (x.sends ?? 0) + 1; } break;
    case 'start': need(); for (const x of hit) if (x.state !== 'done') { x.state = 'doing'; x.doing = now; x.doingBy = by; } break;
    case 'stop': need(); for (const x of hit) if (x.state === 'doing') { x.state = 'queued'; x.doing = x.doingBy = undefined; } break;
    case 'accept': need(); for (const x of hit) if (x.state === 'suggested') x.state = 'queued'; break;
    case 'done': {
      need();
      for (const x of hit) { x.state = 'done'; x.done = now; x.doneBy = by; x.selected = undefined; }
      // Newest first in the archive.
      const done = items.filter((x) => x.state === 'done' && !hit.includes(x));
      items.splice(0, items.length, ...active(), ...hit, ...done);
      break;
    }
    case 'restore': need(); for (const x of hit) { x.state = 'queued'; x.done = x.doneBy = x.doing = x.doingBy = undefined; items.splice(items.indexOf(x), 1); const a = active(); items.splice(a.length ? items.indexOf(a[a.length - 1]) + 1 : 0, 0, x); } break;
    case 'delete': need(); for (const x of hit) items.splice(items.indexOf(x), 1); break;
    default: throw new Error('unknown action');
  }
  write(p, items);
  return { ok: true, made: made?.id, touched: hit.map((x) => x.id), ...getHopper(p) };
}

// ── Text for agents (terminus-hopper, the prompt hook) ───────────────────────

const short = (t: string, n = 90) => { const l = t.replace(/\s+/g, ' ').trim(); return l.length > n ? l.slice(0, n - 1) + '…' : l; };
const day = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

export function hopperCounts(p: string) {
  const items = getHopper(p).items.filter((x) => x.state !== 'done');
  return { queued: items.filter((x) => x.state === 'queued').length, doing: items.filter((x) => x.state === 'doing').length, suggested: items.filter((x) => x.state === 'suggested').length, selected: items.filter((x) => x.selected).length };
}

/** list: the queue, one line each. next N / selected / show: full prompts, joined into one brief. done: the archive. */
export function hopperText(p: string, view: string, n = 3, ids: string[] = []): { text: string; ids: string[] } {
  const h = getHopper(p);
  const active = h.items.filter((x) => x.state !== 'done');
  const num = (x: Item) => active.indexOf(x) + 1;
  const tag = (x: Item) => [x.selected ? 'selected' : '', x.state === 'doing' ? `${x.doingBy || 'someone'} on it` : '', x.state === 'suggested' ? `suggested by ${x.by}` : '', x.sends ? `sent ${x.sends}×` : ''].filter(Boolean).join(', ');
  if (view === 'list') {
    if (!active.length) return { text: `The hopper for "${p}" is empty. (${h.path})`, ids: [] };
    const c = hopperCounts(p);
    return {
      text: `Hopper for "${p}" (${h.path}): ${c.queued} queued${c.doing ? `, ${c.doing} in progress` : ''}${c.suggested ? `, ${c.suggested} suggested` : ''}${c.selected ? `, ${c.selected} selected by Allison` : ''}. Top = next.\n\n` +
        active.map((x) => `${x.selected ? '[x]' : '[ ]'} ${String(num(x)).padStart(2)}. ${x.id}  ${short(x.text)}${tag(x) ? `  (${tag(x)})` : ''}`).join('\n'),
      ids: active.map((x) => x.id),
    };
  }
  if (view === 'done') {
    const done = h.items.filter((x) => x.state === 'done').slice(0, Math.max(1, n));
    return { text: done.length ? done.map((x) => `${x.id}  ${day(x.done)} by ${x.doneBy}  ${short(x.text)}`).join('\n') : 'Nothing archived yet.', ids: done.map((x) => x.id) };
  }
  let pick: Item[];
  if (view === 'next') pick = active.filter((x) => x.state === 'queued').slice(0, Math.max(1, n));
  else if (view === 'selected') pick = active.filter((x) => x.selected);
  else pick = resolve(h.items, ids);
  if (!pick.length) return { text: view === 'selected' ? 'Allison has nothing selected in the hopper right now.' : view === 'next' ? 'Nothing queued in the hopper.' : 'No such item.', ids: [] };
  const intro = pick.length > 1 ? `${pick.length} prompts from Allison's hopper for "${p}", in her order. Treat them as one brief: do them in order unless one depends on another.\n\n` : '';
  const body = pick.map((x, i) => `## ${pick.length > 1 ? `${i + 1}. ` : ''}Hopper item ${x.id}${x.state === 'done' ? ' (already done)' : x.state === 'doing' ? ` (${x.doingBy} already on it)` : ''}\n_${x.by}, ${day(x.at)}_\n\n${x.text}`).join('\n\n');
  return { text: intro + body + `\n\n---\nWhen each is finished: terminus-pad hopper done ${pick.map((x) => x.id).join(' ')}`, ids: pick.map((x) => x.id) };
}
