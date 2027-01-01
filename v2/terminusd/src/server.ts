// terminusd: the host side of Terminus 2. Reads sessions, transcripts, repos and screens; types into
// tmux panes only through actions.ts. Binds loopback only. On the Mini it's mounted on the tailnet at
// :7840/terminus (doctrine §9c).

import { execFile } from 'node:child_process';
import * as relic from './relic.ts';
import * as contribute from './contribute.ts';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import * as archive from './archive.ts';
import { asides, askAside } from './aside.ts';
import { backfill, canResume, chatKeyOf, checkWaking, engineOf, follow, offlineChats, offlineRow, waking } from './chats.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostname } from 'node:os';
import { listPanes, listClaude, installedVersion, type ClaudeSession, type Pane, type Restarting } from './scan.ts';
import { Transcript, peers } from './transcript.ts';
import { CodexTranscript, openTranscript } from './codex-transcript.ts';
import * as codex from './codex.ts';
import { redact } from './redact.ts';
import { listProjects, browse } from './projects.ts';
import { repoInfo, readDoc, projectDirOf, providerStatus, refreshProviderStatus, PROJECTS } from './repo.ts';
import { readFileSync as readF, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';

// Focus: the project Allison has a chat pointed at. Keyed by the chat (the tmux session, which
// outlives /clear and restarts), not the Claude Code session id, because to her "the Renner chat" is
// one ongoing relationship whose project changes. Auto follows the repo the agent's tools touched
// last; sending from Terminus locks it to what she was looking at, and she can change it any time.
// The agent is told the locked focus on every prompt: Claude Code by its UserPromptSubmit hook
// (POST /api/focus), Codex by a note put ahead of each message sent from here (actCodex).
const STATE_FILE = process.env.TERMINUS_STATE ?? join(homedir(), '.config', 'terminus', 'state.json');
interface Focus { dir: string; at: string; by: string }
let store: { pins: Record<string, string>; focus: Record<string, Focus>; told: Record<string, string> } = { pins: {}, focus: {}, told: {} };
try { store = { pins: {}, focus: {}, told: {}, ...JSON.parse(readF(STATE_FILE, 'utf8')) }; } catch { /* first run */ }
const saveState = () => { try { mkdirSync(dirname(STATE_FILE), { recursive: true }); writeFileSync(STATE_FILE, JSON.stringify(store, null, 2)); } catch (e) { console.error('state not saved', e); } };
const chatKey = (s: ClaudeSession) => (s.tmuxSession ? `tmux:${s.tmuxSession}` : `sid:${s.id}`);

/** The repo this chat is about: the locked focus, else the folder its tools touched last (home repo only as a fallback). */
function repoChoice(s: ClaudeSession): { dir?: string; pinned: boolean; candidates: string[]; source: 'focus' | 'touched' | 'home' | 'none'; since?: string; by?: string } {
  const t = transcripts.get(s.id);
  const touched = Object.entries(t?.meta.touched ?? {}).sort((a, b) => b[1].last - a[1].last);
  const home = projectDirOf(s.cwd.replace(/^~/, homedir()));
  const candidates = touched.map(([d]) => d).filter((d) => existsSync(d)).slice(0, 6);
  const key = chatKey(s);
  if (!store.focus[key] && store.pins[s.id]) { store.focus[key] = { dir: store.pins[s.id], at: new Date().toISOString(), by: 'pin' }; delete store.pins[s.id]; saveState(); }
  const f = store.focus[key];
  if (home && !candidates.includes(home)) candidates.push(home);
  if (f && existsSync(f.dir)) return { dir: f.dir, pinned: true, candidates, source: 'focus', since: f.at, by: f.by };
  // Crew agents live in Matilda/agent-*, so their home repo is only a fallback. Anyone else's folder is their repo.
  const crewHome = /\/agent-[a-z0-9]+(\/|$)/.test(s.cwd);
  const recent = touched.filter(([d]) => (!crewHome || d !== home) && existsSync(d));
  if (!crewHome && home && existsSync(home) && !touched.some(([d]) => d === home)) recent.push([home, { n: 0, last: 0 }]);
  const dir = recent[0]?.[0] ?? home ?? undefined;
  return { dir, pinned: false, candidates, source: recent[0] ? 'touched' : dir ? 'home' : 'none' };
}

/** Lock (dir) or release (null) a chat's focus. */
function setFocus(s: ClaudeSession, dir: string | null, by: string) {
  const key = chatKey(s);
  const was = repoChoice(s).dir;
  if (dir) store.focus[key] = { dir, at: new Date().toISOString(), by }; else delete store.focus[key];
  saveState();
  console.log(`${new Date().toISOString()} focus ${s.agent} (${key}) ${base(was) ?? '-'} -> ${dir ? base(dir) : '(auto)'} by ${by}`);
  broadcast('focus', { sid: s.id });
}

/** "terminus-2" or "terminus" (the pad key) → a folder under the projects dir. Exact folder name wins. */
async function projectNamed(q: string): Promise<string | null> {
  const want = q.trim().toLowerCase();
  if (!want) return null;
  const rows = (await listProjects()).filter((r) => r.git);
  const key = (n: string) => n.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '');
  const hit = rows.find((r) => r.name.toLowerCase() === want) ?? rows.find((r) => !r.worktree && key(r.name) === key(want));
  return hit?.dir ?? null;
}

// The file Allison has open beside a chat (the document pane heartbeats every minute while it's open).
const viewing = new Map<string, { dir: string; path: string; editing: boolean; saved?: string; board?: relic.Board; selected?: string[]; at: number }>();
// What each chat's agent was last told about its board, to say what changed since. Told in full again when
// the board changed, or when the agent may have forgotten (a new session, or its context was compacted).
const boardTold = new Map<string, { seen: Seen; sid: string; compactedAt?: string }>();
async function boardOutline(s: ClaudeSession, b: relic.Board, selected?: string[]): Promise<string> {
  try {
    const { seq, objects } = await relic.contents(b.id);
    const key = chatKey(s), told = boardTold.get(key), compactedAt = transcripts.get(s.id)?.meta.compactedAt;
    const knows = !!told && told.sid === s.id && told.compactedAt === compactedAt && told.seen.board === b.id;
    const r = outline(b, seq, objects, { agent: s.agent, selected, seen: knows ? told.seen : undefined, full: !knows, docs: relic.RELIC_DOCS });
    boardTold.set(key, { seen: r.seen, sid: s.id, compactedAt });
    return r.text;
  } catch { return relic.boardNote(b, s.agent); }
}
async function viewingNote(s: ClaudeSession): Promise<string> {
  const w = viewing.get(chatKey(s));
  if (!w || Date.now() - w.at > 3 * 60000) return '';
  if (w.board) return boardOutline(s, w.board, w.selected);
  const where = `${w.dir.replace(homedir(), '~')}/${w.path}`;
  return `Terminus document pane: Allison has ${where} open beside this chat${w.editing ? ', in edit mode' : ''}${w.saved ? ` (she last saved her own edits at ${w.saved})` : ''}. "This doc" or "the file" means it. If you change the file she sees your edit live; re-read it before editing, since she may have changed it.`;
}

