// Chats that outlive their sessions. To Allison "the Renner chat" is one ongoing conversation, however
// often the agent is restarted, updated or switched to another project. Claude Code doesn't see it that
// way: each start is a new session, and it deletes a session's transcript after about a month.
// So terminusd keeps its own copy of everything the chat shows, in ~/.terminus/history.db (SQLite).
//
//  chats   one per agent chat, keyed like the focus lock (tmux:<session name>). Never deleted;
//          "closed" only hides it from the sidebar.
//  convs   which Claude Code sessions belong to which chat, in order.
//  events  what the chat shows (messages, tool steps, results, session bars), already redacted by
//          transcript.ts. seq is the chat's scroll order and what the app pages by. eid comes from the
//          transcript record's own uuid, so reading a file again, or a resumed copy of it, adds nothing.

import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import type { Ev } from './transcript.ts';

export const DB_FILE = process.env.TERMINUS_HISTORY_DB ?? join(homedir(), '.terminus', 'history.db');
mkdirSync(dirname(DB_FILE), { recursive: true, mode: 0o700 });
const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 3000;
  CREATE TABLE IF NOT EXISTS chats (
    key TEXT PRIMARY KEY, tmux TEXT, cwd TEXT NOT NULL, agent TEXT NOT NULL, agent_key TEXT NOT NULL, grp TEXT NOT NULL,
    sid TEXT, pid INTEGER, version TEXT, live INTEGER NOT NULL DEFAULT 0, seen_at TEXT, ended_at TEXT,
    closed INTEGER NOT NULL DEFAULT 0, summary TEXT);
  CREATE TABLE IF NOT EXISTS convs (sid TEXT PRIMARY KEY, chat TEXT NOT NULL, path TEXT, started_at TEXT);
  CREATE INDEX IF NOT EXISTS convs_chat ON convs (chat);
  CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT NOT NULL, eid TEXT NOT NULL, sid TEXT NOT NULL, t TEXT, kind TEXT NOT NULL, body TEXT NOT NULL,
    UNIQUE (chat, eid));
  CREATE INDEX IF NOT EXISTS events_chat ON events (chat, seq);
