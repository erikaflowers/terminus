// Codex sessions on this host, in the same shape as Claude Code's, so they get the same rows and chats.
// View only: Terminus reads them and never types into them or answers for her (server.ts refuses).
//
// Three sources: tmux says which panes run Codex, Codex's service says which chats exist and whether each is
// working or needs her (codex-link.ts), and the chat's own file has the words (codex-transcript.ts).

import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { CodexLink } from './codex-link.ts';
import type { CodexTranscript } from './codex-transcript.ts';
import { capture, type Chrome } from './screen.ts';
import { identify, type ClaudeSession, type Pane } from './scan.ts';
import type { Status } from './status.ts';

const HOME = homedir();
interface Thread { id: string; name?: string; preview: string; cwd: string; path?: string; version?: string; created: number; updated: number; state: string; flags: string[] }

const threads = new Map<string, Thread>();
const names = new Map<string, string>();      // model id -> display name
let limits: { at: number; r: any } | null = null;
let listedAt = 0, listing = false;
/** server.ts: something changed for this chat, look now. */
export const host = { changed: (_id?: string) => {} };

const link = new CodexLink((method, p) => {
  if (method === 'thread/status/changed') {
    const t = threads.get(p.threadId);
    if (t) { t.state = p.status?.type ?? t.state; t.flags = p.status?.activeFlags ?? []; host.changed(t.id); } else void list();
  } else if (method === 'thread/started' || method === 'thread/name/updated') void list();
  else if (method === 'account/rateLimits/updated') void readLimits();
}, () => { void list(); void readLimits(); link.ask('model/list').then((r) => { for (const m of r?.data ?? []) names.set(m.id, String(m.displayName).replace(/^(GPT-[\d.]+)-/, '$1 ')); }, () => { /* ids will do */ }); });

async function list() {
  if (!link.ready || listing) return;
  listing = true; listedAt = Date.now();
  try {
    const r = await link.ask('thread/list', { limit: 50 });
    const had = JSON.stringify([...threads.values()]);
    for (const t of r?.data ?? []) {
      if (t.parentThreadId || t.ephemeral) continue; // a subagent's
      threads.set(t.id, { id: t.id, name: t.name ?? undefined, preview: String(t.preview ?? ''), cwd: t.cwd, path: t.path ?? undefined, version: t.cliVersion, created: t.createdAt * 1000, updated: (t.recencyAt ?? t.updatedAt) * 1000, state: t.status?.type ?? 'notLoaded', flags: t.status?.activeFlags ?? [] });
    }
    if (JSON.stringify([...threads.values()]) !== had) host.changed();
  } catch { /* next time */ } finally { listing = false; }
}
let limitsAsked = 0;
async function readLimits() {
  if (!link.ready || Date.now() - limitsAsked < 20_000) return;
  limitsAsked = Date.now();
  try { limits = { at: Date.now(), r: (await link.ask('account/rateLimits/read'))?.rateLimits }; } catch { /* the chat's file has them too */ }
}

