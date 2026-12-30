// Codex sessions on this host, in the same shape as Claude Code's, so they get the same rows and chats.
// Messages, Stop and approvals go to Codex's own service, not through the terminal's keyboard, so a half-typed
// draft there is left alone and the same chat stays open in both places.
//
// Three sources: tmux says which panes run Codex, Codex's service says which chats exist and whether each is
// working or needs her (codex-link.ts), and the chat's own file has the words (codex-transcript.ts).

import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { CodexLink } from './codex-link.ts';
import type { CodexTranscript } from './codex-transcript.ts';
import { redact } from './redact.ts';
import { capture, type Chrome } from './screen.ts';
import { identify, type ClaudeSession, type Pane } from './scan.ts';
import type { Status } from './status.ts';

const HOME = homedir();
interface Thread { id: string; name?: string; preview: string; cwd: string; path?: string; version?: string; created: number; updated: number; state: string; flags: string[] }

const threads = new Map<string, Thread>();
interface Model { id: string; name: string; desc: string; efforts: string[]; effort: string }
let models: Model[] = [];
let limits: { at: number; r: any } | null = null;
let listedAt = 0, listing = false;
/** server.ts: something changed for this chat, look now. */
export const host = { changed: (_id?: string) => {} };

const link = new CodexLink((method, p) => {
  if (method === 'thread/status/changed') {
    const t = threads.get(p.threadId);
    if (t) { t.state = p.status?.type ?? t.state; t.flags = p.status?.activeFlags ?? []; listen(t); host.changed(t.id); } else void list();
  } else if (method === 'thread/started' || method === 'thread/name/updated') void list();
  else if (method === 'account/rateLimits/updated') void readLimits();
  else if (method === 'serverRequest/resolved') { const L = open.get(p.threadId); if (L) { open.set(p.threadId, L.filter((x) => x.rid !== p.requestId)); host.changed(p.threadId); } }
}, () => { void list(); void readLimits(); link.ask('model/list').then((r) => { models = (r?.data ?? []).filter((m: any) => !m.hidden).map((m: any) => ({ id: m.model ?? m.id, name: String(m.displayName).replace(/^(GPT-[\d.]+)-/, '$1 '), desc: m.description ?? '', efforts: (m.supportedReasoningEfforts ?? []).map((e: any) => e.reasoningEffort), effort: m.defaultReasoningEffort })); }, () => { /* ids will do */ }); });
const nameOf = (id: string) => models.find((m) => m.id === id)?.name ?? id;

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
    for (const t of threads.values()) listen(t);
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
    at: Math.max(c.at ?? 0, limits?.at ?? 0), model: nameOf(c.model), modelId: c.model, effort: c.effort,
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

// ── Approvals ────────────────────────────────────────────────────────────────────
// Codex sends an approval to everyone who has the chat open, and the first answer settles it for all. Terminus
// joins a chat only while one is open and leaves after. Joining late gets the open one; leaving or vanishing
// with it unanswered changes nothing for the terminal. (All checked on 0.180.0.)
interface Open { rid: number | string; method: string; p: any; files?: { path: string; kind: string; diff: string }[] }
const open = new Map<string, Open[]>();        // chat -> what it's waiting on, oldest first
const joined = new Set<string>();
link.onDrop = () => { open.clear(); joined.clear(); };
link.onAsk = (rid, method, p) => {
  const id = p.threadId; if (!id) return; // for some other kind of client
  const L = open.get(id) ?? [];
  if (L.some((x) => x.rid === rid)) return;
  const o: Open = { rid, method, p };
  open.set(id, [...L, o]);
  if (method === 'item/fileChange/requestApproval') void editOf(id, o);
  host.changed(id);
};
function listen(t: Thread) {
  if (!link.ready) return;
  if (t.flags.length && !joined.has(t.id)) {
    joined.add(t.id);
    link.ask('thread/resume', { threadId: t.id, excludeTurns: true }).catch((e) => { joined.delete(t.id); console.error(`codex: can't listen to ${t.id.slice(0, 13)}: ${e.message}`); });
  } else if (!t.flags.length && joined.has(t.id)) {
    joined.delete(t.id); open.delete(t.id);
    link.ask('thread/unsubscribe', { threadId: t.id }).catch(() => { /* it's gone anyway */ });
  }
}
/** The request for an edit doesn't say what the edit is; the chat's unfinished step does. */
async function editOf(id: string, o: Open) {
  try {
    const r = await link.ask('thread/resume', { threadId: id });
    const it = (r?.thread?.turns ?? []).flatMap((t: any) => t.items ?? []).findLast((i: any) => i.id === o.p.itemId && i.type === 'fileChange');
    if (it?.changes?.length) { o.files = it.changes.map((c: any) => ({ path: c.path, kind: c.kind?.type ?? 'update', diff: String(c.diff ?? '') })); host.changed(id); }
  } catch { /* no Yes button without it: she's sent to the terminal */ }
}

