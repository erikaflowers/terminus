// Alerts on Allison's phone when an agent needs her and she isn't looking at Terminus, with the answers as buttons.
//
// Two ways out: the iPhone app through Apple (apns.ts) once a phone has registered and her key is here, otherwise
// Telegram, through Matilda's bot. Matilda holds that bot's token, so Terminus only hands her helper the message.
//
// An answer goes back in through the same requests a tap in Terminus makes (server.ts), after checking that the
// very question she was shown is still the one that's open. What doesn't fit in an alert gets no "Yes" button:
// she's sent to Terminus instead, so she never approves something she couldn't read.

import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import * as apns from './apns.ts';

const DIR = process.env.TERMINUS_ALERTS_DIR ?? join(homedir(), '.terminus');
const FILE = join(DIR, 'alerts.json');
const BOT_DIR = process.env.TERMINUS_TELEGRAM_DIR ?? join(homedir(), 'claude projects', 'matildacomm');
const BOT = [join(BOT_DIR, 'venv', 'bin', 'python'), join(BOT_DIR, 'terminus_ask.py')];
const URL_ = process.env.TERMINUS_URL ?? 'https://julians-mac-mini.taila3dc77.ts.net:7840/terminus/';

const AWAY = Number(process.env.TERMINUS_ALERTS_AWAY ?? 90_000); // no sign of her in Terminus for this long: she's away
const STALE = 15 * 60_000;    // a question that was already this old when first seen isn't news
const GRACE = Number(process.env.TERMINUS_ALERTS_GRACE ?? 12_000); // gone from the screen this long: it's settled. One odd scan mustn't take an alert off her phone
const MOST = 1500;            // characters of question an alert can show

export interface Option { n: string; label: string }
/** What a chat is waiting on her for, right now. */
export interface Ask {
  key: string; sid: string; agent: string; at: number;
  kind: 'question' | 'plan' | 'prompt' | 'ask' | 'ping';
  title: string; body: string; options: Option[];
  reply?: string;             // she can type an answer; this is the field's hint
}
interface Alert extends Ask { id: string; sentAt: number; goneAt?: number; closed?: string; answering?: boolean; telegram?: number }
interface Device { token: string; env: string; topic: string; name: string; host?: string; at: string }
let store: { on: boolean; devices: Device[]; seen: string[]; alerts: Alert[] } = { on: true, devices: [], seen: [], alerts: [] };
let first = true;             // nothing saved yet: what's open now is old news
try { store = { ...store, ...JSON.parse(readFileSync(FILE, 'utf8')) }; first = false; for (const a of store.alerts) delete a.answering; } catch { /* first run */ }
function save() {
  try {
    mkdirSync(DIR, { recursive: true, mode: 0o700 });
    writeFileSync(FILE + '.tmp', JSON.stringify(store, null, 1), { mode: 0o600 });
    renameSync(FILE + '.tmp', FILE);
  } catch (e) { console.error('alerts not saved', e); }
}

/** server.ts: read a chat's question again, and answer it the way the page does. */
export const host = {
  ask: (_sid: string): Ask | null => null,
  answer: async (_a: Ask, _with: { option?: string; text?: string }): Promise<void> => {},
  log: (_s: string) => {},
};

let hereAt = 0;
/** She's using Terminus on some device: no alerts for now. */
export const here = () => { hereAt = Date.now(); };

const telegram = () => existsSync(BOT[1]) && existsSync(BOT[0]);
const phones = () => (apns.hasKey() ? store.devices : []);
export const status = () => ({ on: store.on, way: phones().length ? 'app' : telegram() ? 'telegram' : null, phones: store.devices.map((d) => d.name), key: apns.hasKey() });
export function turn(on: boolean) { store.on = on; if (on) first = true; save(); return status(); }

