// The Terminal pane: plain shells on this host, beside the chat. Each one is an ordinary tmux session
// named sh-<project>, so it outlives page reloads, terminusd restarts and dropped connections, and
// `attach sh-…` opens the same shell from any terminal.
//
// Out: each viewer gets its own tmux control client (`tmux -C attach`, over pipes, so no pty library).
// Its %output lines are decoded and streamed over Server-Sent Events as base64. The stream opens with a
// replay of the screen and scrollback, asked for through that same client: tmux answers in order with the
// live output, so nothing is lost or doubled between the two.
// In: keys go through a tmux buffer (load-buffer from stdin, then paste-buffer -d), not `send-keys`,
// because tmux keeps the text of the last 1000 commands in its message log (`tmux show-messages`).
//
// She types passwords and reads login codes here, so nothing on this path is logged, stored or
// redacted. Every route touches sh-* sessions only.

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { TMUX } from './scan.ts';
import { PROJECTS, projectDirOf } from './repo.ts';

const NAME = /^sh-[a-z0-9][a-z0-9-]{0,47}$/;
export const isShell = (session: unknown): session is string => typeof session === 'string' && NAME.test(session);

const HISTORY = 1000;       // scrollback lines replayed when a viewer attaches
const BEHIND = 1 << 20;     // a viewer this many bytes behind stops getting output, then gets a fresh replay
const MAX_VIEWERS = 32;
const MAX_INPUT = 48 * 1024;

const ENV = { ...process.env };
delete ENV.TMUX; delete ENV.TMUX_PANE; // when terminusd itself runs in tmux, attaching would be refused as nesting

const fail = (msg: string, code: string, extra = {}) => Object.assign(new Error(msg), { code, ...extra });
function tmux(args: string[]): string {
  const r = spawnSync(TMUX, args, { encoding: 'utf8', timeout: 5000, env: ENV });
  if (r.status !== 0) throw new Error((r.stderr || `tmux ${args[0]} failed`).trim());
  return r.stdout;
}
const has = (name: string) => spawnSync(TMUX, ['has-session', '-t', `=${name}`], { env: ENV }).status === 0;
const tidy = (p: string) => p.replace(homedir(), '~');

// ── List, open, end ───────────────────────────────────────────────────────────
export interface Shell { name: string; dir: string; path: string; command: string; createdAt: number }
export function listShells(): Shell[] {
  const sep = '<|>';
  const fmt = ['#{session_name}', '#{session_path}', '#{pane_current_path}', '#{pane_current_command}', '#{session_created}'].join(sep);
  let out = '';
  try { out = tmux(['-u', 'list-sessions', '-F', fmt]); } catch { return []; } // no tmux server yet
  return out.split('\n').map((l) => l.split(sep)).filter((f) => f.length === 5 && isShell(f[0]))
    .map(([name, dir, path, command, at]) => ({ name, dir, path: tidy(path), command, createdAt: Number(at) * 1000 }))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** The project's shell: the one already open, or a new one (always new with fresh). No project: the projects folder. */
function open(dirIn: unknown, fresh: boolean): { name: string; created: boolean } {
  const dir = (typeof dirIn === 'string' && dirIn ? projectDirOf(dirIn) : null) ?? PROJECTS;
  if (!existsSync(dir)) throw fail('That folder is gone.', 'gone');
  const mine = listShells().find((s) => s.dir === dir);
  if (mine && !fresh) return { name: mine.name, created: false };
  const slug = dir === PROJECTS ? 'mini' : dir.split('/').pop()!.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'project';
  // Another project can own the plain name ("terminus" #2 is also what "terminus-2" would be called).
  let name = `sh-${slug}`;
  for (let i = 2; has(name); i++) name = `sh-${slug}-${i}`;
  tmux(['new-session', '-d', '-s', name, '-c', dir]);
  // If the shell exits, its viewers must leave with it, never move on to another session.
  tmux(['set-option', '-t', `=${name}:`, 'detach-on-destroy', 'on']);
  return { name, created: true };
}

const SHELLS = /^-?(zsh|bash|sh|fish|login)$/;
const QUIET = /(^|\/)(-?zsh|gitstatusd[^/]*)$/; // prompt helpers, not her work
/** What's running in a shell besides the shell itself: the foreground program, and background jobs. */
function running(name: string): string[] {
  const panes = tmux(['list-panes', '-s', '-t', `=${name}`, '-F', '#{pane_pid} #{pane_current_command}']).trim().split('\n').map((l) => l.match(/^(\d+) (.*)$/)).filter((m) => !!m);
  const ps = spawnSync('/bin/ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8', timeout: 4000 }).stdout ?? '';
  const procs = ps.split('\n').map((l) => l.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/)).filter((m) => !!m);
  const out = new Set<string>();
  for (const [, pid, cmd] of panes) {
    if (!SHELLS.test(cmd)) out.add(cmd);
    for (const p of procs) if (p[2] === pid && !QUIET.test(p[3].trim())) out.add(p[3].trim().split('/').pop()!);
  }
  return [...out];
}