export interface Choice { id: string; title: string; reason?: string; cwd?: string; command?: string; files?: { path: string; kind: string; diff: string }[]; options: { n: string; label: string }[] }
const unwrap = (c: string) => {
  const m = c.match(/^\S*\/(?:zsh|bash|sh) -l?c (?:'([\s\S]*)'|"([\s\S]*)")$/);
  return !m ? c : m[1] !== undefined ? m[1].replace(/'\\''/g, "'") : m[2].replace(/\\(["\\$`])/g, '$1');
};
const short = (p: string) => p.replace(/^file:\/\//, '').replace(HOME, '~');
/** The decisions Terminus can offer for a request, in the terminal's order and with the same meaning. */
function decisions(o: Open): { label: string; send: unknown }[] {
  const edit = o.method === 'item/fileChange/requestApproval';
  const given: any[] = o.p.availableDecisions ?? (edit ? ['accept', 'acceptForSession', 'cancel'] : ['accept', 'cancel']);
  const out: { label: string; send: unknown }[] = [];
  for (const d of given) {
    const again = d?.acceptWithExecpolicyAmendment?.execpolicy_amendment, net = d?.applyNetworkPolicyAmendment?.network_policy_amendment;
    if (d === 'accept') out.push({ label: 'Yes', send: d });
    else if (d === 'acceptForSession') out.push({ label: edit ? "Yes, and don't ask again for these files" : "Yes, and don't ask again for this in this chat", send: d });
    else if (Array.isArray(again)) out.push({ label: `Yes, and don't ask again for commands that start with “${redact(again.join(' '))}”`, send: d });
    else if (net?.host) out.push({ label: `${net.action === 'deny' ? 'No, and always block' : 'Yes, and always allow'} ${net.host}`, send: d });
    else if (d === 'decline') out.push({ label: 'No, carry on without it', send: d });
    else if (d === 'cancel') out.push({ label: 'No, stop there', send: d });
  }
  return out;
}
const idOf = (o: Open) => `${o.p.approvalId ?? o.p.itemId}:${o.rid}`;
/** What it's asking, if Terminus can show all of it. Anything else is answered in the terminal. */
export function codexChoice(id: string): Choice | undefined {
  const o = open.get(id)?.[0]; if (!o) return undefined;
  const base = { id: idOf(o), reason: o.p.reason ? redact(o.p.reason) : undefined, options: decisions(o).map((d, i) => ({ n: String(i + 1), label: d.label })) };
  if (o.method === 'item/commandExecution/requestApproval' && (o.p.kind ?? 'command') === 'command') {
    const site = o.p.networkApprovalContext?.host;
    if (!o.p.command && !site) return undefined;
    return { ...base, title: site ? `Let it reach ${site}?` : 'Run this command?', command: o.p.command ? redact(unwrap(o.p.command)) : undefined, cwd: o.p.cwd ? short(o.p.cwd) : undefined };
  }
  if (o.method === 'item/fileChange/requestApproval' && o.files) return { ...base, title: `Make ${o.files.length === 1 ? 'this edit' : `these ${o.files.length} edits`}?`, files: o.files.map((f) => ({ ...f, path: short(f.path), diff: redact(f.diff) })) };
  return undefined;
}
export async function codexAnswer(id: string, choice: string, n: number): Promise<string> {
  const o = open.get(id)?.[0];
  if (!o || idOf(o) !== choice || !codexChoice(id)) throw Object.assign(new Error('That question is no longer open.'), { code: 'gone' });
  const d = decisions(o)[n - 1];
  if (!d) throw new Error('no such option');
  link.reply(o.rid, { decision: d.send });
  for (let i = 0; i < 30 && open.get(id)?.includes(o); i++) await new Promise((r) => setTimeout(r, 100));
  return d.label;
}