`);
for (const f of [DB_FILE, DB_FILE + '-wal', DB_FILE + '-shm']) { try { chmodSync(f, 0o600); } catch { /* not there yet */ } }

// A random id for this database. Devices keep copies of chats; if the id changes, their copies are void.
let uv = Number((db.prepare('PRAGMA user_version').get() as any).user_version);
if (!uv) { uv = 1 + Math.floor(Math.random() * 2 ** 30); db.exec(`PRAGMA user_version = ${uv}`); }
export const EPOCH = uv.toString(36);

export interface Chat {
  key: string; tmux: string | null; cwd: string; agent: string; agent_key: string; grp: string;
  sid: string | null; pid: number | null; version: string | null; live: number; seen_at: string | null; ended_at: string | null; closed: number; summary: string | null;
}

const q = {
  chat: db.prepare('SELECT * FROM chats WHERE key = ?'),
  chats: db.prepare('SELECT * FROM chats'),
  newChat: db.prepare('INSERT OR IGNORE INTO chats (key, tmux, cwd, agent, agent_key, grp, closed) VALUES (?, ?, ?, ?, ?, ?, ?)'),
  conv: db.prepare('SELECT * FROM convs WHERE sid = ?'),
  newConv: db.prepare('INSERT INTO convs (sid, chat, path, started_at) VALUES (?, ?, ?, ?) ON CONFLICT (sid) DO UPDATE SET chat = excluded.chat, path = coalesce(excluded.path, path)'),
  add: db.prepare('INSERT OR IGNORE INTO events (chat, eid, sid, t, kind, body) VALUES (?, ?, ?, ?, ?, ?)'),
  last: db.prepare('SELECT seq, sid, t, kind, body FROM (SELECT * FROM events WHERE chat = ? ORDER BY seq DESC LIMIT ?) ORDER BY seq'),
  since: db.prepare('SELECT seq, sid, t, kind, body FROM events WHERE chat = ? AND seq > ? ORDER BY seq LIMIT 2000'),
  before: db.prepare('SELECT seq, sid, t, kind, body FROM (SELECT * FROM events WHERE chat = ? AND seq < ? ORDER BY seq DESC LIMIT ?) ORDER BY seq'),
  lastSaid: db.prepare("SELECT max(t) AS t FROM events WHERE chat = ? AND kind NOT IN ('aside', 'session')"),
  ends: db.prepare('SELECT min(seq) AS first, max(seq) AS last FROM events WHERE chat = ?'),
  sent: db.prepare("SELECT 1 FROM events WHERE sid = ? AND kind = 'tool' AND EXISTS (SELECT 1 FROM json_each(body, '$.files') WHERE value = ?) LIMIT 1"),
};

export const getChat = (key: string) => q.chat.get(key) as unknown as Chat | undefined;
export const allChats = () => q.chats.all() as unknown as Chat[];
export const chatOfSession = (sid: string) => (q.conv.get(sid) as any)?.chat as string | undefined;
export const pathOfSession = (sid: string) => ((q.conv.get(sid) as any)?.path as string | null) ?? undefined;
export function addChat(c: { key: string; tmux?: string; cwd: string; agent: string; agentKey: string; group: string; closed?: boolean }) {
  q.newChat.run(c.key, c.tmux ?? null, c.cwd, c.agent, c.agentKey, c.group, c.closed ? 1 : 0);
}
export function setChat(key: string, v: Partial<Omit<Chat, 'key'>>) {
  const k = Object.keys(v) as (keyof typeof v)[];
  if (k.length) db.prepare(`UPDATE chats SET ${k.map((x) => `${x} = ?`).join(', ')} WHERE key = ?`).run(...k.map((x) => v[x] as any), key);
}
export const addSession = (sid: string, chat: string, path?: string, startedAt?: string) => { q.newConv.run(sid, chat, path ?? null, startedAt ?? null); };

/** Append events to a chat, in the order given. Ones it already has are skipped. */
export function store(chat: string, sid: string, evs: { eid: string; ev: any }[]) {
  if (!evs.length) return;
  // Messages between agents are only kept since 2026-12-24. seq is the scroll order, so older ones, met again
  // when a transcript is reread, would land at the bottom of the chat: leave them out.
  if (evs.some((e) => e.ev.kind === 'peer')) {
    const last = (q.lastSaid.get(chat) as any)?.t as string | null;
    if (last) evs = evs.filter((e) => e.ev.kind !== 'peer' || e.ev.t > last);
  }
  db.exec('BEGIN');
  try {
    for (const { eid, ev } of evs) { const { n, t, kind, ...body } = ev; q.add.run(chat, eid, sid, t || null, kind, JSON.stringify(body)); }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

/** The bars across a chat: a session started, ended or was restarted. */
export function mark(chat: string, sid: string, what: 'ended' | 'started' | 'resumed' | 'restarted', t: string, more: { version?: string; from?: string; fresh?: boolean; app?: string } = {}, id = `${sid}:${t}`) {
  store(chat, sid, [{ eid: `${what}:${id}`, ev: { t, kind: 'session', what, ...more } }]);
}

/** A side question and its answer: Claude Code keeps no record of these, so this is the only one. */
export function aside(chat: string, sid: string, q: string, a: { answer?: string; stopped?: boolean; error?: string }) {
  const t = new Date().toISOString();
  store(chat, sid, [{ eid: `aside:${sid}:${t}`, ev: { t, kind: 'aside', q, ...a } }]);
}

const toEv = (r: any): Ev & { sid: string } => ({ ...JSON.parse(r.body), n: r.seq, t: r.t ?? '', kind: r.kind, sid: r.sid });
export const latest = (chat: string, limit = 600) => q.last.all(chat, limit).map(toEv);
export const since = (chat: string, seq: number) => q.since.all(chat, seq).map(toEv);
export const before = (chat: string, seq: number, limit = 400) => q.before.all(chat, seq, limit).map(toEv);
export const span = (chat: string) => { const r = q.ends.get(chat) as any; return { first: r?.first ?? 0, last: r?.last ?? 0 }; };
export const wasSent = (sid: string, path: string) => !!q.sent.get(sid, path);