function end(name: unknown, force: boolean) {
  if (!isShell(name)) throw new Error('bad shell name');
  if (!has(name)) return { ended: name }; // already gone
  const busy = running(name);
  if (busy.length && !force) throw fail(`${busy.join(', ')} is still running in it.`, 'busy', { running: busy });
  tmux(['kill-session', '-t', `=${name}`]);
  return { ended: name };
}

// ── Viewers ───────────────────────────────────────────────────────────────────
interface Viewer {
  id: string; who: string; name: string; res: ServerResponse; child: ChildProcessWithoutNullStreams;
  cols: number; rows: number; pane: string; win: string; layout: string;
  live: boolean;                       // false: output is dropped until the next replay
  draining: boolean; over: boolean;
  nonce: string; got: Buffer[][] | null; // the replay being collected
  again: ReturnType<typeof setTimeout> | null;
  seq: number; typing: Promise<void>;
  filter: Filter;
}
const viewers = new Map<string, Viewer>();
const driver = new Map<string, Viewer>(); // whose window size a shell has: the last viewer to open it or type in it

const dim = (v: unknown, lo: number, hi: number, d: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n > 0 ? Math.max(lo, Math.min(hi, n)) : d; };
const cmd = (v: Viewer, line: string) => { if (!v.over && v.child.stdin.writable) v.child.stdin.write(line + '\n'); };
const emit = (v: Viewer, event: string, data: string) => { if (!v.over) v.res.write(`event: ${event}\ndata: ${data}\n\n`); };

/** Give this viewer the window size. tmux would otherwise keep the size of whichever client attached last. */
function drive(v: Viewer) {
  driver.set(v.name, v);
  for (const o of viewers.values()) if (o !== v && o.name === v.name) cmd(o, 'refresh-client -f ignore-size');
  cmd(v, `refresh-client -f '!ignore-size' ; refresh-client -C ${v.cols}x${v.rows}`);
}

const FLAGS = ['bracket_paste_flag', 'keypad_cursor_flag', 'keypad_flag', 'insert_flag', 'origin_flag', 'wrap_flag', 'cursor_flag',
  'mouse_standard_flag', 'mouse_button_flag', 'mouse_all_flag', 'mouse_utf8_flag', 'mouse_sgr_flag', 'cursor_shape', 'cursor_blinking', 'scroll_region_upper', 'scroll_region_lower'];
const INFO = ['pane_id', 'window_id', 'window_layout', 'pane_width', 'pane_height', 'cursor_x', 'cursor_y', 'history_size', 'alternate_on', 'alternate_saved_x', 'alternate_saved_y', ...FLAGS];

/** Ask for the whole picture, as one command line so tmux answers it in one go, between two bits of output. */
function askReplay(v: Viewer) {
  if (v.again) { clearTimeout(v.again); v.again = null; }
  v.nonce = randomBytes(8).toString('hex');
  const t = `-t '=${v.name}:'`;
  cmd(v, [
    `display-message -p ${t} 'R${v.nonce}|${INFO.map((k) => `#{${k}}`).join('|')}'`,
    `capture-pane -p -e -J -S -${HISTORY} -E -1 ${t}`, // scrollback
    `capture-pane -p -e -J -q -a ${t}`,                // the screen under vim, less …
    `capture-pane -p -e -J -S 0 ${t}`,                 // the screen, wrapped lines joined
    `capture-pane -p -e -N -S 0 ${t}`,                 // the screen, row by row
    `capture-pane -p -P -C ${t}`,                      // an escape sequence still arriving
    `display-message -p 'E${v.nonce}'`,
  ].join(' ; '));
}
const replaySoon = (v: Viewer) => { v.again ??= setTimeout(() => { v.again = null; askReplay(v); }, 30); };

