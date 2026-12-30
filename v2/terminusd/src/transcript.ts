// Follows one Claude Code transcript (~/.claude/projects/<folder>/<session>.jsonl) and turns it
// into a short list of display events. The record format isn't a published API, so every
// assumption about it lives in this file. Unknown entry types are skipped, never fatal.

import { openSync, readSync, closeSync, statSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import { redact } from './redact.ts';
import { projectDirOf } from './repo.ts';

export type Ev =
  | { n: number; t: string; kind: 'user'; text: string }
  | { n: number; t: string; kind: 'assistant'; text: string }
  | { n: number; t: string; kind: 'command'; text: string; out?: string }
  | { n: number; t: string; kind: 'tool'; id: string; name: string; title: string; detail?: string; diff?: { old: string; new: string }; files?: string[]; caption?: string }
  | { n: number; t: string; kind: 'result'; id: string; text: string; error: boolean }
  | { n: number; t: string; kind: 'compact'; text: string }
  | { n: number; t: string; kind: 'peer'; from: string; key?: string; text: string }; // another agent's message to this one

export interface Meta {
  title?: string;
  branch?: string;
  prs: { url: string; number?: number; repo?: string }[];
  todos?: { text: string; status: string }[];
  files: string[];          // files the agent edited or wrote
  links: string[];          // URLs that came up in the conversation
  lastAt?: string;
  lastKind?: string;
  compactedAt?: string;
  nowDoing?: string;
  model?: string;
  lastText?: string;        // the agent's latest words, for the table view
  lastTail?: string;        // the end of the agent's latest message (where questions and Go/No-go live)
  lastUser?: string;        // what Allison last said to it
  lastUserAt?: string;
  pending?: { id: string; name: string; input: any }; // a question or plan waiting for her answer
  sent?: string[];
  queue?: { t: string; text: string; mine: boolean; peer?: { from: string; key?: string }; raw?: string }[]; // Claude Code's queue of messages waiting for the agent          // files the agent sent her (SendUserFile): the only non-upload files the app may open
  touched: Record<string, { n: number; last: number }>; // project folders the agent's tools touched
}

const MAX_EVENTS = 4000;
const MAX_TEXT = 60_000; // the archive outlives Claude Code's own copy, so messages are kept whole
export const MAX_RESULT = 3000;
const URL_RE = /https?:\/\/[^\s)<>\]"'`]+/g;

export const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s);
const home = process.env.HOME ?? '';
export const tidy = (p: unknown) => (typeof p === 'string' ? p.replace(home, '~') : '');

// Messages between agents. Claude Code names the sender by its socket (which has the pid in it) and by the
// session's title. server.ts knows which agent that is.
export const peers = { who: (_: { pid?: number; title?: string }): { agent: string; agentKey: string } | undefined => undefined };
const PEER_RE = /<cross-session-message\b([^>]*)>\n?([\s\S]*?)\n?<\/cross-session-message>/;
// Claude Code writes the tag's attributes differently when a message joins the queue and when it leaves it.
const bodyOf = (raw: string) => (raw.match(PEER_RE)?.[2] ?? raw).trim().slice(0, 1000);
function peerMessage(raw: string): { from: string; key?: string; text: string } | null {
  const m = raw.match(PEER_RE);
  if (!m) return null;
  const at = (k: string) => m[1].match(new RegExp(` ${k}="([^"]*)"`))?.[1];
  const title = at('from-name'), pid = Number(at('from')?.match(/\/(\d+)\.sock$/)?.[1]) || undefined;
  const who = peers.who({ pid, title });
  return { from: who?.agent ?? (redact(title ?? '') || 'Another agent'), key: who?.agentKey, text: redact(clip(m[2].trim(), MAX_TEXT)) };
}

