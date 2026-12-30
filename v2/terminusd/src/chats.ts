// Which chat each running session belongs to, and what a chat is while nothing runs in it: offline,
// still listed, still readable, one click from starting again. The archive holds the words
// (archive.ts); this file follows sessions coming and going and puts the bars between them.

import { closeSync, existsSync, openSync, readSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import * as A from './archive.ts';
import { identify, PROJECTS_DIR, type ClaudeSession } from './scan.ts';
import { Transcript } from './transcript.ts';
import { openTranscript } from './codex-transcript.ts';

const now = () => new Date().toISOString();
const DROID = /^matildabot/; // throwaway helpers: their chats fold away by themselves when they end

/** The chat a live session belongs to. Two sessions in one tmux session (split panes): the first keeps the name. */
const keys = new Map<string, string>(); // live session id -> chat key
export const chatKeyOf = (s: ClaudeSession) => keys.get(s.id) ?? baseKey(s);
const baseKey = (s: ClaudeSession) => (s.tmuxSession ? `tmux:${s.tmuxSession}` : `sid:${s.id}`);

const lastSeen = new Map<string, number>(), sums = new Map<string, string>();

/** Called on every scan, with each live session's transcript already read. */
export function follow(sessions: ClaudeSession[], transcript: (s: ClaudeSession) => Transcript | undefined, describe: (s: ClaudeSession) => object) {
  const live = new Map<string, ClaudeSession>();
  keys.clear();
  for (const s of sessions.slice().sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))) {
    const k = live.has(baseKey(s)) ? `sid:${s.id}` : baseKey(s);
    keys.set(s.id, k); live.set(k, s);
  }
  // Ended first, so a chat's "ended" bar comes before whatever starts next in it.
  for (const c of A.allChats()) {
    if (!c.live || live.has(c.key)) continue;
    A.setChat(c.key, { live: 0, ended_at: endOf(c), closed: DROID.test(c.agent_key) ? 1 : c.closed });
    if (c.sid) { catchUp(c.key, c.sid); A.mark(c.key, c.sid, 'ended', endOf(c), {}, `${c.sid}:${c.pid}`); }
  }
  for (const [key, s] of live) {
    if (s.restarting) continue; // its own process may be gone; the bar comes when it's back
    A.addChat({ key, tmux: s.tmuxSession, cwd: s.cwd, agent: s.agent, agentKey: s.agentKey, group: s.group });
    const c = A.getChat(key)!;
    const known = A.chatOfSession(s.id) === key;
    if (c.pid !== s.pid || c.sid !== s.id || !c.live) {
      const at = now();
      // First sight of a chat needs no bar. Same process with a new session id is /clear or /resume.
      if (c.sid) {
        const samePid = c.pid === s.pid;
        if (c.live && !samePid) catchUp(key, c.sid);
        const same = (engineOf(c) ?? '') === (s.engine ?? ''); // a version only compares with the same program's
        const more = { version: s.version, from: same && c.version && c.version !== s.version ? c.version : undefined, app: s.engine === 'codex' ? 'Codex' : undefined };
        if (c.live && !samePid) A.mark(key, s.id, 'restarted', at, { ...more, fresh: !known });
        else A.mark(key, s.id, known ? 'resumed' : 'started', at, more);
      }
      A.setChat(key, { sid: s.id, pid: s.pid, version: s.version ?? null, live: 1, closed: 0, ended_at: null, seen_at: at, tmux: s.tmuxSession ?? null, cwd: s.cwd });
    }
    if (!known) A.addSession(s.id, key, s.transcript, s.startedAt ? new Date(s.startedAt).toISOString() : undefined);
    const fresh = transcript(s)?.drain() ?? [];
    A.store(key, s.id, fresh);
    const sum = JSON.stringify(describe(s)); // what the sidebar shows once it's offline
    if (sums.get(key) !== sum) { sums.set(key, sum); A.setChat(key, { summary: sum }); }
    if (Date.now() - (lastSeen.get(key) ?? 0) > 30_000) { lastSeen.set(key, Date.now()); A.setChat(key, { seen_at: now() }); }
  }
}
/** When a chat's session went away: now if we were watching, else the last time we saw it running. */
const endOf = (c: A.Chat) => (c.seen_at && Date.now() - Date.parse(c.seen_at) > 90_000 ? c.seen_at : now());

/** Read the last lines a session wrote before it went (they can land after the last scan). */
function catchUp(chat: string, sid: string) {
  const path = A.pathOfSession(sid) ?? findFile(sid);
  if (!path || !existsSync(path)) return;
  const t = openTranscript(path); t.update();
  A.store(chat, sid, t.drain());
}
function files(): { sid: string; path: string }[] {
  const out: { sid: string; path: string }[] = [];
  let dirs: string[] = []; try { dirs = readdirSync(PROJECTS_DIR); } catch { return out; }
  for (const d of dirs) { try { for (const f of readdirSync(join(PROJECTS_DIR, d))) if (/^[0-9a-f-]{36}\.jsonl$/.test(f)) out.push({ sid: f.slice(0, 36), path: join(PROJECTS_DIR, d, f) }); } catch { /* not a folder */ } }
  return out;
}
const findFile = (sid: string) => files().find((f) => f.sid === sid)?.path;
export const canResume = (sid: string | null) => { const p = sid && (A.pathOfSession(sid) ?? findFile(sid)); return !!p && existsSync(p); };