const CRLF = Buffer.from('\r\n');
const joinRows = (rows: Buffer[]) => Buffer.concat(rows.flatMap((r, i) => (i ? [CRLF, r] : [r])));
// Cleared cells come back as spaces; without a background colour they'd only end up in what she copies.
const trim = (row: Buffer) => { const s = row.toString('latin1'); return Buffer.from(s.includes('\x1b[') ? s.replace(/(\x1b\[(?:0|49)?m) +$/, '$1') : s.replace(/ +$/, ''), 'latin1'); };
const plain = (row: Buffer) => row.toString('latin1').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;:?]*[A-Za-z]|\x1b[()][A-Z0-9]|[\x0e\x0f]/g, '');
/** The visible screen, row for row as tmux has it. A row tmux wrapped is left unbroken, so a long command or
 *  link still copies and clicks as one, but only when it's full and plain ASCII: with wide characters the
 *  two terminals can wrap at different places, which would shift everything below. */
function screen(rows: Buffer[], joined: Buffer[], cols: number): Buffer {
  const out: Buffer[] = [];
  let j = 0, left = plain(joined[0] ?? Buffer.alloc(0));
  rows.forEach((row, i) => {
    const p = plain(row), full = p.length === cols && /^[\x20-\x7e]*$/.test(p);
    const wraps = left.length > p.length && left.startsWith(p) && left.slice(p.length).trim() !== '';
    out.push(wraps && full ? row : trim(row));
    if (wraps) left = left.slice(p.length); else left = plain(joined[++j] ?? Buffer.alloc(0));
    if (i < rows.length - 1 && !(wraps && full)) out.push(CRLF);
  });
  return Buffer.concat(out);
}
function sendReplay(v: Viewer, blocks: Buffer[][]) {
  const f = Object.fromEntries(blocks[0][0].toString('utf8').split('|').slice(1).map((x, i) => [INFO[i], x])) as Record<string, string>;
  const [, hist, saved, joined, rows, pending] = blocks;
  const n = (k: string) => Number(f[k]) || 0, on = (k: string) => f[k] === '1';
  const cols = n('pane_width'), height = n('pane_height');
  const out: (Buffer | string)[] = ['\x1bc\x1b)0']; // reset; tmux writes line drawing with the G1 set
  const at = (x: number, y: number) => {
    // A full row leaves the cursor past the last column, waiting to wrap. Only printing the row does that.
    if (x >= cols && rows[y]) out.push(`\x1b[${y + 1};1H`, rows[y], '\x1b[m'); else out.push(`\x1b[${y + 1};${x + 1}H`);
  };
  if (n('history_size')) out.push(joinRows(hist.map(trim)), '\x1b[m\r\n');
  if (on('alternate_on')) {
    out.push(joinRows(saved), '\x1b[m', `\x1b[${n('alternate_saved_y') + 1};${n('alternate_saved_x') + 1}H`, '\x1b[?1049h\x1b[H', joinRows(rows), '\x1b[m');
  } else out.push(screen(rows, joined, cols), '\x1b[m');
  out.push('\x1b)B');
  const top = n('scroll_region_upper'), bottom = n('scroll_region_lower');
  if (top > 0 || (bottom && bottom < height - 1)) out.push(`\x1b[${top + 1};${bottom + 1}r`);
  if (on('origin_flag')) out.push('\x1b[?6h', `\x1b[${n('cursor_y') - top + 1};${n('cursor_x') + 1}H`); else at(n('cursor_x'), n('cursor_y'));
  for (const [k, seq] of [['bracket_paste_flag', '?2004h'], ['keypad_cursor_flag', '?1h'], ['insert_flag', '4h'], ['mouse_standard_flag', '?1000h'], ['mouse_button_flag', '?1002h'],
    ['mouse_all_flag', '?1003h'], ['mouse_utf8_flag', '?1005h'], ['mouse_sgr_flag', '?1006h']]) if (on(k)) out.push('\x1b[' + seq);
  if (on('keypad_flag')) out.push('\x1b=');
  if (f.wrap_flag === '0') out.push('\x1b[?7l');
  if (f.cursor_flag === '0') out.push('\x1b[?25l');
  const shape = { block: 2, underline: 4, bar: 6 }[f.cursor_shape];
  if (shape) out.push(`\x1b[${on('cursor_blinking') ? shape - 1 : shape} q`);
  v.filter = new Filter();
  if (pending.length) out.push(v.filter.push(unescape(joinRows(pending), 0)));
  v.pane = f.pane_id; v.win = f.window_id; v.layout = f.window_layout;
  v.live = true;
  emit(v, 'replay', JSON.stringify({ cols, rows: height, mine: driver.get(v.name) === v, d: Buffer.concat(out.map((x) => (typeof x === 'string' ? Buffer.from(x) : x))).toString('base64') }));
}