function toolTitle(name: string, input: any): { title: string; detail?: string; diff?: { old: string; new: string } } {
  const i = input ?? {};
  switch (name) {
    case 'Bash':
      return { title: i.description || 'Run a command', detail: i.command };
    case 'Read':
      return { title: `Read ${tidy(i.file_path)}` };
    case 'Write':
      return { title: `Write ${tidy(i.file_path)}`, detail: clip(String(i.content ?? ''), 1500) };
    case 'Edit':
      return { title: `Edit ${tidy(i.file_path)}`, diff: { old: clip(String(i.old_string ?? ''), 2000), new: clip(String(i.new_string ?? ''), 2000) } };
    case 'Grep':
    case 'Glob':
      return { title: `${name} ${i.pattern ?? ''}`, detail: i.path ? tidy(i.path) : undefined };
    case 'Agent':
    case 'Task':
      return { title: `Agent: ${i.description ?? ''}`, detail: clip(String(i.prompt ?? ''), 1500) };
    case 'WebFetch':
      return { title: `Fetch ${i.url ?? ''}` };
    case 'WebSearch':
      return { title: `Search: ${i.query ?? ''}` };
    case 'AskUserQuestion':
      return { title: `Asked: ${i.questions?.[0]?.question ?? ''}`, detail: (i.questions ?? []).map((q: any) => `${q.question}\n${(q.options ?? []).map((o: any, k: number) => `  ${k + 1}. ${o.label}`).join('\n')}`).join('\n\n') };
    case 'SendUserFile': {
      const files: string[] = Array.isArray(i.files) ? i.files.map(tidy) : [];
      return { title: `Sent you ${files.length === 1 ? files[0].split('/').pop() : files.length + ' files'}${i.caption ? ': ' + String(i.caption).slice(0, 140) : ''}`, detail: [i.caption, ...files].filter(Boolean).join('\n') };
    }
    case 'PushNotification':
      return { title: `Pinged you: ${String(i.message ?? i.title ?? i.body ?? '').slice(0, 160)}` };
    case 'ExitPlanMode':
      return { title: 'Plan ready for your approval', detail: clip(String(i.plan ?? ''), 4000) };
    case 'SendMessage': {
      const to = String(i.to ?? '').replace(/ \[[0-9a-f]+\]$/, ''), said = String(i.message ?? '').trim();
      const name = peers.who({ title: to, pid: Number(to.match(/\/(\d+)\.sock$/)?.[1]) || undefined })?.agent ?? (/^[a-z]+:\//.test(to) ? 'another agent' : to);
      return said ? { title: `Message to ${name}: ${said.split('\n')[0].slice(0, 160)}`, detail: clip(said, 8000) } : { title: `Asked to hear when ${name} is done` };
    }
    case 'TodoWrite':
      return { title: 'Update the to-do list' };
    default: {
      const short = name.startsWith('mcp__') ? name.split('__').slice(2).join(' ') : name;
      const arg = i.url ?? i.query ?? i.file_path ?? i.filename ?? i.path ?? i.title ?? i.element ?? '';
      const json = JSON.stringify(i);
      return { title: (short.replace(/^browser_/, '').replace(/_/g, ' ') + (arg ? ` ${tidy(String(arg)) || arg}` : '')).trim(), detail: json && json !== '{}' ? clip(json, 1200) : undefined };
    }
  }
}

function resultText(c: any): string {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b?.type === 'text' ? b.text : b?.type === 'image' ? '[image]' : '')).join('\n');
  return '';
}

export class Transcript {
  path: string;
  offset = 0;
  partial = '';
  private dec = new StringDecoder('utf8'); // a character can straddle two reads
  events: Ev[] = [];
  seq = 0;
  meta: Meta = { prs: [], files: [], links: [], touched: {} };

  sidechain: boolean;           // subagent transcripts are all sidechain lines; read them
  pings: { t: string; text: string }[] = []; // PushNotification calls not yet passed on (server drains this)
  private cmd: { t: string; text: string; rec: string } | null = null; // a slash command whose output hasn't come yet
  private primed = false;       // the first read is history: don't ping for it

  constructor(path: string, opts: { sidechain?: boolean } = {}) {
    this.path = path;
    this.sidechain = !!opts.sidechain;
  }