/** What the agent is told with each prompt: the locked focus (nothing on Auto), any open document, and the device she sent it from. */
async function focusNote(s: ClaudeSession, device = ''): Promise<string> {
  const f = lockNote(s);
  const v = await viewingNote(s);
  const net = s.engine === 'codex' && v && viewing.get(chatKey(s))?.board ? "Your sandbox may block the network. If a call to the board's address fails, ask to run that command outside the sandbox." : '';
  return [f, v, net, device].filter(Boolean).join('\n');
}
function lockNote(s: ClaudeSession): string {
  const c = repoChoice(s);
  const key = chatKey(s);
  if (!c.pinned || !c.dir) { if (store.told[key]) { delete store.told[key]; saveState(); } return ''; }
  const info = repoInfo(c.dir);
  const name = base(c.dir)!;
  const proj = info?.project ?? name.toLowerCase();
  const prev = store.told[key];
  const lines: string[] = [];
  const cx = s.engine === 'codex', pad = cx ? `terminus-pad -C "${c.dir}"` : 'terminus-pad'; // Codex's sandbox can't ask us which project it is
  if (prev && prev !== c.dir) lines.push(`Terminus focus changed: Allison moved this chat from "${base(prev)}" to "${name}". Re-orient: read ${name}'s ${cx ? 'AGENTS.md or CLAUDE.md' : 'CLAUDE.md'} if you haven't this session.`);
  lines.push(`Terminus focus: Allison has this chat locked to the project "${name}" (${c.dir.replace(homedir(), '~')}${info?.worktreeOf ? `, a worktree of ${info.worktreeOf}` : ''}${info?.branch ? `, branch ${info.branch}` : ''}). When she says "the project", "this repo" or "here", she means ${name}, even if you're reading files elsewhere. Her message wins if it names another project. Scratchpad: ~/.terminus/projects/${proj}/ (run ${cx ? pad + ' to read her notes' : pad}).`);
  if (validProject(proj)) {
    try {
      const h = hopperCounts(proj);
      if (h.queued + h.doing + h.suggested) lines.push(`Terminus hopper: ${h.queued} queued${h.doing ? `, ${h.doing} in progress` : ''}${h.suggested ? `, ${h.suggested} suggested` : ''}${h.selected ? `, ${h.selected} selected by Allison` : ''}. "The hopper" means this queue. \`${pad} hopper\` lists it; \`${pad} hopper next 3\` or \`selected\` prints the prompts as one brief (add --start when you begin); \`${pad} hopper done <ids>\` archives them when finished. Work items only when she asks.${cx ? ' The hopper commands talk to Terminus on this machine: if one fails in your sandbox, ask to run it outside.' : ''}`);
    } catch { /* no hopper */ }
  }
  if (prev !== c.dir) { store.told[key] = c.dir; saveState(); }
  return lines.join('\n');
}
const base = (d?: string) => (d ? d.split('/').pop() : undefined);
import { check } from './access.ts';
import { wake, restartSession, readModels, sendText, sendKey, sendRaw, promptLines, listAgents, launch, withPane, setMode, setModel, setEffort, knownModels, EFFORTS, answerForm, answerWithText, rewindOpen, rewindChoose, rewindCancel, resume, endSession } from './actions.ts';
import { chrome, screenHtml } from './screen.ts';
import { outline, type Seen } from './outline.ts';
import { readStatus, type Status } from './status.ts';
import { commandsFor, filesFor } from './slash.ts';
import { prs, refreshPRs, cardAsks, asksSomething } from './factory.ts';
import { ingest, eventsOf, facts, forget, subscribe, broadcast, feedStats } from './events.ts';
import { subagentsOf, subagentEvents } from './subagents.ts';
import { saveUpload, readUpload, MAX_UPLOAD } from './uploads.ts';
import { pastConversations } from './history.ts';
import { getPrefs, setPrefs } from './prefs.ts';
import { portrait, portraitKeys } from './portraits.ts';
import { readFile, saveFile } from './files.ts';
import { validProject, getPad, saveNotes, promptOp } from './pad.ts';
import { getHopper, hopperOp, hopperText, hopperCounts } from './hopper.ts';
import { isShell, shellGet, shellPost } from './shell.ts';
import * as alerts from './alerts.ts';
import { deviceLine, remember, take } from './sentfrom.ts';
import * as phoneapp from './phoneapp.ts';

const PORT = Number(process.env.TERMINUS_PORT ?? 7870);
const BIND = '127.0.0.1';
const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const HOST = (process.env.TERMINUS_HOST_NAME ?? hostname()).split('.')[0];

let sessions: ClaudeSession[] = [];
let installed: string | undefined;
let claudeUpdate: { running: boolean; at?: number; ok?: boolean; text?: string } = { running: false };
let otherPanes: Pane[] = [];
let scannedAt = '';
let lastSig = '';
let scanSoon: ReturnType<typeof setTimeout> | null = null;
/** A hook said something happened: look now (coalesced), then tell the apps. */
function rescanSoon(note: unknown) {
  if (scanSoon) clearTimeout(scanSoon);
  scanSoon = setTimeout(() => { scanSoon = null; scan(); broadcast('hook', note); }, 60);
}
const transcripts = new Map<string, Transcript>();
peers.who = ({ pid, title }) => {
  const s = sessions.find((x) => x.pid === pid) ?? sessions.find((x) => title && (x.name === title || x.agent === title));
  if (s) return s;
  const c = pid ? archive.allChats().find((x) => x.pid === pid) : undefined; // it has ended since
  return c && { agent: c.agent, agentKey: c.agent_key };
};

/** What Terminus can't do to a Codex chat (yet): restart, end, resume, rewind, side questions, modes. */
const NOT_CODEX = (agent: string) => `${agent} runs on Codex, and Terminus can't do that with Codex chats yet. Use its terminal.`;
const choiceOf = (s: ClaudeSession) => (s.engine === 'codex' && s.waiting ? codex.codexChoice(s.id) : undefined);
/** What the app can do to a Codex session. Each one is Codex's own request; only the Terminal's keys go to the pane. */
async function actCodex(s: ClaudeSession, what: string, body: any, log: (s: string) => void, device: string): Promise<object> {
  const to = `${s.agent} (${s.tmuxSession}, codex)`, t = codexT(s.id);
  if (what === 'keys') {
    if (!s.paneId) throw new Error('its terminal is closed');
    await withPane(s.paneId, () => sendRaw(s.paneId!, body.keys));
    log(`keys x${Array.isArray(body.keys) ? body.keys.length : 0} -> ${to}`);
    return {};
  }
  if (!['send', 'key', 'answer', 'model', 'effort'].includes(what) || (what === 'key' && body.key !== 'Escape')) throw Object.assign(new Error(NOT_CODEX(s.agent)), { code: 'not-codex' });
  if (!codex.codexReach(s.id)) throw Object.assign(new Error(`Terminus can't reach ${s.agent} through Codex's service. Type to it in its terminal.`), { code: 'view-only' });
  if (what === 'send') {
    const text = String(body.text ?? '').replace(/\r\n?/g, '\n');
    if (!text.trim()) throw new Error('empty message');
    const fc = repoChoice(s);
    if (!fc.pinned && fc.source === 'touched' && fc.dir) setFocus(s, fc.dir, 'send'); // as for Claude Code, below
    const r = await codex.codexSend(s.id, text, () => focusNote(s, device));
    log(`send ${to} ${text.length} chars${r.added ? ' (added to its job)' : ''}`);
    return r;
  }
  if (what === 'key') { transcriptFor(s); await codex.codexStop(s.id, t?.codex.turn); log(`stop -> ${to}`); return {}; }
  if (what === 'answer') { const l = await codex.codexAnswer(s.id, String(body.id ?? ''), Number(body.option)); log(`answer "${l.slice(0, 24)}" -> ${to}`); return {}; }
  codex.codexPick(s.id, t, what === 'model' ? { model: String(body.model ?? '') } : { effort: String(body.effort ?? '') });
  log(`${what} ${body.model ?? body.effort} (next message) -> ${to}`);
  return {};
}
const codexT = (id: string) => { const t = transcripts.get(id); return t instanceof CodexTranscript ? t : undefined; };
const statusOf = (s: ClaudeSession): Status | null => {
  if (s.engine !== 'codex') return readStatus(s.id);
  const st = codex.codexStatus(codexT(s.id));
  return st && { ...st, next: codex.codexNext(s.id) };
};
const promptOf = (s: ClaudeSession): string[] => (s.engine === 'codex' ? codex.codexPrompt(s.paneId!) : promptLines(s.paneId!)).map(redact);
codex.host.changed = (id) => rescanSoon({ sid: id, event: 'codex' });

function transcriptFor(s: ClaudeSession): Transcript | undefined {
  if (!s.transcript) return undefined;
  let t = transcripts.get(s.id);
  if (!t || t.path !== s.transcript) { t = openTranscript(s.transcript); transcripts.set(s.id, t); }
  t.update();
  t.settle(s.startedAt ?? 0, s.status === 'idle' && !s.waiting && !s.menu);
  return t;
}

// Sessions being restarted (actions.ts restartSession). While Claude Code is down there's no process to
// find, so the old session stays listed, marked, until a new one reports in on the same pane.
const RESTART_MS = 5 * 60_000; // an update can be a 300 MB download
const restarts = new Map<string, { s: ClaudeSession; at: number; r: Restarting }>();
function withRestarts(found: ClaudeSession[], panes: Pane[]): ClaudeSession[] {
  for (const [id, x] of restarts) {
    const back = found.find((s) => s.paneId === x.s.paneId && s.pid !== x.s.pid);
    if (back) { restarts.delete(id); console.log(`${new Date().toISOString()} restarted ${back.agent} (${back.tmuxSession}): ${x.s.version} -> ${back.version}`); continue; }
    if (!panes.some((p) => p.paneId === x.s.paneId)) { restarts.delete(id); continue; }
    if (x.r.step !== 'failed' && Date.now() - x.at > RESTART_MS) x.r = { step: 'failed', error: "Claude Code hasn't come back. Check the Terminal." };
    const live = found.find((s) => s.id === id);
    if (Date.now() - x.at > 3 * RESTART_MS) { restarts.delete(id); continue; } // given up on
    if (live && x.r.step === 'failed') { restarts.delete(id); continue; } // it never quit: nothing to stand in for
    if (live) live.restarting = x.r;
    else found.push({ ...x.s, status: 'idle', waiting: false, menu: false, restarting: x.r });
  }
  return found;
}