/** Called on every scan with everything that's open. */
export function look(open: Ask[]) {
  if (!store.on) return;
  const now = Date.now(), keys = new Set(open.map((o) => o.key));
  let dirty = false;
  for (const a of store.alerts) {
    if (a.closed || a.answering) continue;
    if (keys.has(a.key)) { delete a.goneAt; continue; }
    a.goneAt ??= now;
    if (now - a.goneAt >= GRACE) { close(a, 'Answered in Terminus.'); dirty = true; }
  }
  for (const o of open) {
    if (store.seen.includes(o.key)) continue;
    if (!first && now - o.at < STALE && now - hereAt < AWAY) continue; // she may see it herself; look again next time
    store.seen.push(o.key); dirty = true;
    if (first || now - o.at > STALE + AWAY || !status().way) continue;
    const a: Alert = { ...o, id: randomBytes(6).toString('hex'), sentAt: now };
    store.alerts.push(a);
    void deliver(a);
  }
  if (first) { first = false; dirty = true; }
  if (dirty) { store.seen = store.seen.slice(-300); store.alerts = store.alerts.slice(-40); save(); }
}

async function deliver(a: Alert) {
  let sent = false;
  for (const d of phones()) {
    const r = await apns.push({
      device: d.token, env: d.env, topic: d.topic, collapse: `chat-${a.sid}`,
      payload: { aps: { alert: { title: a.title, body: 'Open Terminus to answer.' }, sound: 'default', 'mutable-content': 1, 'thread-id': a.sid, 'interruption-level': 'time-sensitive' }, id: a.id, sid: a.sid, ...(d.host ? { host: d.host } : {}) },
    });
    host.log(`alert ${a.id} (${a.agent}, ${a.kind}) -> ${d.name}: ${r.ok ? 'sent' : r.error}`);
    if (r.gone) { store.devices = store.devices.filter((x) => x.token !== d.token); save(); }
    sent ||= r.ok;
  }
  if (sent || !telegram()) return;
  try {
    const r = await bot('send', { id: a.id, title: a.title, body: a.body, options: a.options, reply: a.reply, url: `${URL_}#s=${a.sid}` });
    a.telegram = Number(r.message_id) || undefined;
    save();
    host.log(`alert ${a.id} (${a.agent}, ${a.kind}) -> Telegram: sent`);
    if (a.closed) close(a, a.closed); // answered while it was on its way
  } catch (e: any) { host.log(`alert ${a.id} (${a.agent}, ${a.kind}) -> Telegram: ${e.message}`); }
}

/** It's settled: take the buttons away wherever it was shown. */
function close(a: Alert, how: string) {
  a.closed = how;
  host.log(`alert ${a.id} (${a.agent}) over: ${how}`);
  if (a.telegram) bot('settle', { message_id: a.telegram, title: a.title, body: a.body, how }).catch((e) => host.log(`alert ${a.id}: Telegram message not updated: ${e.message}`));
  else for (const d of phones()) void apns.push({ device: d.token, env: d.env, topic: d.topic, type: 'background', payload: { aps: { 'content-available': 1 }, closed: a.id, sid: a.sid } });
}

function bot(what: 'send' | 'settle', msg: object): Promise<any> {
  return new Promise((yes, no) => {
    const p = execFile(BOT[0], [BOT[1], what], { cwd: BOT_DIR, timeout: 30_000 }, (err, out) => {
      if (err) return no(new Error('the bot could not send it')); // its own error text can hold the bot's address, which is a secret
      try { yes(JSON.parse(out)); } catch { no(new Error('the bot gave no answer')); }
    });
    p.stdin?.end(JSON.stringify(msg));
  });
}

/** What the phone's extension shows. */
export function get(id: string) {
  const a = store.alerts.find((x) => x.id === id);
  return a && { id: a.id, sid: a.sid, title: a.title, body: a.body, options: a.options, reply: a.reply, closed: a.closed };
}

/** Her answer from an alert: a button (option) or typed words (text). */
export async function answer(id: string, given: { option?: string; text?: string }, from: string): Promise<string> {
  const a = store.alerts.find((x) => x.id === id);
  const gone = (m: string) => Object.assign(new Error(m), { code: 'gone' });
  if (!a) throw gone('That alert is too old. Open Terminus to answer.');
  if (a.answering || a.closed) throw gone(a.closed ? `Already settled: ${a.closed}` : 'Your last answer is still on its way.');
  const text = given.text?.trim();
  const opt = text ? undefined : a.options.find((o) => o.n === given.option);
  if (!text && !opt) throw new Error('no such answer');
  if (text && !a.reply) throw new Error('That one needs one of its buttons. Open Terminus to say more.');
  const now = host.ask(a.sid);
  if (now?.key !== a.key) throw gone(`${a.agent} isn't waiting on that any more. Nothing was sent.`);
  a.answering = true;
  try { await host.answer(a, text ? { text } : { option: opt!.n }, from); }
  finally { delete a.answering; }
  const said = text ? `You said: ${text.length > 200 ? text.slice(0, 199) + '…' : text}` : `You chose: ${opt!.label}`;
  close(a, said); save();
  host.log(`alert ${a.id} (${a.agent}, ${a.kind}) answered ${text ? `with ${text.length} chars` : `"${opt!.label.slice(0, 24)}"`} from ${from}`);
  return said;
}