  /** Read whatever was appended since last time. Returns true if anything new arrived. */
  update(): boolean {
    let size: number;
    try { size = statSync(this.path).size; } catch { return false; }
    if (size < this.offset) { this.offset = 0; this.partial = ''; this.dec = new StringDecoder('utf8'); this.cmd = null; this.taken = 0; this.events = []; this.meta = { prs: [], files: [], links: [], touched: {} }; }
    if (size === this.offset) return false;
    const fd = openSync(this.path, 'r');
    try {
      const CHUNK = 1 << 20;
      const buf = Buffer.alloc(CHUNK);
      while (this.offset < size) {
        const n = readSync(fd, buf, 0, Math.min(CHUNK, size - this.offset), this.offset);
        if (n <= 0) break;
        this.offset += n;
        const text = this.partial + this.dec.write(buf.subarray(0, n));
        const lines = text.split('\n');
        this.partial = lines.pop() ?? '';
        for (const l of lines) if (l) this.ingest(l);
      }
    } finally { closeSync(fd); }
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    this.primed = true;
    return true;
  }

  private taken = 0;            // messages the agent has taken from its queue, not yet matched to one
  /** Takes one message off the queue by its text. */
  private unqueue(raw: string): boolean {
    const q = this.meta.queue ?? [], b = bodyOf(raw), i = q.findIndex((x) => x.raw === b);
    if (i >= 0) q.splice(i, 1);
    return i >= 0;
  }
  /** Claude Code's queue lives in its process and empties when the agent is idle. A message older than either was read or is gone, even if the file never said so. */
  settle(startedAt: number, idle: boolean) {
    const since = Math.max(startedAt, idle ? Date.now() - 15_000 : 0);
    if (this.meta.queue?.length) this.meta.queue = this.meta.queue.filter((x) => !(Date.parse(x.t) < since));
  }

  /** Everything read since the last drain, for the archive. eid = the record's uuid + its place in that record. */
  private fresh: { eid: string; ev: any }[] = [];
  protected rec = ''; protected recN = 0;
  drain() { const f = this.fresh; this.fresh = []; return f; }

  protected push(e: any, rec = this.rec) {
    e.n = ++this.seq;
    this.events.push(e as Ev);
    if (!this.sidechain) this.fresh.push({ eid: rec === this.rec ? `${rec}#${this.recN++}` : `${rec}#cmd`, ev: e });
  }