function scan() {
  try {
    const panes = listPanes();
    installed = installedVersion();
    sessions = [...withRestarts(listClaude(panes), panes), ...codex.listCodex(panes, codexT)];
    const claudePanes = new Set(sessions.map((s) => s.paneId).filter(Boolean));
    otherPanes = panes.filter((p) => !claudePanes.has(p.paneId) && !isShell(p.session)); // her own shells have the Terminal pane
    for (const s of sessions) {
      const t = transcriptFor(s);
      // An agent pinged her on purpose (PushNotification): pass it to the apps for a notification.
      while (t?.pings.length) { const p = t.pings.shift()!; broadcast('ping', { sid: s.id, agent: s.agent, text: p.text }); pinged.set(s.id, { at: Date.parse(p.t) || Date.now(), text: p.text }); }
    }
    follow(sessions, (s) => transcripts.get(s.id), (s) => {
      const m = transcripts.get(s.id)?.meta;
      const st = statusOf(s);
      return { engine: s.engine, title: s.engine ? codex.codexTitle(s.id) : m?.title, lastText: m?.lastText, lastAt: m?.lastAt, model: m?.model, branch: m?.branch, prs: m?.prs ?? [], repo: base(repoChoice(s).dir), effort: st?.effort, modelId: st?.modelId };
    });
    checkWaking(RESTART_MS);
    alerts.look(sessions.flatMap((s) => openAsk(s) ?? []));
    for (const id of transcripts.keys()) if (!sessions.some((s) => s.id === id)) transcripts.delete(id);
    forget(new Set(sessions.map((s) => s.id)));
    scannedAt = new Date().toISOString();
    // Tell open apps when anything visible changed, hooks or not.
    const sig = sessions.map((s) => `${s.id}:${state(s)}:${s.restarting?.step ?? ''}:${transcripts.get(s.id)?.seq ?? 0}`).join('|');
    if (sig !== lastSig) { lastSig = sig; broadcast('state', { at: scannedAt }); }
  } catch (e) {
    console.error('scan failed', e);
  }
}