export function register(d: any, name: string) {
  const token = String(d.token ?? ''), topic = String(d.topic ?? ''), env = d.env === 'production' ? 'production' : 'development';
  if (!/^[0-9a-f]{64,200}$/.test(token) || !/^[A-Za-z0-9.-]{3,100}$/.test(topic)) throw new Error('bad device');
  const at = /^https?:\/\/[^\s"]{3,200}$/.test(d.host ?? '') ? String(d.host) : undefined;
  const same = store.devices.find((x) => x.token === token);
  if (same && same.env === env && same.host === at && same.topic === topic) return status();
  store.devices = [...store.devices.filter((x) => x.token !== token && x.name !== name), { token, env, topic, name, host: at, at: new Date().toISOString() }];
  save();
  host.log(`alerts: ${name} registered`);
  return status();
}

// ── Turning a chat's state into an Ask ───────────────────────────────────────────
const hash = (...x: string[]) => createHash('sha1').update(x.join('\0')).digest('hex').slice(0, 16);
/** An answer that lets something happen may only be offered when all of the question is on show. */
const fits = (body: string) => body.length <= MOST;
const cut = (s: string) => (s.length <= MOST ? s : s.slice(0, MOST - 1) + '…');
const TEXT_OPT = /tell claude what to change|type something|something else/i;
const OPT = /^\s*(?:[❯>]\s*)?(\d)\.\s+(.+?)\s*$/;
/** One tap says yes this once. "Yes, and always allow …" is for Terminus, where all of it can be read. */
function once(o: Option[]): Option[] { const plain = o.filter((x) => !/^(yes|no), and\b/i.test(x.label)); return plain.some((x) => /^yes\b/i.test(x.label)) ? plain : o; }
interface Who { id: string; agent: string }

export function fromQuestions(s: Who, at: number, p: { id: string; input: any }): Ask {
  const qs: any[] = p.input.questions;
  const one = qs.length === 1 && !qs[0].multiSelect ? qs[0] : null; // several at once need the form
  const body = one ? [one.question, ...one.options.map((o: any, i: number) => `${i + 1}. ${o.label}${o.description ? `: ${o.description}` : ''}`)].join('\n')
    : [...qs.map((q) => q.question), 'Open Terminus to answer.'].join('\n');
  return { key: p.id, sid: s.id, agent: s.agent, at, kind: 'question', title: `${s.agent} is asking`, body: cut(body),
    options: one ? one.options.slice(0, 6).map((o: any, i: number) => ({ n: String(i + 1), label: o.label })) : [], reply: one ? 'Something else…' : undefined };
}

export function fromPlan(s: Who, at: number, p: { id: string; input: any }, lines: string[]): Ask {
  const plan = String(p.input.plan ?? '').trim();
  const opts = lines.map((l) => l.match(OPT)).filter(Boolean).map((m) => ({ n: m![1], label: m![2] }));
  const text = opts.find((o) => TEXT_OPT.test(o.label));
  return { key: p.id, sid: s.id, agent: s.agent, at, kind: 'plan', title: `${s.agent} has a plan for you`, body: cut(plain(plan) || 'Open Terminus to read it.'),
    options: plan && fits(plain(plan)) ? opts.filter((o) => o !== text) : [], reply: text ? 'What to change…' : undefined };
}
/** Which option of a plan's dialog takes typed words. */
export const planTextOption = (lines: string[]) => Number(lines.map((l) => l.match(OPT)).find((m) => m && TEXT_OPT.test(m[2]))?.[1] ?? 0);

/** A permission prompt or another menu, read off the screen. */
export function fromScreen(s: Who, at: number, lines: string[]): Ask | null {
  const i = lines.findIndex((l) => /^\s*(?:[❯>]\s*)?1\.\s/.test(l));
  if (i < 0) return null; // no numbered answers: nothing a button could press
  const options: Option[] = [];
  for (const l of lines.slice(i)) { const m = l.match(OPT); if (m) options.push({ n: m[1], label: m[2] }); }
  const body = lines.slice(0, i).join('\n').replace(/[─━═▔╌┄┈╭╮╰╯│┃]+/g, '').replace(/^[ \t]*⏺[ \t]*/gm, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
  const whole = /^\s*(⏺|[─━]{20,}|╭)/.test(lines[0] ?? ''); // it starts where the question starts, not halfway down
  return { key: 'p' + hash(s.id, body, ...options.map((o) => o.label)), sid: s.id, agent: s.agent, at, kind: 'prompt', title: `${s.agent} needs you`, body: cut(body || 'Open Terminus to answer.'), options: whole && body && fits(body) ? once(options) : [] };
}

export function fromCodex(s: Who, at: number, c: { id: string; title: string; reason?: string; command?: string; cwd?: string; files?: { path: string; diff: string }[]; options: Option[] }): Ask {
  const body = [c.title, c.reason, c.command, c.cwd && `in ${c.cwd}`, ...(c.files ?? []).map((f) => `${f.path}\n${f.diff}`)].filter(Boolean).join('\n');
  return { key: 'c' + hash(s.id, c.id), sid: s.id, agent: s.agent, at, kind: 'prompt', title: `${s.agent} needs you`, body: cut(body), options: fits(body) ? once(c.options) : [] };
}

/** Its turn is over and its last words ask her something. Go and No-go are offered when that's the only thing asked. */
/** A locked phone shows about four lines, and an agent asks at the end. So: the question, then what led up to it. */
export function questionFirst(p: string): string {
  const tail = (t: string) => { if (t.length <= 700) return t; const e = t.slice(-700), nl = e.indexOf('\n'); return '…' + (nl >= 0 && nl < 300 ? e.slice(nl).trimStart() : e); };
  // "Go/No-go" alone on a line belongs with the question next to it.
  p = p.replace(/^(\W*go\s*\/\s*no[- ]?go\W*)\n+(?=\S)/gim, '$1 ').replace(/(\S)\s*\n+(\W*go\s*\/\s*no[- ]?go\W*)$/i, '$1 $2');
  const lines = p.split('\n'), i = lines.findLastIndex((l) => /\?(?=\s|$)|\bgo\s*(\/|or)\s*no[- ]?go\b/i.test(l));
  if (i < 0 || lines.slice(0, i + 1).join('\n').length <= 160) return p.length <= 700 ? p : i < 0 ? tail(p) : p.slice(0, 700) + '…';
  const rest = [lines.slice(0, i).join('\n').trim(), lines.slice(i + 1).join('\n').trim()].filter(Boolean).join('\n\n');
  return `${cut(lines[i].replace(/^\s*(•|\d+\.)\s+/, ''))}\n\n${tail(rest)}`;
}
export function fromWords(s: Who, at: number, text: string): Ask {
  const p = plain(text), asks = (p.match(/\?(?=\s|$)/g) ?? []).length;
  const go = /\bgo\s*(\/|or)\s*no[- ]?go\b/i.test(p) && asks <= 1;
  return { key: 'w' + hash(s.id, String(at)), sid: s.id, agent: s.agent, at, kind: 'ask', title: `${s.agent} has a question`, body: questionFirst(p), options: go ? [{ n: '1', label: 'Go' }, { n: '2', label: 'No-go' }] : [], reply: `Reply to ${s.agent}…` };
}
export const fromPing = (s: Who, at: number, text: string): Ask => ({ key: 'n' + hash(s.id, String(at), text), sid: s.id, agent: s.agent, at, kind: 'ping', title: s.agent, body: cut(text || 'Pinged you.'), options: [], reply: `Reply to ${s.agent}…` });

/** Markdown as an alert can show it. */
export function plain(t: string): string {
  return t.replace(/^```.*$/gm, '').replace(/^#{1,6}\s+/gm, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`\n]+)`/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, '$1').replace(/^(\s*)[-*]\s+/gm, '$1• ').replace(/\n{3,}/g, '\n\n').trim();
}