  protected ingest(line: string) {
    let d: any;
    try { d = JSON.parse(line); } catch { return; }
    const t: string = d.timestamp ?? '';
    this.rec = d.uuid ?? `${t}:${this.path.slice(-12)}`; this.recN = 0;
    const m = this.meta;
    switch (d.type) {
      case 'ai-title': if (d.aiTitle) m.title = redact(String(d.aiTitle)); return;
      case 'custom-title': if (d.customTitle) m.title = redact(String(d.customTitle)); return;
      case 'queue-operation': {
        // Messages typed while the agent was busy wait in Claude Code's queue until it reads them.
        const q = (m.queue ??= []);
        const c = typeof d.content === 'string' ? d.content : '';
        if (d.operation === 'enqueue') {
          const p = peerMessage(c);
          if (p) q.push({ t, text: clip(p.text, 4000), mine: true, peer: { from: p.from, key: p.key }, raw: bodyOf(c) });
          else q.push({ t, text: redact(clip(c, 600)), mine: !/^(<(task-notification|system-reminder|local-command)|\[Cross-session )/.test(c.trim()), raw: bodyOf(c) });
        }
        else if (d.operation === 'dequeue') this.taken++; // doesn't say which one: the next record does
        else if (d.operation === 'remove') { if (c) this.unqueue(c); else q.shift(); }
        if (q.length > 20) q.splice(0, q.length - 20);
        return;
      }
      case 'pr-link':
        if (d.prUrl && !m.prs.some((p) => p.url === d.prUrl)) m.prs.push({ url: d.prUrl, number: d.prNumber, repo: d.prRepository });
        return;
      case 'system':
        // Commands Claude Code runs itself (/model, /restart …) are system records in newer versions.
        if (d.subtype === 'local_command' && typeof d.content === 'string' && (!d.isSidechain || this.sidechain)) this.userText(t, d.content);
        return;
      case 'attachment':
        // Read in the middle of a step, another agent's message is an attachment.
        if (d.attachment?.type === 'queued_command' && typeof d.attachment.prompt === 'string' && (!d.isSidechain || this.sidechain)) this.peerText(t, d.attachment.prompt);
        return;
      case 'user':
      case 'assistant':
        break;
      default:
        return;
    }
    if (d.isSidechain && !this.sidechain) return;
    if (d.gitBranch) m.branch = d.gitBranch;
    if (t) m.lastAt = t;
    const msg = d.message ?? {};
    if (this.taken) {
      if (d.type === 'assistant') { m.queue?.splice(0, this.taken); this.taken = 0; } // read, but its record looked different
      else for (const c of typeof msg.content === 'string' ? [msg.content] : (msg.content ?? []).map((b: any) => b?.text)) if (this.taken && c && this.unqueue(c)) this.taken--;
    }
    if (d.type === 'assistant' && msg.model && msg.model !== '<synthetic>') m.model = msg.model;

    if (d.isCompactSummary) {
      this.push({ t, kind: 'compact', text: 'Context was compacted here. Earlier conversation was summarized.' });
      m.lastKind = 'compact';
      m.compactedAt = t;
      return;
    }
    if (d.isMeta || d.type === 'assistant') this.flushCmd();
    if (d.isMeta) {
      if (d.origin?.kind === 'peer') this.peerText(t, typeof msg.content === 'string' ? msg.content : resultText(msg.content));
      return;
    }

    const content = msg.content;
    if (d.type === 'user') {
      if (typeof content === 'string') this.userText(t, content);
      else if (Array.isArray(content)) {
        for (const b of content) {
          if (b?.type === 'text') this.userText(t, b.text ?? '');
          else if (b?.type === 'tool_result') {
            const txt = redact(clip(resultText(b.content), MAX_RESULT));
            this.push({ t, kind: 'result', id: b.tool_use_id, text: txt, error: !!b.is_error });
            if (m.pending?.id === b.tool_use_id) delete m.pending;
            m.lastKind = 'result';
          }
        }
      }
      return;
    }
    // assistant
    if (!Array.isArray(content)) return;
    for (const b of content) {
      if (b?.type === 'text' && b.text?.trim()) {
        this.said(t, b.text);
      } else if (b?.type === 'tool_use') {
        const name = String(b.name ?? 'tool');
        const tt = toolTitle(name, b.input);
        const ev: any = { t, kind: 'tool', id: b.id, name, title: redact(tt.title) };
        if (tt.detail) ev.detail = redact(String(tt.detail));
        if (tt.diff) ev.diff = { old: redact(tt.diff.old), new: redact(tt.diff.new) };
        if (name === 'SendUserFile' && Array.isArray(b.input?.files)) {
          ev.files = b.input.files.map((f: unknown) => String(f)).slice(0, 20);
          ev.caption = b.input.caption ? redact(String(b.input.caption).slice(0, 2000)) : undefined;
          m.sent = [...new Set([...(m.sent ?? []), ...ev.files])].slice(-200);
        }
        if (name === 'PushNotification' && this.primed) this.pings.push({ t, text: redact(String(b.input?.message ?? b.input?.title ?? '').slice(0, 300)) });
        this.push(ev);
        m.lastKind = 'tool';
        m.nowDoing = ev.title;
        this.touch(b.input);
        if (name === 'AskUserQuestion' && Array.isArray(b.input?.questions)) {
          m.pending = { id: b.id, name, input: { questions: b.input.questions.slice(0, 6).map((q: any) => ({
            question: redact(String(q.question ?? '')), header: q.header ? redact(String(q.header)) : undefined, multiSelect: !!q.multiSelect,
            options: (q.options ?? []).slice(0, 8).map((o: any) => ({ label: redact(String(o.label ?? '')), description: o.description ? redact(String(o.description)) : undefined })),
          })) } };
        }
        if (name === 'ExitPlanMode') m.pending = { id: b.id, name, input: { plan: redact(clip(String(b.input?.plan ?? ''), 40000)) } };
        if ((name === 'Edit' || name === 'Write') && b.input?.file_path) {
          const f = tidy(b.input.file_path);
          m.files = [f, ...m.files.filter((x) => x !== f)].slice(0, 40);
        }
        if (Array.isArray(b.input?.todos)) {
          m.todos = b.input.todos.map((x: any) => ({ text: redact(String(x.content ?? x.subject ?? x.activeForm ?? '')), status: String(x.status ?? 'pending') }));
        }
      }
    }
    if (m.links.length > 60) m.links.splice(0, m.links.length - 60);
  }

  /** The agent's own words. */
  protected said(t: string, text: string) {
    const m = this.meta, txt = redact(clip(text, MAX_TEXT));
    this.push({ t, kind: 'assistant', text: txt });
    m.lastText = txt.slice(0, 400);
    if (txt.length <= 900) m.lastTail = txt;
    else { const cut = txt.slice(-900); const nl = cut.indexOf('\n'); m.lastTail = nl >= 0 && nl < 400 ? cut.slice(nl + 1) : '…' + cut; }
    for (const u of txt.match(URL_RE) ?? []) if (!m.links.includes(u)) m.links.push(u);
    m.lastKind = 'assistant';
  }

  // Which project folders does this tool call point at? Paths under ~/claude projects in any field.
  protected touch(input: any) {
    const s = JSON.stringify(input ?? {});
    const re = /(?:~|\$HOME|\/Users\/[^/"\\]+)\/claude projects\/([A-Za-z0-9._-]+)/g;
    const seen = new Set<string>();
    for (const m of s.matchAll(re)) {
      const dir = projectDirOf('~/claude projects/' + m[1]);
      if (!dir || seen.has(dir)) continue;
      seen.add(dir);
      const cur = this.meta.touched[dir] ?? { n: 0, last: 0 };
      this.meta.touched[dir] = { n: cur.n + 1, last: this.seq };
    }
  }

  private peerText(t: string, raw: string) {
    const p = peerMessage(raw);
    if (p) { this.push({ t, kind: 'peer', ...p }); this.meta.lastKind = 'user'; }
  }

  protected userText(t: string, raw: string) {
    const text = raw.replace(/<pasted_content[^>]*>\n?([\s\S]*?)\n?<\/pasted_content[^>]*>/g, '$1').trim();
    if (!text) return;
    const cmd = text.match(/<command-name>([^<]+)<\/command-name>/);
    if (cmd) { this.flushCmd(); this.cmd = { t, text: cmd[1], rec: this.rec + ':' }; return; }
    const out = text.match(/^<local-command-(?:stdout|stderr)>([\s\S]*?)<\/local-command-(?:stdout|stderr)>/);
    if (out) { this.flushCmd(out[1]); return; }
    this.flushCmd();
    if (/^<(local-command|system-reminder|bash-|task-notification)/.test(text)) return;
    if (text.startsWith('[Request interrupted')) { this.push({ t, kind: 'command', text: 'interrupted' }); return; }
    this.push({ t, kind: 'user', text: redact(clip(text, MAX_TEXT)) });
    this.meta.lastKind = 'user';
    this.meta.lastUser = redact(text.slice(0, 240));
    this.meta.lastUserAt = t;
  }

  /** Show the last slash command, with what Claude Code answered (that answer is often the only sign it was refused). */
  private flushCmd(out?: string) {
    const c = this.cmd; this.cmd = null;
    const said = (out ?? '').replace(/\x1b\[[0-9;:?]*[A-Za-z]/g, '').trim();
    if (!c || /^Kept model as /.test(said)) return; // opened and closed the model menu: nothing happened
    this.push({ t: c.t, kind: 'command', text: c.text, ...(said ? { out: redact(clip(said, 4000)) } : {}) }, c.rec);
  }

  before(n: number, limit = 400): Ev[] {
    const i = this.events.findIndex((e) => e.n >= n);
    const end = i < 0 ? this.events.length : i;
    return this.events.slice(Math.max(0, end - limit), end);
  }

  since(n: number, limit = 600): Ev[] {
    if (n <= 0) return this.events.slice(-limit);
    const i = this.events.findIndex((e) => e.n > n);
    return i < 0 ? [] : this.events.slice(i, i + 2000);
  }
}