// ── Alerts on her phone (alerts.ts) ──────────────────────────────────────────────
const pinged = new Map<string, { at: number; text: string }>();
/** What this chat needs from her right now, if anything. */
function openAsk(s: ClaudeSession): alerts.Ask | null {
  if (s.restarting) return null;
  const t = transcripts.get(s.id), m = t?.meta, at = Date.parse(m?.lastAt ?? '') || Date.now();
  if (s.waiting) {
    if (!s.paneId) return null;
    try {
      if (s.engine) { const c = codex.codexChoice(s.id); return c ? alerts.fromCodex(s, at, c) : null; }
      const p = m?.pending;
      if (p?.name === 'AskUserQuestion') return alerts.fromQuestions(s, at, p);
      if (p?.name === 'ExitPlanMode') return alerts.fromPlan(s, at, p, promptOf(s));
      return alerts.fromScreen(s, at, promptOf(s));
    } catch { return null; } // the pane is gone
  }
  if (state(s) !== 'idle' || (!s.paneId && !s.engine)) return null;
  const ping = pinged.get(s.id);
  if (ping && Date.now() - ping.at < 15 * 60_000 && !(Date.parse(m?.lastUserAt ?? '') > ping.at)) return alerts.fromPing(s, ping.at, ping.text);
  if (m?.lastKind !== 'assistant' || !asksSomething(m.lastTail)) return null;
  const said: any = archive.latest(chatKeyOf(s), 40).findLast((e: any) => e.kind === 'assistant');
  return said ? alerts.fromWords(s, Date.parse(said.t) || at, said.text) : null;
}
Object.assign(alerts.host, {
  log: (x: string) => console.log(`${new Date().toISOString()} ${x}`),
  ask: (sid: string) => { const s = sessions.find((x) => x.id === sid); if (s) transcriptFor(s); return s ? openAsk(s) : null; },
  // In through the same door as a tap in Terminus, with all of its checks.
  answer: async (a: alerts.Ask, w: { option?: string; text?: string }, from: string) => {
    const s = sessions.find((x) => x.id === a.sid)!, n = Number(w.option);
    const [what, body]: [string, object] =
      a.kind === 'question' ? ['answer', { id: a.key, answers: [w.text ? { picks: [], other: w.text } : { picks: [n] }] }]
      : a.kind === 'plan' ? ['answer', w.text ? { id: a.key, option: alerts.planTextOption(promptOf(s)), text: w.text } : { id: a.key, option: n }]
      : a.kind === 'prompt' ? (s.engine ? ['answer', { id: choiceOf(s)?.id, option: n }] : ['key', { key: String(n) }])
      : ['send', { text: w.text ?? a.options.find((o) => o.n === w.option)!.label }];
    const r = await fetch(`http://${BIND}:${PORT}/api/session/${a.sid}/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Terminus': '1', 'X-Terminus-From': from }, body: JSON.stringify(body) });
    if (!r.ok) throw Object.assign(new Error(((await r.json().catch(() => ({}))) as any).error ?? 'It did not go through.'), { code: 'failed' });
  },
});

/** A session's transcript, read up to now and copied into its chat's archive. */
function synced(s: ClaudeSession): Transcript | undefined {
  const t = transcriptFor(s);
  if (t) archive.store(chatKeyOf(s), s.id, t.drain());
  return t;
}
function offlineLists() {
  const all = offlineChats();
  return { open: all.filter((c) => !c.closed), closed: all.filter((c) => c.closed) };
}
/** An offline chat as a session, so focus and the repo panel work on it. */
const asSession = (c: archive.Chat): ClaudeSession => ({ id: c.sid!, pid: 0, tmuxSession: c.tmux ?? undefined, cwd: c.cwd, status: 'offline', agent: c.agent, agentKey: c.agent_key, group: c.grp, waiting: false, engine: engineOf(c) === 'codex' ? 'codex' : undefined });

function state(s: ClaudeSession, t?: Transcript): string {
  if (s.restarting) return 'idle';
  if (s.waiting) return 'waiting';
  if (s.status === 'busy') return 'working';
  return 'idle';
}

function summary(s: ClaudeSession) {
  const t = transcripts.get(s.id);
  const m = t?.meta;
  return {
    id: s.id, engine: s.engine, canType: s.engine ? codex.codexReach(s.id) : undefined, chat: chatKeyOf(s), agent: s.agent, agentKey: s.agentKey, group: s.group, cwd: s.cwd,
    tmux: s.tmuxSession, pane: s.paneId, pid: s.pid, version: s.version, startedAt: s.startedAt,
    state: state(s, t), status: s.status, restarting: s.restarting,
    update: !s.engine && installed && s.version && installed !== s.version ? installed : undefined,
    title: s.engine ? codex.codexTitle(s.id) : m?.title, branch: m?.branch, nowDoing: m?.nowDoing, lastAt: m?.lastAt, lastKind: m?.lastKind,
    prs: m?.prs ?? [], model: m?.model, lastText: m?.lastText,
    ...(({ dir, pinned }) => ({ repo: base(dir), focusLocked: pinned }))(repoChoice(s)),
    ctx: statusOf(s)?.ctx?.pct,
    subagents: s.engine ? [] : subagentsOf(s.transcript).map(({ result, ...x }) => x),
    notice: facts.get(s.id)?.notice,
    bg: facts.get(s.id)?.bg?.list,
  };
}

function send(res: ServerResponse, code: number, body: string | Buffer, type = 'application/json; charset=utf-8') {
  const h: Record<string, string> = { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
  // Away from the house every byte counts: a chat is about a quarter of its size compressed.
  if (body.length > 1200 && /^text|json/.test(type) && /\bgzip\b/.test(String(res.req.headers['accept-encoding'] ?? ''))) { body = gzipSync(body, { level: 5 }); h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding'; }
  res.writeHead(code, h);
  res.end(body);
}
const json = (res: ServerResponse, obj: unknown, code = 200) => send(res, code, JSON.stringify(obj));

const STATIC: Record<string, string> = {
  '/': 'index.html', '/index.html': 'index.html',
  '/app.js': 'app.js', '/composer.js': 'composer.js', '/aside.js': 'aside.js', '/cache.js': 'cache.js', '/board.js': 'board.js', '/factory.js': 'factory.js', '/forms.js': 'forms.js', '/pad.js': 'pad.js', '/docpane.js': 'docpane.js', '/hopper.js': 'hopper.js', '/resize.js': 'resize.js', '/shell.js': 'shell.js', '/phone.js': 'phone.js', '/ios.js': 'ios.js', '/phone.css': 'phone.css',
  '/vendor/xterm.js': 'vendor/xterm.js', '/vendor/xterm.css': 'vendor/xterm.css', '/vendor/addon-fit.js': 'vendor/addon-fit.js', '/vendor/addon-web-links.js': 'vendor/addon-web-links.js', '/vendor/addon-unicode-graphemes.js': 'vendor/addon-unicode-graphemes.js',
  '/act.js': 'act.js', '/app.css': 'app.css', '/skins.css': 'skins.css', '/orbital.css': 'orbital.css', '/boot.js': 'boot.js',
  '/fonts/geist.woff2': 'fonts/geist.woff2', '/fonts/geist-mono.woff2': 'fonts/geist-mono.woff2',
  ...Object.fromEntries(['figtree-var', 'inter-var', 'jetbrains-mono-400', 'jetbrains-mono-700', 'courier-prime-700'].map((f) => [`/fonts/${f}.woff2`, `fonts/${f}.woff2`])),
};
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', woff2: 'font/woff2' };

function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x');
  // Tailscale strips the /terminus route prefix; a local visit may not. Accept both.
  let path = url.pathname.replace(/^\/terminus(?=\/|$)/, '') || '/';

  const who = check(req);
  if (!who.ok) {
    req.resume();
    console.log(`${new Date().toISOString()} refused ${who.who} ${req.method} ${path}`);
    req.on('end', () => send(res, 403, 'This device is not allowed to view Terminus.', 'text/plain; charset=utf-8'));
    return;
  }

  if (req.method === 'POST') return handlePost(req, res, path, who.who);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    req.resume();
    req.on('end', () => send(res, 405, '{"error":"method not allowed"}'));
    return;
  }

  if (STATIC[path]) {
    const f = STATIC[path];
    try {
      // Always checked with the host, but sent only when it changed. A reload still gets the newest UI.
      const buf = readFileSync(join(WEB, f)), tag = `"${createHash('sha1').update(buf).digest('hex').slice(0, 16)}"`;
      const gz = buf.length > 1200 && !f.endsWith('.woff2') && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));
      const h: Record<string, string> = { 'Content-Type': TYPES[f.split('.').pop()!], 'Cache-Control': 'no-cache', ETag: tag, Vary: 'Accept-Encoding', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (req.headers['if-none-match'] === tag) { res.writeHead(304, h); return res.end(); }
      if (gz) h['Content-Encoding'] = 'gzip';
      res.writeHead(200, h);
      return res.end(gz ? gzipSync(buf, { level: 6 }) : buf);
    }
    catch { return send(res, 404, 'not found', 'text/plain'); }
  }

  const pm = path.match(/^\/portrait\/([a-z][a-z0-9-]{0,30})\.jpg$/);
  if (pm) {
    const b = portrait(pm[1]);
    if (!b) return send(res, 404, 'not found', 'text/plain');
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    return res.end(b);
  }
  if (path === '/api/relic/boards' && req.method === 'GET') {
    return void relic.boards().then((boards) => json(res, { boards }), (e) => json(res, { error: e.message }, 502));
  }
  if (path === '/api/relic/contribute') return json(res, contribute.status(url.searchParams.get('board') ?? ''));
  if (path === '/api/host') {
    return json(res, {
      host: HOST, scannedAt, providers: providerStatus, portraits: portraitKeys(),
      sessions: sessions.map((s) => {
        const x: any = { ...summary(s), seq: archive.span(chatKeyOf(s)).last };
        if (s.waiting && s.paneId) { try { x.choice = choiceOf(s); x.prompt = promptOf(s); } catch { /* gone */ } }
        return x;
      }),
      ...(({ open, closed }) => ({ offline: open.map((c) => ({ ...c, seq: archive.span(c.chat).last })), closed }))(offlineLists()),
      claude: { installed, ...claudeUpdate },
      panes: otherPanes.map((p) => ({ session: p.session, window: p.window, windowName: p.windowName, command: p.command, path: p.path, attached: p.attached })),
    });
  }

  const m = path.match(/^\/api\/session\/([0-9a-f-]{36})$/);
  if (m) {
    const s = sessions.find((x) => x.id === m[1]);
    // The chat outlives its sessions: an ended session's id still opens its chat.
    const key = s ? chatKeyOf(s) : archive.chatOfSession(m[1]);
    if (!key) return json(res, { error: 'no such session' }, 404);
    const since = Number(url.searchParams.get('since') ?? 0) || 0;
    const before = Number(url.searchParams.get('before') ?? 0) || 0;
    if (before) return json(res, { events: archive.before(key, before), first: archive.span(key).first });
    const t = s ? synced(s) : undefined;
    const { first, last } = archive.span(key);
    const events = since > 0 ? archive.since(key, since) : archive.latest(key);
    // behind: more is waiting than fits in one reply, so ask again.
    const scroll = { chat: key, epoch: archive.EPOCH, first, seq: last, events, behind: events.length > 0 && events[events.length - 1].n < last };
    const lite = url.searchParams.has('lite'); // just the words, for a device's copy
    if (!s) {
      const now = sessions.find((x) => chatKeyOf(x) === key);
      if (now) return json(res, { moved: now.id }); // restarted or /clear: same chat, new session id
      if (lite) return json(res, scroll);
      const c = archive.getChat(key)!;
      const choice = repoChoice(asSession(c));
      const info = choice.dir ? repoInfo(choice.dir) : null;
      return json(res, { session: offlineRow(c), ...scroll, repo: info ? { ...info, pinned: choice.pinned, focusBy: choice.by, focusSince: choice.since, candidates: choice.candidates.map((d) => ({ dir: d, name: base(d) })) } : null, providers: providerStatus, meta: null, subagents: [], activity: [] });
    }
    if (lite) return json(res, scroll);
    let prompt: string[] | undefined;
    if (s.waiting && s.paneId) { try { prompt = promptOf(s); } catch { /* pane gone */ } }
    const choice = repoChoice(s);
    const info = choice.dir ? repoInfo(choice.dir) : null;
    let ch = null;
    if (s.engine) ch = codex.codexChrome(codexT(s.id));
    else if (s.paneId) { try { ch = chrome(s.paneId); if (ch) { ch.input.text = redact(ch.input.text); if (ch.input.suggestion) ch.input.suggestion = redact(ch.input.suggestion); if (ch.spinner) ch.spinner = redact(ch.spinner); } } catch { /* pane gone */ } }
    return json(res, {
      session: summary(s),
      status: statusOf(s),
      chrome: ch,
      prompt, choice: choiceOf(s),
      ask: s.waiting ? t?.meta.pending ?? null : null,
      aside: asides.has(s.id) ? { q: asides.get(s.id)!.q, at: asides.get(s.id)!.at } : null,
      repo: info ? { ...info, pinned: choice.pinned, focusBy: choice.by, focusSince: choice.since, candidates: choice.candidates.map((d) => ({ dir: d, name: base(d) })) } : null,
      providers: providerStatus,
      ...scroll,
      meta: t ? { todos: t.meta.todos ?? [], files: t.meta.files, links: t.meta.links.slice(-30), prs: t.meta.prs, queue: (t.meta.queue ?? []).filter((q) => q.mine).map(({ raw, ...q }) => q), tasks: [...(facts.get(s.id)?.tasks?.values() ?? [])] } : null,
      subagents: s.engine ? [] : subagentsOf(s.transcript, true).slice(0, 40),
      activity: eventsOf(s.id).slice(-30),
    });
  }

  const sa = path.match(/^\/api\/session\/([0-9a-f-]{36})\/subagent\/([a-z0-9]+)$/);
  if (sa) {
    const s = sessions.find((x) => x.id === sa[1]);
    const ev = s ? subagentEvents(s.transcript, sa[2]) : null;
    if (!ev) return json(res, { error: 'no such subagent' }, 404);
    return json(res, { events: ev });
  }
  if (path === '/api/events') return subscribe(req, res);
  if (path === '/api/shell' || path.startsWith('/api/shell/')) return shellGet(req, res, path, url.searchParams, who.who, (o, c) => json(res, o, c));
  if (path === '/api/alerts') return json(res, { ...alerts.status(), app: phoneapp.build() });
  const al = path.match(/^\/api\/alerts\/([0-9a-f]{12})$/);
  if (al) { const a = alerts.get(al[1]); console.log(`${new Date().toISOString()} ${who.who} read alert ${al[1]}${a ? '' : ' (not known)'}`); return json(res, a ?? { error: 'no such alert' }, a ? 200 : 404); }
  if ((path === '/app' || path.startsWith('/app/')) && phoneapp.serve(path, res)) return;
  if (path === '/api/prefs') return json(res, getPrefs());
  if (path === '/api/focus') {
    const sid = url.searchParams.get('sid'), pane = url.searchParams.get('pane');
    const s = sessions.find((x) => (sid && x.id === sid)) ?? sessions.find((x) => pane && x.paneId === pane);
    if (url.searchParams.has('hook')) {
      const say = (t: string) => send(res, 200, t, 'text/plain; charset=utf-8');
      if (!s || who.who !== 'local') return say('');
      focusNote(s).then(say, (e) => { console.error('focus note', e); say(''); });
      return;
    }
    if (!s) return json(res, { error: 'no such session' }, 404);
    const c = repoChoice(s); const info = c.dir ? repoInfo(c.dir) : null;
    return json(res, { agent: s.agent, chat: chatKey(s), locked: c.pinned, since: c.since, by: c.by, name: base(c.dir) ?? null, dir: c.dir ?? null, project: info?.project ?? null });
  }
  if (path === '/api/hopper' || path === '/api/hopper/text') {
    const p = url.searchParams.get('project');
    if (!validProject(p)) return json(res, { error: 'bad project' }, 400);
    if (path === '/api/hopper/text') {
      const r = hopperText(p, url.searchParams.get('view') ?? 'list', Number(url.searchParams.get('n')) || 3, (url.searchParams.get('ids') ?? '').split(/[\s,]+/).filter(Boolean));
      return send(res, 200, r.text + '\n', 'text/plain; charset=utf-8');
    }
    const h = getHopper(p);
    const since = url.searchParams.get('since');
    return json(res, since && since === h.v ? { same: true, v: h.v } : h);
  }
  if (path === '/api/pad') {
    const p = url.searchParams.get('project');
    if (!validProject(p)) return json(res, { error: 'bad project' }, 400);
    return json(res, getPad(p));
  }
  if (path === '/api/history') {
    const cwd = url.searchParams.get('cwd') ?? '';
    const live = new Set(sessions.map((s) => s.id));
    return json(res, { conversations: pastConversations(cwd ? cwd.replace(/^~/, homedir()) : undefined, live, cwd ? 40 : 60).map((p) => ({ ...p, cwd: p.cwd?.replace(homedir(), '~') })) });
  }
  if (path === '/api/sent') {
    // A file an agent sent her with SendUserFile. Only paths that session's transcript names.
    const s = sessions.find((x) => x.id === url.searchParams.get('sid'));
    const p = url.searchParams.get('path') ?? '';
    const t = s ? transcripts.get(s.id) : undefined;
    if (!(t?.meta.sent?.includes(p) || archive.wasSent(url.searchParams.get('sid') ?? '', p)) || /(^|\/)(\.env|\.ssh|id_[a-z0-9]+|[^/]*\.(pem|key))(\/|$)/i.test(p)) return send(res, 404, 'not found', 'text/plain');
    try {
      const st = statSync(p);
      if (!st.isFile() || st.size > 25 << 20) return send(res, 404, 'not found', 'text/plain');
      const ext = (p.split('.').pop() || '').toLowerCase();
      const type = ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', svg: 'text/plain; charset=utf-8', html: 'text/plain; charset=utf-8' } as Record<string, string>)[ext] ?? 'text/plain; charset=utf-8';
      let buf: Buffer = readFileSync(p);
      if (type.startsWith('text/')) buf = Buffer.from(redact(buf.toString('utf8')));
      return send(res, 200, buf, type);
    } catch { return send(res, 404, 'not found', 'text/plain'); }
  }
  if (path === '/api/upload') {
    const f = readUpload(url.searchParams.get('path') ?? '');
    if (!f) return send(res, 404, 'not found', 'text/plain');
    return send(res, 200, f.buf, f.type);
  }

  const sub = path.match(/^\/api\/session\/([0-9a-f-]{36})\/(screen|commands|files|models)$/);
  if (sub) {
    const s = sessions.find((x) => x.id === sub[1]);
    if (!s) return json(res, { error: 'no such session' }, 404);
    const cwd = s.cwd.replace(/^~/, homedir());
    if (sub[2] === 'screen') {
      if (!s.paneId) return json(res, { error: 'no tmux pane' }, 409);
      const scr = screenHtml(s.paneId);
      if (!scr) return json(res, { error: 'pane gone' }, 404);
      if (s.engine) scr.chrome = codex.codexChrome(codexT(s.id));
      scr.chrome.input.text = redact(scr.chrome.input.text);
      return json(res, { ...scr, pane: s.paneId, tmux: s.tmuxSession });
    }
    if (s.engine && sub[2] === 'commands') return json(res, { commands: [{ name: 'compact', desc: 'Summarize the chat so far to free up context', kind: 'built-in' }, { name: 'model', desc: 'Choose the model and effort', kind: 'built-in' }] });
    if (s.engine && sub[2] === 'models') return json(res, codex.codexModels(s.id, codexT(s.id)));
    if (sub[2] === 'commands') return json(res, { commands: commandsFor(cwd, repoChoice(s).dir) });
    if (sub[2] === 'models') return json(res, { ...knownModels(s.version), efforts: EFFORTS, current: readStatus(s.id) });
    filesFor(url.searchParams.get('q') ?? '', cwd, repoChoice(s).dir).then((files) => json(res, { files })).catch(() => json(res, { files: [] }));
    return;
  }

  if (path === '/api/projects') {
    listProjects(url.searchParams.has('fresh')).then((rows) => {
      const agents: Record<string, any[]> = {};
      for (const s of sessions) { const d = repoChoice(s).dir; if (d) (agents[d] ??= []).push({ id: s.id, agent: s.agent, agentKey: s.agentKey, state: state(s) }); }
      json(res, { root: PROJECTS.replace(homedir(), '~'), providers: providerStatus, projects: rows.map((r) => ({ ...r, dir: r.dir, agents: agents[r.dir] ?? [] })) });
    }).catch((e) => json(res, { error: String(e.message) }, 500));
    return;
  }

  // A path an agent mentioned → where it really is in the project (names only, like the browser).
  // Exact first; else the shortest tracked file or folder whose path ends with it (cwd-relative mentions).
  if (path === '/api/locate') {
    const dir = projectDirOf(join(PROJECTS, url.searchParams.get('proj') ?? ''));
    const rel = (url.searchParams.get('rel') ?? '').replace(/^\/+|\/+$/g, '');
    if (!dir || !existsSync(dir) || rel.split('/').includes('..')) return json(res, { error: 'not found' }, 404);
    if (!rel || existsSync(join(dir, rel))) return json(res, { rel, dir: existsSync(join(dir, rel)) && statSync(join(dir, rel)).isDirectory() });
    execFile('git', ['-C', dir, 'ls-files'], { timeout: 5000, maxBuffer: 32 << 20 }, (err, out) => {
      const files = err ? [] : String(out).split('\n');
      const hit = files.filter((f) => f.endsWith('/' + rel)).sort((a, b) => a.length - b.length)[0]
        ?? files.filter((f) => f.includes('/' + rel + '/')).map((f) => f.slice(0, f.indexOf('/' + rel + '/') + rel.length + 1)).sort((a, b) => a.length - b.length)[0];
      json(res, hit ? { rel: hit, dir: !hit.endsWith(rel) || !files.includes(hit) } : { error: 'not found' }, hit ? 200 : 404);
    });
    return;
  }
  if (path === '/api/project') {
    const dir = projectDirOf(url.searchParams.get('dir') ?? '');
    if (!dir || !existsSync(dir)) return json(res, { error: 'not a project folder' }, 404);
    browse(dir, url.searchParams.get('path') ?? '').then((b) => {
      if (!b) return json(res, { error: 'cannot open that folder' }, 404);
      const here = sessions.filter((s) => repoChoice(s).dir === dir).map((s) => summary(s));
      json(res, { dir, name: base(dir), repo: repoInfo(dir), browse: b, sessions: here, providers: providerStatus });
    }).catch((e) => json(res, { error: String(e.message) }, 500));
    return;
  }

  if (path === '/api/file') {
    const dir = projectDirOf(url.searchParams.get('dir') ?? '');
    if (!dir) return json(res, { error: 'not a project folder' }, 404);
    const r: any = readFile(dir, url.searchParams.get('path') ?? '', url.searchParams.get('since') ?? undefined);
    return json(res, r, r.error ? 404 : 200);
  }
  if (path === '/api/doc') {
    const dir = projectDirOf(url.searchParams.get('dir') ?? '');
    const rel = url.searchParams.get('path') ?? '';
    const txt = dir ? readDoc(dir, rel) : null;
    if (txt === null) return json(res, { error: 'not available' }, 404);
    return json(res, { path: rel, text: redact(txt) });
  }

  if (path === '/api/agents') {
    const running = new Set(sessions.map((s) => s.tmuxSession));
    return json(res, { agents: listAgents().map((a) => ({ key: a.key, name: a.name, running: running.has(a.key) })) });
  }

  if (path === '/api/factory') {
    if (url.searchParams.has('fresh') && Date.now() - prs.at > 20_000) refreshPRs();
    const now = Date.now();
    const QUIET = 48 * 3600_000;
    const decisions: any[] = [], inflight: any[] = [], quiet: any[] = [];
    let spend = 0, limits: any = null, limitsAt = 0;
    const prOwner = new Map<string, any>();
    for (const s of sessions) {
      const t = transcripts.get(s.id), m = t?.meta;
      const st = s.engine ? null : readStatus(s.id); // the dials are Claude's: Codex has a plan and limits of its own
      if (st?.limits && st.at > limitsAt) { limits = st.limits; limitsAt = st.at; }
      const base0: any = { ...summary(s), lastTail: m?.lastTail, lastUser: m?.lastUser, lastUserAt: m?.lastUserAt,
        todos: m?.todos?.length ? { done: m.todos.filter((x) => x.status === 'completed').length, total: m.todos.length, now: m.todos.find((x) => x.status === 'in_progress')?.text } : null };
      for (const p of m?.prs ?? []) prOwner.set(p.url, { id: s.id, agent: s.agent, agentKey: s.agentKey, state: state(s) });
      const st0 = state(s);
      if (st0 === 'waiting') {
        let prompt: string[] | undefined;
        if (s.paneId) { try { prompt = promptOf(s); } catch { /* gone */ } }
        decisions.push({ ...base0, kind: 'prompt', since: base0.lastAt, prompt, choice: choiceOf(s), ask: m?.pending ?? null });
      } else if (st0 === 'working') {
        inflight.push({ ...base0, since: m?.lastUserAt });
        continue;
      }
      // Idle, but with subagents still out on missions: it's in flight too (and may also be waiting on her).
      if (st0 !== 'working' && base0.subagents.some((x: any) => x.running)) inflight.push({ ...base0, since: base0.subagents.find((x: any) => x.running)?.startedAt, idleWithAgents: true });
      if (st0 === 'waiting') {
        /* handled above */
      } else if (m?.lastKind === 'assistant' || m?.lastKind === 'compact') {
        const age = now - Date.parse(m.lastAt ?? '0');
        const item = { ...base0, kind: asksSomething(m.lastTail) ? 'ask' : 'done', since: m.lastAt };
        (age > QUIET ? quiet : decisions).push(item);
      } else if (now - Date.parse(m?.lastAt ?? '0') > QUIET) quiet.push({ ...base0, kind: 'idle', since: m?.lastAt });
    }
    const pull = prs.list.map((p) => ({ ...p, kind: 'pr', since: p.createdAt, owner: prOwner.get(p.url) ?? null }));
    const ca = cardAsks();
    return json(res, {
      host: HOST, scannedAt, now: new Date(now).toISOString(),
      decisions, inflight, quiet, prs: pull, prsAt: prs.at ? new Date(prs.at).toISOString() : null, prsError: prs.error,
      asks: ca.asks, asksError: ca.error, cards: ca.cards,
      dials: { spend: Math.round(spend * 100) / 100, limits, sessions: sessions.length },
    });
  }

  if (path === '/api/health') return json(res, { ok: true, scannedAt, sessions: sessions.length, feed: feedStats });
  send(res, 404, '{"error":"not found"}');
}

// ── Actions (POST). Same device allowlist as viewing, plus a custom header so a page on another
// site can't fire a request at us. Bodies are always read before answering (doctrine §9c, step 7).
function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks: Buffer[] = []; let tooBig = false;
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) tooBig = true; else chunks.push(c); });
    req.on('end', () => {
      if (tooBig) return reject(new Error('message too long'));
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('bad JSON')); }
    });
    req.on('error', reject);
  });
}

async function handlePost(req: IncomingMessage, res: ServerResponse, path: string, who: string) {
  // Claude Code hooks on this machine (scripts/terminus-hook.sh). Local only; nothing is logged but the event name.
  if (path === '/api/hook') {
    let d: any;
    try { d = await readBody(req, 4 << 20); } catch { return json(res, { ok: false }, 400); }
    if (who !== 'local' || req.headers['x-terminus-hook'] !== '1') return json(res, { error: 'local hooks only' }, 403);
    const ev = ingest(d);
    if (ev) rescanSoon({ sid: ev.sid, event: ev.event, type: ev.type });
    return json(res, { ok: !!ev });
  }
  // The prompt hook (scripts/terminus-focus-hook.sh): what Claude Code is told with the prompt it just got.
  if (path === '/api/focus' && req.headers['x-terminus-hook'] === '1') {
    const say = (t: string) => send(res, 200, t, 'text/plain; charset=utf-8');
    let d: any;
    try { d = await readBody(req, 4 << 20); } catch { return say(''); }
    if (who !== 'local') return json(res, { error: 'local hooks only' }, 403);
    const pane = req.headers['x-terminus-pane'];
    const s = sessions.find((x) => x.id === d.session_id) ?? sessions.find((x) => pane && x.paneId === pane);
    if (!s) return say('');
    try { return say(await focusNote(s, take(chatKey(s), d.prompt))); } catch (e) { console.error('focus note', e); return say(''); }
  }
  let body: any;
  try { body = await readBody(req, path === '/api/upload' ? Math.ceil(MAX_UPLOAD * 1.4) + 4096 : undefined); } catch (e: any) { return json(res, { error: e.message === 'message too long' && path === '/api/upload' ? 'files are limited to 25 MB' : e.message }, 400); }
  if (req.headers['x-terminus'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
    return json(res, { error: 'missing X-Terminus header' }, 403);
  }
  const log = (what: string) => console.log(`${new Date().toISOString()} ${who} ${what}`);
  if (path === '/api/here') { alerts.here(); return json(res, { ok: true }); }
  try {
    if (path === '/api/alerts') { const r = alerts.turn(!!body.on); log(`alerts ${r.on ? 'on' : 'off'}`); return json(res, { ok: true, ...r }); }
    if (path === '/api/alerts/device') return json(res, { ok: true, ...alerts.register(body, who) });
    const al = path.match(/^\/api\/alerts\/([0-9a-f]{12})\/answer$/);
    if (al) return json(res, { ok: true, said: await alerts.answer(al[1], { option: body.option === undefined ? undefined : String(body.option), text: typeof body.text === 'string' ? body.text.slice(0, 4000) : undefined }, who === 'local' ? 'Telegram' : who) });
    const m = path.match(/^\/api\/session\/([0-9a-f-]{36})\/(send|btw|key|keys|mode|model|models|effort|answer|rewind|end|restart)$/);
    if (m) {
      if (who !== 'local') alerts.here();
      // An answer given on an alert comes back in through this door from this machine, and says whose phone it was.
      const on = who === 'local' ? String(req.headers['x-terminus-from'] ?? '') : '';
      const device = on ? deviceLine(on, '', true) : deviceLine(who, String(req.headers['user-agent'] ?? ''));
      const s = sessions.find((x) => x.id === m[1]);
      if (!s) return json(res, { error: 'no such session' }, 404);
      if (s.engine) {
        if (m[2] === 'send' && s.waiting) return json(res, { error: `${s.agent} has a question open. Answer it first, then send.` }, 409);
        const t0 = Date.now(), r = await actCodex(s, m[2], body, log, device);
        setTimeout(scan, 300);
        return json(res, { ok: true, ...r, chrome: codex.codexChrome(codexT(s.id)), ms: Date.now() - t0 });
      }
      if (!s.paneId) return json(res, { error: 'this session has no tmux pane to type into' }, 409);
      // The Terminal still works while it restarts (to see or fix a stuck one); nothing else does.
      if (s.restarting && m[2] !== 'keys') return json(res, { error: `${s.agent} is restarting.`, code: 'restarting' }, 409);
      if ((m[2] === 'send' || m[2] === 'btw') && s.waiting) return json(res, { error: `${s.agent} has a question or prompt open. Answer it first (the buttons above the box), then send.` }, 409);
      const pane = s.paneId;
      const side = asides.get(s.id);
      if (m[2] === 'btw') {
        // A side question. Answered in the background; the app sees it through the session poll, then in the chat.
        const q = String(body.text ?? '').replace(/^\s*\/btw\b\s*/, '').trim();
        if (!q) return json(res, { error: 'empty question' }, 400);
        if (side) return json(res, { error: 'One side question at a time: the last one is still being answered.', code: 'aside' }, 409);
        const ch = chrome(pane);
        if (ch?.picker) return json(res, { error: `${s.agent}'s terminal has a menu open. Finish it in the Terminal panel (or press Esc there), then ask.`, code: 'picker' }, 409);
        if ((ch?.input.text || ch?.input.shell) && !body.clear) return json(res, { error: "The terminal's input box already has text in it.", code: 'box-has-text', boxText: redact(ch.input.text) }, 409);
        const key = chatKeyOf(s), t1 = Date.now();
        withPane(pane, () => askAside(pane, s.id, q, { clearLines: ch?.input.text ? ch.input.text.split('\n').length : 0, leaveShell: !!ch?.input.shell })).catch((e) => ({ error: String(e.message) })).then((r: any) => {
          archive.aside(key, s.id, redact(q), { ...r, ...(r.answer ? { answer: redact(r.answer) } : {}) });
          log(`side question -> ${s.agent} (${s.tmuxSession}): ${r.answer ? 'answered' : r.stopped ? 'stopped' : 'failed: ' + r.error} in ${Date.now() - t1} ms`);
          broadcast('state', { at: scannedAt });
        });
        return json(res, { ok: true, chrome: null });
      }
      // Esc, or anything else that needs the keyboard now, ends a side question first.
      if (side && (m[2] === 'key' || m[2] === 'keys' || m[2] === 'end')) { side.cancel = true; if (m[2] === 'key' && body.aside) return json(res, { ok: true }); }
      // Everything below types into the pane, so it runs one at a time per pane (actions.ts withPane).
      const t0 = Date.now();
      const out: any = await withPane(pane, async () => {
      if (m[2] === 'mode') {
        const r = await setMode(pane, String(body.mode ?? ''));
        log(`mode ${body.mode} -> ${s.agent} (${s.tmuxSession}): ${r.mode} after ${r.presses}`);
        return r;
      }
      if (m[2] === 'model') {
        if (s.status === 'busy') throw Object.assign(new Error(`${s.agent} is working. Switch the model when it's idle (or Stop it first).`), { code: 'busy' });
        const r = await setModel(pane, String(body.model ?? ''), s.version);
        log(`model ${r.model} (this session) -> ${s.agent} (${s.tmuxSession})`);
        return r;
      }
      if (m[2] === 'models') {
        if (s.status === 'busy') throw Object.assign(new Error(`${s.agent} is working.`), { code: 'busy' });
        return { models: await readModels(pane, s.version ?? '') };
      }
      if (m[2] === 'restart') {
        if (s.status === 'busy' || s.waiting) throw Object.assign(new Error(`${s.agent} is ${s.waiting ? 'waiting on a question' : 'working'}. Restart it when it's idle.`), { code: 'busy' });
        const st = readStatus(s.id);
        // Nothing said yet means nothing saved to resume.
        const keep = !body.fresh && !!transcriptFor(s)?.events.some((e) => e.kind === 'user' || e.kind === 'assistant');
        const x = { s: { ...s }, at: Date.now(), r: { step: 'exiting' } as Restarting };
        restarts.set(s.id, x); scan();
        try { await restartSession(pane, s.pid, keep ? { resume: s.id, model: st?.modelId, effort: st?.effort } : {}); }
        catch (e: any) { x.r = { step: 'failed', error: e.message }; log(`restart ${s.agent} (${s.tmuxSession}) failed: ${e.message}`); scan(); throw Object.assign(e, { code: e.code ?? 'restart' }); }
        x.r = { step: 'updating' };
        log(`restart ${s.agent} (${s.tmuxSession}) ${keep ? 'keeping the conversation' : 'fresh'}`);
        return { restarting: true };
      }
      if (m[2] === 'effort') {
        if (s.status === 'busy') throw Object.assign(new Error(`${s.agent} is working. Change effort when it's idle.`), { code: 'busy' });
        const r = await setEffort(pane, String(body.effort ?? ''), readStatus(s.id)?.effort);
        log(`effort ${body.effort} (this session) -> ${s.agent} (${s.tmuxSession})`);
        return r;
      }
      if (m[2] === 'end') {
        if (s.status === 'busy' && !body.force) throw Object.assign(new Error(`${s.agent} is working. Stop it first, or end it anyway.`), { code: 'busy' });
        const r = await endSession(pane, s.pid);
        log(`end ${s.agent} (${s.tmuxSession}): ${r.ok ? 'exited' : 'still running'}${r.closedTmux ? ', closed tmux ' + r.closedTmux : ''}`);
        if (!r.ok) throw Object.assign(new Error(`Sent /exit, but ${s.agent} is still running. Check the Terminal.`), { code: 'end' });
        return r;
      }
      if (m[2] === 'rewind') {
        if (body.cancel) return rewindCancel(pane);
        if (body.choose) { const r = await rewindChoose(pane, Number(body.choose)); log(`rewind option ${body.choose} -> ${s.agent} (${s.tmuxSession})`); return r; }
        // Esc while it works would interrupt it, so rewinding waits for idle.
        if (s.status === 'busy') throw Object.assign(new Error(`${s.agent} is working. Stop it first, or rewind when it's idle.`), { code: 'busy' });
        const r = await rewindOpen(pane, String(body.text ?? ''));
        if (!r.ok) throw Object.assign(new Error(r.error), { code: 'rewind' });
        return r;
      }
      if (m[2] === 'answer') {
        // A structured answer to the question or plan on screen (the app built a form from the transcript).
        const pend = transcripts.get(s.id)?.meta.pending;
        if (!s.waiting || !pend) throw Object.assign(new Error('That question is no longer open.'), { code: 'gone' });
        if (body.id && body.id !== pend.id) throw Object.assign(new Error('A different question is up now. Look again.'), { code: 'gone' });
        let r;
        if (pend.name === 'AskUserQuestion') r = await answerForm(pane, pend.input.questions, Array.isArray(body.answers) ? body.answers : []);
        else if (body.text) r = await answerWithText(pane, Number(body.option), String(body.text));
        else { sendKey(pane, String(Number(body.option))); r = { ok: true }; }
        log(`answer ${pend.name} -> ${s.agent} (${s.tmuxSession}): ${r.ok ? 'ok' : 'stopped: ' + r.error}`);
        if (!r.ok) throw Object.assign(new Error(r.error), { code: 'form' });
        return r;
      }
      if (m[2] === 'send') {
        const text = String(body.text ?? '').replace(/\r\n?/g, '\n');
        if (!text.trim()) return { error: 'empty message', status: 400 };
        // Automatic but concrete: what she was looking at when she spoke becomes the chat's locked focus.
        const fc = repoChoice(s);
        if (!fc.pinned && fc.source === 'touched' && fc.dir) setFocus(s, fc.dir, 'send');
        // Look at Claude Code's input box before typing into it.
        const ch = chrome(s.paneId);
        if (ch?.picker) return { error: `${s.agent}'s terminal has a menu open. Finish it in the Terminal panel (or press Esc there), then send.`, code: 'picker' };
        if (ch?.input.text && !body.clear) return { error: 'The terminal\'s input box already has text in it.', code: 'box-has-text', boxText: redact(ch.input.text) };
        const forget = device ? remember(chatKey(s), text, device) : () => {}; // before it's typed: the hook can ask at once
        try {
          await sendText(s.paneId, text, {
            clearLines: ch?.input.text && body.clear ? ch.input.text.split('\n').length : 0,
            leaveShell: !!ch?.input.shell && !text.startsWith('!'),
          });
        } catch (e) { forget(); throw e; }
        log(`send ${s.agent} (${s.tmuxSession} ${s.paneId}) ${text.length} chars${body.clear ? ' (cleared box)' : ''}`);
      } else if (m[2] === 'keys') {
        sendRaw(s.paneId, body.keys);
        log(`keys x${Array.isArray(body.keys) ? body.keys.length : 0} -> ${s.agent} (${s.tmuxSession} ${s.paneId})`);
      } else {
        sendKey(s.paneId, String(body.key ?? ''));
        log(`key ${String(body.key)} -> ${s.agent} (${s.tmuxSession} ${s.paneId})`);
      }
      return { ok: true };
      });
      if (out && out.error) return json(res, out, out.status ?? 409);
      setTimeout(scan, 300);
      let after = null; try { after = chrome(pane); if (after) after.input.text = redact(after.input.text); } catch { /* gone */ }
      return json(res, { ok: true, ...out, chrome: after, ms: Date.now() - t0 });
    }
    if (path.startsWith('/api/shell/')) return await shellPost(req, path, body, who, (o, c) => json(res, o, c), log);
    if (path === '/api/chat') {
      // Start an offline chat again, or hide it from / bring it back to the sidebar. Its history is never deleted.
      const key = archive.chatOfSession(String(body.sid ?? ''));
      const c = key ? archive.getChat(key) : undefined;
      if (!key || !c) return json(res, { error: 'no such chat' }, 404);
      if (body.op === 'close' || body.op === 'open') {
        if (c.live) return json(res, { error: `${c.agent} is running. End the session first.` }, 409);
        archive.setChat(key, { closed: body.op === 'close' ? 1 : 0 });
        log(`chat ${key} ${body.op}`); broadcast('state', { at: scannedAt });
        return json(res, { ok: true });
      }
      if (body.op !== 'resume' && body.op !== 'fresh') return json(res, { error: 'bad op' }, 400);
      if (c.live) return json(res, { error: `${c.agent} is already running.`, code: 'live' }, 409);
      if (engineOf(c) === 'codex') return json(res, { error: NOT_CODEX(c.agent), code: 'not-codex' }, 409);
      const w0 = waking.get(key);
      if (w0 && !w0.error) return json(res, { error: `${c.agent} is already starting.`, code: 'waking' }, 409);
      if (!c.tmux) return json(res, { error: "This chat didn't run in tmux, so it can't be started from here." }, 409);
      if (body.op === 'resume' && !canResume(c.sid)) return json(res, { error: "Claude Code no longer has that conversation, so it can't pick it up. Start fresh instead; the chat stays here." }, 409);
      const st = readStatus(c.sid!);
      wake(c.tmux, c.cwd.replace(/^~/, homedir()), body.op === 'resume' ? { resume: c.sid!, model: st?.modelId, effort: st?.effort } : {});
      waking.set(key, { at: Date.now(), fresh: body.op === 'fresh' });
      if (c.closed) archive.setChat(key, { closed: 0 });
      log(`start ${c.agent} (${c.tmux}) ${body.op}`); broadcast('state', { at: scannedAt });
      return json(res, { ok: true });
    }
    if (path === '/api/claude/update') {
      if (claudeUpdate.running) return json(res, { error: 'Already updating.' }, 409);
      const from = installed; claudeUpdate = { running: true };
      log('claude update');
      execFile(join(homedir(), '.local', 'bin', 'claude'), ['update'], { timeout: RESTART_MS, cwd: homedir() }, (err, out, errOut) => {
        installed = installedVersion();
        const said = `${out}\n${errOut}`.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim().split('\n').pop() ?? '';
        claudeUpdate = { running: false, at: Date.now(), ok: !err, text: err ? `Update failed: ${redact(said).slice(0, 200)}` : from === installed ? `${installed} is the newest version.` : `Updated ${from} → ${installed}. Running agents switch when they restart.` };
        console.log(`${new Date().toISOString()} claude update: ${claudeUpdate.text}`);
        broadcast('state', { at: scannedAt });
      });
      return json(res, { ok: true });
    }
    const pin = path.match(/^\/api\/session\/([0-9a-f-]{36})\/repo$/);
    if (pin || path === '/api/focus') {
      // Terminus sends a session id; terminus-pad (inside the agent's pane) sends its tmux pane.
      const off = pin && !sessions.some((x) => x.id === pin[1]) ? archive.chatOfSession(pin[1]) : undefined;
      const s = off && archive.getChat(off) ? asSession(archive.getChat(off)!) : pin ? sessions.find((x) => x.id === pin[1]) : sessions.find((x) => (body.sid && x.id === body.sid) || (body.pane && x.paneId === body.pane));
      if (!s) return json(res, { error: 'no such session (is this a Terminus-visible tmux chat?)' }, 404);
      let dir: string | null = null;
      if (body.dir) dir = projectDirOf(String(body.dir));
      else if (body.project && body.project !== 'auto') dir = await projectNamed(String(body.project));
      if ((body.dir || (body.project && body.project !== 'auto')) && (!dir || !existsSync(dir))) return json(res, { error: `no project called "${body.project ?? body.dir}"` }, 400);
      setFocus(s, dir, pin ? 'allison' : String(body.by ?? 'agent').slice(0, 20));
      return json(res, { ok: true, focus: dir ? base(dir) : null });
    }
    if (path === '/api/file') {
      const dir = projectDirOf(String(body.dir ?? ''));
      if (!dir || typeof body.text !== 'string') return json(res, { error: 'bad request' }, 400);
      const r: any = saveFile(dir, String(body.path ?? ''), body.text, String(body.base ?? ''));
      if (r.ok) { log(`file saved ${base(dir)}/${body.path} (${body.text.length} chars)`); broadcast('file', { dir, path: body.path }); }
      return json(res, r, r.ok ? 200 : r.conflict ? 409 : 400);
    }
    const vw = path.match(/^\/api\/session\/([0-9a-f-]{36})\/viewing$/);
    if (vw) {
      const s = sessions.find((x) => x.id === vw[1]);
      if (!s) return json(res, { error: 'no such session' }, 404);
      if (body.board) {
        const selected = Array.isArray(body.selected) ? body.selected.slice(0, 500).map(String).filter((r: string) => /^[a-z0-9]{1,16}$/.test(r)) : [];
        try { const b = await relic.board(String(body.board)); if (b) viewing.set(chatKey(s), { dir: '', path: '', editing: false, board: b, selected, at: Date.now() }); }
        catch (e: any) { return json(res, { error: e.message }, 502); }
        void relic.giveFaces().then((n) => { if (n.length) log(`portraits given on Relic: ${n.join(', ')}`); }, () => { /* Relic is down, or next time */ });
        return json(res, { ok: true });
      }
      const dir = body.path ? projectDirOf(String(body.dir ?? '')) : null;
      if (body.path && dir) viewing.set(chatKey(s), { dir, path: String(body.path).slice(0, 400), editing: !!body.editing, saved: body.saved ? String(body.saved) : undefined, at: Date.now() });
      else viewing.delete(chatKey(s));
      return json(res, { ok: true });
    }
    if (path === '/api/relic/boards') {
      const name = String(body.name ?? '').trim().slice(0, 120);
      if (!name) return json(res, { error: 'name the board' }, 400);
      try { const b = await relic.newBoard(name); log(`relic board made: ${b.id}`); return json(res, { board: b }); }
      catch (e: any) { return json(res, { error: e.message }, 502); }
    }
    if (path === '/api/relic/contribute') {
      const id = String(body.board ?? '');
      if (!/^[a-z0-9]{12}$/.test(id)) return json(res, { error: 'no such board' }, 400);
      const r = await contribute.change(id, String(body.op ?? ''));
      log(`contribute ${id} ${body.op}${r.removed === undefined ? '' : `: ${r.removed} removed, ${r.kept} kept`}`);
      return json(res, { ok: true, ...r, ...contribute.status(id) });
    }
    if (path === '/api/hopper') {
      const p = body.project;
      if (!validProject(p)) return json(res, { error: 'bad project' }, 400);
      try {
        const r = hopperOp(p, body);
        log(`hopper ${p} ${body.op} ${r.touched.join(',') || r.made || ''} by ${body.by ?? 'Allison'}`);
        broadcast('hopper', { project: p });
        return json(res, r);
      } catch (e: any) { return json(res, { error: e.message, ...(e.code === 'gone' ? getHopper(p) : {}) }, e.code === 'gone' ? 409 : 400); }
    }
    if (path === '/api/pad' || path === '/api/pad/prompts') {
      const p = body.project;
      if (!validProject(p)) return json(res, { error: 'bad project' }, 400);
      if (path === '/api/pad') {
        if (typeof body.notes !== 'string') return json(res, { error: 'notes missing' }, 400);
        const r = saveNotes(p, body.notes, String(body.base ?? ''));
        if (r.ok) { log(`pad ${p} notes ${body.notes.length} chars`); broadcast('pad', { project: p }); }
        return json(res, r, r.ok ? 200 : 409);
      }
      const r: any = promptOp(p, String(body.op ?? ''), body.id ? String(body.id) : undefined, body.text, typeof body.at === 'number' ? body.at : undefined);
      if (r.ok) { log(`pad ${p} prompt ${body.op}`); broadcast('pad', { project: p }); }
      return json(res, r, r.ok ? 200 : 409);
    }
    if (path === '/api/prefs') {
      const r = setPrefs(body);
      if (r.error) return json(res, { error: r.error }, 400);
      log(`prefs ${JSON.stringify(r.prefs)}`);
      broadcast('prefs', r.prefs);
      return json(res, { ok: true, ...r.prefs });
    }
    if (path === '/api/upload') {
      const r = saveUpload(String(body.name ?? 'file'), String(body.data ?? ''));
      log(`upload ${r.bytes} bytes -> ${r.path.replace(homedir(), '~')}`);
      return json(res, { ok: true, ...r });
    }
    if (path === '/api/resume') {
      const id = String(body.id ?? '');
      const p = pastConversations(undefined, new Set(sessions.map((s) => s.id)), 400).find((x) => x.id === id);
      if (!p?.cwd) return json(res, { error: "Can't find that conversation (or it's already open)." }, 404);
      const agent = p.cwd.match(/\/agent-([a-z0-9]+)(?:\/|$)/i)?.[1] ?? p.cwd.split('/').pop() ?? 'resume';
      const sess = resume(id, p.cwd, agent);
      log(`resume ${id.slice(0, 8)} in ${sess}`);
      setTimeout(scan, 1500);
      return json(res, { ok: true, tmux: sess });
    }
    if (path === '/api/launch') {
      const sess = launch(String(body.agent ?? ''), body.project ? String(body.project) : undefined);
      log(`launch ${sess}`);
      setTimeout(scan, 1500);
      return json(res, { ok: true, tmux: sess });
    }
    return json(res, { error: 'not found' }, 404);
  } catch (e: any) {
    log(`failed ${path}: ${e.message}`);
    return json(res, { error: e.message, code: e.code }, e.code ? 409 : 400);
  }
}