function head(path: string): { t?: string; cwd?: string } {
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(256 << 10); const s = b.toString('utf8', 0, readSync(fd, b, 0, b.length, 0));
    return { t: s.match(/"timestamp":"([^"]+)"/)?.[1], cwd: s.match(/"cwd":"((?:[^"\\]|\\.)+)"/)?.[1] };
  } finally { closeSync(fd); }
}

/**
 * At startup: take in every conversation Claude Code still has that isn't in the archive yet (all of
 * them the first time; later, any that ran while terminusd was down), oldest first.
 * Which tmux session an old one ran in isn't recorded, so it goes to its agent's main chat.
 */
export function backfill(sessions: ClaudeSession[]): { convs: number; ms: number } {
  const t0 = Date.now(); let n = 0;
  const live = new Map(sessions.map((s) => [s.id, s]));
  const chatFor = new Map<string, string>(); // folder -> chat of a live session there
  for (const s of sessions) if (!/\/agent-/.test(s.cwd) && s.tmuxSession) chatFor.set(s.cwd, `tmux:${s.tmuxSession}`);
  const todo = files().filter((f) => !A.chatOfSession(f.sid)).map((f) => ({ ...f, ...head(f.path) })).filter((f) => f.t && f.cwd)
    .sort((a, b) => a.t!.localeCompare(b.t!));
  for (const f of todo) {
    const s = live.get(f.sid);
    const cwd = f.cwd!.replace(homedir(), '~');
    const agent = f.cwd!.match(/\/agent-([a-z0-9]+)(?:\/|$)/i)?.[1].toLowerCase();
    const key = s ? (s.tmuxSession ? `tmux:${s.tmuxSession}` : `sid:${s.id}`) : agent ? `tmux:${agent}` : chatFor.get(cwd) ?? `tmux:${basename(cwd)}`;
    const t = new Transcript(f.path); t.update();
    const evs = t.drain();
    if (!s && !evs.some((e) => e.ev.kind === 'user' || e.ev.kind === 'assistant')) continue;
    const who = identify(f.cwd!, key.replace(/^tmux:/, ''));
    A.addChat({ key, tmux: key.startsWith('tmux:') ? key.slice(5) : undefined, cwd, ...who, closed: DROID.test(who.agentKey) });
    if (A.span(key).last) A.mark(key, f.sid, 'started', f.t!, {}, f.sid);
    A.addSession(f.sid, key, f.path, f.t);
    A.store(key, f.sid, evs);
    const end = t.meta.lastAt ?? f.t!;
    const c = A.getChat(key)!;
    if (!s) A.mark(key, f.sid, 'ended', end, {}, f.sid);
    if (!c.live) A.setChat(key, { sid: f.sid, ended_at: s ? null : end, summary: JSON.stringify({ title: t.meta.title, lastText: t.meta.lastText, lastAt: end, model: t.meta.model, branch: t.meta.branch, prs: t.meta.prs }), ...(s ? { pid: s.pid, version: s.version ?? null, live: 1, seen_at: now() } : {}) });
    n++;
  }
  return { convs: n, ms: Date.now() - t0 };
}

export interface Waking { at: number; fresh: boolean; error?: string }
export const waking = new Map<string, Waking>(); // chat key -> being started from the app
export function checkWaking(limitMs: number) {
  for (const [k, w] of waking) {
    if (A.getChat(k)?.live) waking.delete(k);
    else if (!w.error && Date.now() - w.at > limitMs) w.error = `Claude Code hasn't come up. Check its terminal: attach ${k.replace(/^tmux:/, '')}`;
  }
}

/** Which program last ran in a chat (kept in its summary): 'codex', or nothing for Claude Code. */
export const engineOf = (c: A.Chat): string | undefined => { try { return JSON.parse(c.summary ?? '{}').engine; } catch { return undefined; } };

/** An offline chat, in the shape the app uses for a session. */
export function offlineRow(c: A.Chat) {
  let m: any = {}; try { m = JSON.parse(c.summary ?? '{}'); } catch { /* none kept */ }
  const w = waking.get(c.key);
  return {
    id: c.sid!, chat: c.key, agent: c.agent, agentKey: c.agent_key, group: c.grp, cwd: c.cwd, tmux: c.tmux ?? undefined, version: c.version ?? undefined,
    state: 'offline', status: 'offline', prs: [], subagents: [], ...m, endedAt: c.ended_at, closed: !!c.closed,
    canResume: m.engine !== 'codex' && canResume(c.sid), waking: w && !w.error ? { fresh: w.fresh } : undefined, wakeError: w?.error,
  };
}
export const offlineChats = () => A.allChats().filter((c) => !c.live && c.sid).map(offlineRow);