// ── Which pane holds which chat ─────────────────────────────────────────────────
interface Proc { pid: number; since: number; args: string }
const procs = new Map<string, Proc>();         // pane -> its codex process
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === 'EPERM'; } };
function procOf(p: Pane): Proc | undefined {
  const hit = procs.get(p.paneId);
  if (hit && alive(hit.pid)) return hit;
  procs.delete(p.paneId);
  let rows: string[] = [];
  try { rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,etime=,args='], { encoding: 'utf8', timeout: 3000, maxBuffer: 16 << 20 }).split('\n'); } catch { return undefined; }
  const all = rows.map((l) => l.match(/^\s*(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s+(.*)$/)).filter((m) => !!m);
  const below = new Set([p.pid]);
  for (let grew = true; grew;) { grew = false; for (const m of all) if (below.has(Number(m[2])) && !below.has(Number(m[1]))) { below.add(Number(m[1])); grew = true; } }
  const m = all.find((x) => below.has(Number(x[1])) && /(^|\/)codex(\s|$)/.test(x[7]) && !/\bapp-server\b/.test(x[7]));
  if (!m) return undefined;
  const secs = ((Number(m[3] ?? 0) * 24 + Number(m[4] ?? 0)) * 60 + Number(m[5])) * 60 + Number(m[6]);
  const got = { pid: Number(m[1]), since: Date.now() - secs * 1000, args: m[7] };
  procs.set(p.paneId, got);
  return got;
}

/** Codex titles its terminal "<chat name> | <folder>", with a spinner in front while it works. */
export function titleName(title: string): string {
  const at = title.lastIndexOf(' | ');
  return at < 0 ? '' : title.slice(0, at).replace(/^[\u2800-\u28ff\s]+/, '').replace(/(\.\.\.|…)$/, '').trim();
}
const one = (s: string) => s.replace(/\s+/g, ' ').trim();
function threadFor(p: Pane, proc: Proc, taken: Set<string>, was?: string): Thread | undefined {
  const name = one(titleName(p.title ?? '')), cwd = p.path.replace(/^~/, HOME);
  let best: Thread | undefined, top = 0;
  for (const t of threads.values()) {
    if (taken.has(t.id)) continue;
    const named = !!name && (one(t.name ?? '').startsWith(name) || (!t.name && one(t.preview).startsWith(name)));
    const here = t.cwd === cwd;
    // Without a name to go by, only a chat begun by this very process will do: an older one in the same folder isn't it.
    if (!named && !(here && t.created >= proc.since - 2000) && t.id !== was && !proc.args.includes(t.id)) continue;
    const score = (named ? 8 : 0) + (here ? 4 : 0) + (t.id === was ? 2 : 0) + (t.state !== 'notLoaded' ? 1 : 0) + t.updated / 1e14;
    if (score > top) { top = score; best = t; }
  }
  return best;
}

const held = new Map<string, { tmux: string; pid: number; pane?: string }>(); // chat -> where it was last seen
/** Chats Terminus had live when it last stopped: known before Codex's service answers. */
export function recall(id: string, tmux: string, cwd: string, pid: number, path?: string, version?: string, name?: string) {
  threads.set(id, { id, name, preview: '', cwd: cwd.replace(/^~/, HOME), path, version, created: 0, updated: 0, state: 'notLoaded', flags: [] });
  held.set(id, { tmux, pid });
}

export function listCodex(panes: Pane[], facts: (id: string) => CodexTranscript | undefined): ClaudeSession[] {
  const mine = panes.filter((p) => p.command === 'codex');
  if (!mine.length && ![...held.keys()].some((id) => threads.get(id)?.state === 'active')) { link.drop(); held.clear(); return []; }
  link.connect();
  if (Date.now() - listedAt > 10_000) void list();
  if (limits && Date.now() - limits.at > 5 * 60_000) void readLimits();
  const out: ClaudeSession[] = [], taken = new Set<string>();
  const add = (t: Thread, tmux: string, pid: number, pane?: string) => {
    taken.add(t.id); held.set(t.id, { tmux, pid, pane });
    // Codex's own word when the chat is on the shared service; a chat started off it (codex -c …, --no-daemon), or the service being away, leaves only its file.
    const told = link.ready && t.state !== 'notLoaded';
    const busy = !told ? !!facts(t.id)?.codex.busy : t.state === 'active';
    out.push({ engine: 'codex', id: t.id, pid, paneId: pane, tmuxSession: tmux, cwd: t.cwd.replace(HOME, '~'), status: busy ? 'busy' : 'idle', version: t.version, name: t.name,
      startedAt: t.created || undefined, transcript: t.path, ...identify(t.cwd, tmux), waiting: told && busy && t.flags.length > 0 });
  };
  for (const p of mine) {
    const proc = procOf(p); if (!proc) continue;
    const was = [...held].find(([, h]) => (h.pane ? h.pane === p.paneId : h.tmux === p.session))?.[0];
    const t = threadFor(p, proc, taken, was);
    if (t) add(t, p.session, proc.pid, p.paneId);
  }
  // Closing the terminal doesn't stop a Codex job. It stays listed until the job is done.
  for (const [id, h] of held) {
    if (taken.has(id)) continue;
    const t = threads.get(id);
    if (link.ready && t?.state === 'active' && !panes.some((p) => p.session === h.tmux)) add(t, h.tmux, h.pid);
    else held.delete(id);
  }
  return out;
}
/** What to call the chat: Codex's name for it, else how it began. */
export const codexTitle = (id: string) => { const t = threads.get(id); return t?.name ?? (one(t?.preview ?? '').slice(0, 80) || undefined); };

// ── The status bar ───────────────────────────────────────────────────────────────
const win = (w: any) => (w ? { mins: w.windowDurationMins ?? w.window_minutes, pct: Math.floor(w.usedPercent ?? w.used_percent ?? 0), resetsAt: w.resetsAt ?? w.resets_at ?? 0 } : null);
function limitsFrom(r: any): Status['limits'] {
  const all = [win(r?.primary), win(r?.secondary)].filter((x) => !!x);
  return { five: all.find((x) => x.mins === 300), seven: all.find((x) => x.mins === 10080) };
}
export function codexStatus(t?: CodexTranscript): Status | null {
  const c = t?.codex; if (!c?.model) return null;
  const live = limits && limits.at > (c.at ?? 0) ? limits.r : c.limits ?? limits?.r;
  return {
    at: Math.max(c.at ?? 0, limits?.at ?? 0), model: names.get(c.model) ?? c.model, modelId: c.model, effort: c.effort,
    ctx: c.window ? { pct: Math.min(100, Math.floor((100 * (c.tokens ?? 0)) / c.window)), size: c.window, tokens: c.tokens ?? 0, over200k: false } : undefined,
    limits: live ? limitsFrom(live) : undefined, version: c.version,
  };
}
/** What Codex may do, in the place Claude Code's permission mode has. Its screen isn't read for this: the layout is its own. */
export function codexChrome(t?: CodexTranscript): Chrome {
  const c = t?.codex;
  const reach = c?.plan ? 'Plan mode' : c?.sandbox === 'read-only' ? 'Reads only' : c?.sandbox === 'danger-full-access' ? 'Full access' : c?.sandbox === 'workspace-write' ? 'Edits its folder' : '';
  const label = [reach, c?.asks === 'never' ? 'never asks' : c?.asks === 'on-request' ? 'asks when it needs more' : ''].filter(Boolean).join(' · ');
  return { input: { present: true, text: '', shell: false }, picker: false, ...(label ? { mode: { id: 'codex', label } } : {}) };
}

/** The question on its screen, from the line that asks it. */
export function codexPrompt(pane: string): string[] {
  const L = (capture(pane) ?? []).map((l) => l.replace(/\s+$/, '').replace(/^(\s*)›/, '$1❯'));
  while (L.length && !L[L.length - 1].trim()) L.pop();
  const opt = L.findLastIndex((l) => /^\s*(❯\s*)?1\.\s/.test(l));
  const from = opt < 0 ? -1 : L.slice(0, opt).findLastIndex((l) => /^\s{0,2}(Would you|Do you|Allow|Approve)\b/.test(l));
  return L.slice(from >= 0 ? from : Math.max(0, L.length - 16)).filter((l) => !/^\s*Press enter to confirm/i.test(l)).filter((l, k, a) => l || (a[k - 1] ?? '') !== '');
}