// ── What she says, Stop, model and effort ────────────────────────────────────────
/** Reachable through the service: on it, and loaded. A chat started off it can only be typed to in its terminal. */
export const codexReach = (id: string) => link.ready && (threads.get(id)?.state ?? 'notLoaded') !== 'notLoaded';
const next = new Map<string, { model?: string; effort?: string }>(); // picked in Terminus, used from her next message
const UPLOAD = /@(\/\S*\/\.terminus\/uploads\/\S+\.(?:png|jpe?g|gif|webp))(?=\s|$)/gi;

/** `about` goes in just ahead of her message, for the model only: neither the terminal nor the chat here shows it. */
export async function codexSend(id: string, text: string, about?: () => Promise<string>): Promise<{ added: boolean }> {
  const cmd = text.trim().match(/^\/([a-z][a-z-]*)(?=\s|$)/)?.[1];
  if (cmd === 'compact') { await link.ask('thread/compact/start', { threadId: id }); return { added: false }; }
  if (cmd) throw Object.assign(new Error(`/${cmd} is a command for Codex's own screen. Open the Terminal and type it there.`), { code: 'codex-command' });
  if (/^\s*!/.test(text)) throw Object.assign(new Error('Shell commands (!) only work in the terminal. Open the Terminal and type it there.'), { code: 'codex-command' });
  const pics = [...text.matchAll(UPLOAD)].map((m) => m[1]);
  const words = pics.length ? text.replace(UPLOAD, '').trim() : text;
  const input = [...(words ? [{ type: 'text', text: words, text_elements: [] }] : []), ...pics.map((path) => ({ type: 'localImage', path }))];
  const say = await about?.();
  if (say) await link.ask('thread/inject_items', { threadId: id, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: say }] }] })
    .catch((e) => console.error(`codex: note not added to ${id.slice(0, 13)}: ${e.message}`)); // her message matters more
  const busy = threads.get(id)?.state === 'active'; // then it joins the job it's on, which keeps its model
  const pick = busy ? undefined : next.get(id);
  try { await link.ask('turn/start', { threadId: id, input, ...pick }); }
  catch (e: any) { throw /no answer|closed|not running/.test(e.message) ? new Error("Codex didn't confirm it got this. Look at the chat before you send it again.") : e; }
  if (pick) next.delete(id);
  return { added: busy };
}
export async function codexStop(id: string, turn?: string) {
  if (!turn) throw new Error("Can't tell which job it's on yet. Try again in a moment.");
  try { await link.ask('turn/interrupt', { threadId: id, turnId: turn }); }
  catch (e: any) { if (!/no active turn/.test(e.message)) throw e; } // it had just finished
}
const using = (id: string, t?: CodexTranscript) => ({ model: next.get(id)?.model ?? t?.codex.model ?? '', effort: next.get(id)?.effort ?? t?.codex.effort });
export function codexModels(id: string, t?: CodexTranscript) {
  const m = models.find((x) => x.id === using(id, t).model);
  return { models: models.map((x) => ({ name: x.name, desc: x.desc })), efforts: m?.efforts ?? [], stale: false };
}
export function codexPick(id: string, t: CodexTranscript | undefined, want: { model?: string; effort?: string }) {
  const now = using(id, t);
  const m = want.model ? models.find((x) => x.name === want.model) : models.find((x) => x.id === now.model);
  if (!m) throw new Error("Codex doesn't offer that model.");
  if (want.effort && !m.efforts.includes(want.effort)) throw new Error(`${m.name} doesn't have ${want.effort} effort.`);
  const effort = want.effort ?? (now.effort && m.efforts.includes(now.effort) ? now.effort : m.effort);
  if (m.id === t?.codex.model && effort === (t.codex.effort ?? m.effort)) next.delete(id); else next.set(id, { model: m.id, effort });
}
export const codexNext = (id: string) => { const n = next.get(id); return n && { model: nameOf(n.model!), effort: n.effort }; };