/** tmux writes control characters and backslash as \ooo; every other byte, UTF-8 included, is as it was. */
function unescape(b: Buffer, from: number): Buffer {
  const out = Buffer.allocUnsafe(b.length - from);
  let n = 0;
  for (let i = from; i < b.length; i++) {
    if (b[i] === 0x5c && i + 3 < b.length) { out[n++] = ((b[i + 1] - 48) << 6) | ((b[i + 2] - 48) << 3) | (b[i + 3] - 48); i += 3; }
    else out[n++] = b[i];
  }
  return out.subarray(0, n);
}

/** Drops tmux/screen window titles (ESC k title ESC \). The browser's terminal would print them as text. */
class Filter {
  private st = 0; private len = 0; // 0 text, 1 after ESC, 2 in a title, 3 in a title after ESC
  push(b: Buffer): Buffer {
    if (this.st === 0 && !b.includes(0x1b)) return b;
    const out = Buffer.allocUnsafe(b.length + 1);
    let n = 0;
    for (const c of b) {
      if (this.st === 0) { if (c === 0x1b) this.st = 1; else out[n++] = c; }
      else if (this.st === 1) {
        if (c === 0x6b) { this.st = 2; this.len = 0; }
        else { out[n++] = 0x1b; if (c !== 0x1b) { out[n++] = c; this.st = 0; } }
      } else if (this.st === 3) this.st = c === 0x5c ? 0 : 2;
      else if (c === 0x1b) this.st = 3;
      else if (c === 0x18 || c === 0x1a || ++this.len > 1000) this.st = 0;
    }
    return out.subarray(0, n);
  }
}