try { const r = backfill(listClaude(listPanes())); if (r.convs) console.log(`archive: took in ${r.convs} conversations in ${r.ms} ms`); } catch (e) { console.error('backfill failed', e); }
// Codex chats that were running when terminusd stopped: carry on with them before Codex's service has answered.
for (const c of archive.allChats()) if (c.live && c.sid && c.tmux && engineOf(c) === 'codex') codex.recall(c.sid, c.tmux, c.cwd, c.pid ?? 0, archive.pathOfSession(c.sid), c.version ?? undefined, offlineRow(c).title);
scan();
setInterval(scan, 2000);

// Agents that add to a board on their own (contribute.ts), for the boards open beside a chat right now.
Object.assign(contribute.host, {
  changed: (board: string) => broadcast('contribute', { board }),
  log: (s: string) => console.log(`${new Date().toISOString()} ${s}`),
  chat: (key: string) => archive.latest(key, 200).filter((e) => e.kind === 'user' || e.kind === 'assistant').slice(-6).map((e: any) => `${e.kind === 'user' ? 'ALLISON' : 'YOU'}: ${e.text.slice(0, 2500)}`).join('\n\n'),
});
setInterval(() => {
  const open: contribute.Viewer[] = [];
  for (const s of sessions) {
    const chat = chatKey(s), w = viewing.get(chat);
    if (!s.engine && w?.board && Date.now() - w.at < 3 * 60_000) open.push({ board: w.board.id, chat: chatKeyOf(s), agent: s.agent, cwd: s.cwd, busy: state(s) === 'working', at: w.at });
  }
  if (open.length) void contribute.tick(open);
}, contribute.EVERY);
refreshProviderStatus();
setInterval(refreshProviderStatus, 5 * 60_000);
refreshPRs();
setInterval(refreshPRs, 3 * 60_000);
createServer(handle).listen(PORT, BIND, () => console.log(`terminusd on http://${BIND}:${PORT} (${sessions.length} sessions on ${HOST})`));