function attach(v: Viewer) {
  let carry: Buffer[] = [], block: { tail: string; ours: boolean; lines: Buffer[] } | null = null, batch: Buffer[] = [];
  const flush = () => {
    if (!batch.length) return;
    const b = v.filter.push(batch.length === 1 ? batch[0] : Buffer.concat(batch));
    batch = [];
    if (b.length) emit(v, 'o', b.toString('base64'));
    // Too far behind (a slow link, a sleeping laptop): stop sending rather than pile it up in memory, and
    // never hold the program back. When the viewer has caught up it gets the screen as it is then.
    if (v.res.writableLength > BEHIND) {
      v.live = false;
      if (!v.draining) { v.draining = true; v.res.once('drain', () => { v.draining = false; askReplay(v); }); }
    }
  };
  const blockDone = (ok: boolean, lines: Buffer[]) => {
    const first = lines[0]?.toString('latin1') ?? '';
    if (first.startsWith(`R${v.nonce}|`)) { v.got = [lines]; return; }
    if (!v.got) return;
    if (!ok) { v.got = null; replaySoon(v); return; } // the pane went away between two captures
    if (first !== `E${v.nonce}`) { v.got.push(lines); return; }
    const got = v.got; v.got = null;
    if (got.length === 6 && !v.draining) { flush(); sendReplay(v, got); }
  };
  const line = (l: Buffer) => {
    if (block) {
      if (l[0] === 0x25 && (l.length === block.tail.length + 5 || l.length === block.tail.length + 7)) {
        const s = l.toString('latin1');
        if (s === `%end ${block.tail}` || s === `%error ${block.tail}`) { const b = block; block = null; if (b.ours) blockDone(s[2] === 'n', b.lines); return; }
      }
      block.lines.push(l);
      return;
    }
    if (l[0] !== 0x25) return;
    const sp = l.indexOf(0x20), kind = l.toString('latin1', 1, sp < 0 ? l.length : sp);
    if (kind === 'output') {
      const sp2 = l.indexOf(0x20, sp + 1);
      if (v.live && l.toString('latin1', sp + 1, sp2) === v.pane) batch.push(unescape(l, sp2 + 1));
      return;
    }
    const rest = sp < 0 ? '' : l.toString('utf8', sp + 1);
    if (kind === 'begin') block = { tail: rest, ours: rest.endsWith(' 1'), lines: [] };
    else if (kind === 'layout-change') { const [win, layout] = rest.split(' '); if (win === v.win && layout !== v.layout) replaySoon(v); }
    else if (kind === 'window-pane-changed' || kind === 'session-window-changed') replaySoon(v);
    else if (kind === 'subscription-changed') { const at = rest.indexOf(' : '); const [command, ...p] = rest.slice(at + 3).split('|'); emit(v, 'meta', JSON.stringify({ command, path: tidy(p.join('|')) })); }
    else if (kind === 'session-changed') { if (rest.slice(rest.indexOf(' ') + 1) !== v.name) close(v, 'ended'); }
    else if (kind === 'exit') close(v, 'ended');
  };
  v.child.stdout.on('data', (chunk: Buffer) => {
    let from = 0;
    for (let nl = chunk.indexOf(0x0a); nl >= 0 && !v.over; from = nl + 1, nl = chunk.indexOf(0x0a, from)) {
      const part = chunk.subarray(from, nl);
      if (carry.length) { carry.push(part); const whole = Buffer.concat(carry); carry = []; line(whole); } else line(part);
    }
    if (from < chunk.length) carry.push(chunk.subarray(from));
    flush();
  });
  v.child.stdin.on('error', () => { /* it exited; 'exit' below handles it */ });
  v.child.stderr.resume();
  v.child.on('error', () => close(v, 'ended'));
  v.child.on('exit', () => close(v, 'ended'));
}

/** Stop a viewer and its tmux client. The shell itself keeps running. why: told to the browser when we end it. */
function close(v: Viewer, why?: string) {
  if (v.over) return;
  if (why) emit(v, 'end', JSON.stringify({ why: has(v.name) ? 'detached' : 'ended' }));
  v.over = true;
  viewers.delete(v.id);
  if (v.again) clearTimeout(v.again);
  v.res.end();
  v.child.stdin.end(); // tmux detaches on end of input
  const t = setTimeout(() => v.child.kill('SIGKILL'), 2000);
  v.child.once('exit', () => clearTimeout(t));
  if (driver.get(v.name) === v) {
    driver.delete(v.name);
    const next = [...viewers.values()].reverse().find((o) => o.name === v.name);
    if (next) drive(next);
  }
}
// Keeps proxies from closing a quiet stream, and lets the page notice a dead one.
setInterval(() => { for (const v of viewers.values()) if (!v.draining) emit(v, 'p', '1'); }, 15_000).unref();

function stream(req: IncomingMessage, res: ServerResponse, q: URLSearchParams, who: string) {
  const name = q.get('name');
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', 'X-Content-Type-Options': 'nosniff' });
  // An EventSource can't read an error status, so "it's gone" is an event.
  if (!isShell(name) || !has(name)) return res.end(`event: end\ndata: {"why":"ended"}\n\n`);
  if (viewers.size >= MAX_VIEWERS) return res.end(`event: end\ndata: {"why":"busy"}\n\n`);
  const v: Viewer = {
    id: randomBytes(16).toString('hex'), who, name, res, cols: dim(q.get('cols'), 20, 500, 80), rows: dim(q.get('rows'), 5, 300, 24),
    child: spawn(TMUX, ['-u', '-C', 'attach-session', '-t', `=${name}`], { env: ENV, stdio: 'pipe' }),
    pane: '', win: '', layout: '', live: false, draining: false, over: false, nonce: '', got: null, again: null, seq: 0, typing: Promise.resolve(), filter: new Filter(),
  };
  viewers.set(v.id, v);
  req.on('close', () => close(v)); res.on('error', () => close(v));
  attach(v);
  emit(v, 'hello', JSON.stringify({ v: v.id }));
  drive(v);
  cmd(v, `refresh-client -B 'meta::#{pane_current_command}|#{pane_current_path}'`);
  askReplay(v);
}

/** Bytes into the pane, exactly as typed or pasted. They reach tmux on stdin, never in a command line. */
function type(v: Viewer, bytes: Buffer): Promise<void> {
  const buf = `sh-in-${v.id.slice(0, 12)}`;
  const run = () => new Promise<void>((ok, no) => {
    const p = spawn(TMUX, ['load-buffer', '-b', buf, '-', ';', 'paste-buffer', '-d', '-r', '-S', '-b', buf, '-t', v.pane], { env: ENV, stdio: ['pipe', 'ignore', 'ignore'] });
    p.stdin.on('error', () => { /* 'close' reports it */ });
    p.on('error', () => no(fail('Could not reach tmux.', 'tmux')));
    p.on('close', (code) => {
      if (code === 0) return ok();
      spawnSync(TMUX, ['delete-buffer', '-b', buf], { env: ENV }); // not delivered: don't leave it lying in tmux
      no(fail('The shell is gone.', 'gone'));
    });
    p.stdin.end(bytes);
  });
  const next = v.typing.then(run);
  v.typing = next.catch(() => { /* told to the caller */ });
  return next;
}

// ── Routes ────────────────────────────────────────────────────────────────────
/** The device check in access.ts has already passed. A shell is worth two more: a page on another site
 *  can start a GET (attaching would resize the shell), or point its own name at 127.0.0.1. */
function trusted(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const host = String(req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();
  // The tailnet name, an address, or a name without a dot (localhost): none of which another site can own.
  return host.endsWith('.ts.net') || /^(\[[0-9a-f:]+\]|\d+(\.\d+){3}|[a-z0-9-]+)$/.test(host);
}
type Reply = (obj: unknown, code?: number) => void;

export function shellGet(req: IncomingMessage, res: ServerResponse, path: string, q: URLSearchParams, who: string, json: Reply) {
  if (!trusted(req)) return json({ error: 'not from this app' }, 403);
  if (path === '/api/shell') return json({ shells: listShells(), home: tidy(PROJECTS) });
  if (path === '/api/shell/stream') return stream(req, res, q, who);
  return json({ error: 'not found' }, 404);
}

export async function shellPost(req: IncomingMessage, path: string, body: any, who: string, json: Reply, log: (what: string) => void) {
  if (!trusted(req)) return json({ error: 'not from this app' }, 403);
  if (path === '/api/shell/open') {
    const r = open(body.dir, !!body.fresh);
    if (r.created) log(`shell open ${r.name}`);
    return json({ ok: true, ...r });
  }
  if (path === '/api/shell/end') {
    try { const r = end(body.name, !!body.force); log(`shell end ${r.ended}`); return json({ ok: true, ...r }); }
    catch (e: any) { if (e.code === 'busy') return json({ error: e.message, code: 'busy', running: e.running }, 409); throw e; }
  }
  const v = viewers.get(String(body.v ?? ''));
  if (path !== '/api/shell/input' && path !== '/api/shell/resize') return json({ error: 'not found' }, 404);
  if (!v || v.who !== who) return json({ error: 'That view of the shell has closed.', code: 'viewer' }, 409);
  if (path === '/api/shell/resize') {
    v.cols = dim(body.cols, 20, 500, v.cols); v.rows = dim(body.rows, 5, 300, v.rows);
    if (body.take || driver.get(v.name) === v || !driver.has(v.name)) drive(v);
    return json({ ok: true });
  }
  const n = Number(body.n), bytes = Buffer.from(String(body.d ?? ''), 'base64');
  if (!Number.isInteger(n) || n < 1 || !bytes.length || bytes.length > MAX_INPUT) return json({ error: 'bad input' }, 400);
  if (n <= v.seq) return json({ ok: true, again: true }); // a retry of keys that did arrive
  if (!v.pane) return json({ error: 'Not ready yet.', code: 'viewer' }, 409);
  v.seq = n;
  if (driver.get(v.name) !== v) drive(v);
  await type(v, bytes);
  return json({ ok: true });
}
