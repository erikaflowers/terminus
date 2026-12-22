// The only part of terminusd that changes anything: it types into tmux panes and starts sessions,
// exactly as Allison would from a terminal. Sessions stay ordinary tmux sessions, so Terminus 1,
// `attach <name>` from any terminal and the reboot restore all keep working alongside this.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { TMUX } from './scan.ts';
import { chrome, capture, sidePanel, type Chrome } from './screen.ts';

const CREW_DIR = process.env.TERMINUS_CREW_DIR ?? join(homedir(), 'claude projects', 'Matilda');
// What `launch` runs in the new pane (dotfiles zsh/common.zsh). `clauded` is an alias in her interactive zsh.
const AGENT_CMD = process.env.TERMINUS_AGENT_CMD ?? 'unset CLAUDECODE && clauded';

const tmux = (args: string[], input?: string) => {
  const r = spawnSync(TMUX, args, { input, encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0) throw new Error((r.stderr || `tmux ${args[0]} failed`).trim());
  return r.stdout;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function paneOk(pane: string) {
  if (!/^%\d+$/.test(pane)) throw new Error('bad pane id');
  const mode = tmux(['display-message', '-p', '-t', pane, '#{pane_in_mode}']).trim();
  // Someone scrolled back in Terminus 1 (copy mode): leave it, or the keys go to the scroller.
  if (mode === '1') tmux(['send-keys', '-t', pane, '-X', 'cancel']);
}

/**
 * Type the message into the pane as if Allison typed it, then press Enter.
 * - Not a paste: Claude Code marks pastes as <pasted_content>, which agents treat as material
 *   rather than as her own words.
 * - In small pieces with short pauses: a big burst of keys looks like a paste to Claude Code, and
 *   while it converts that "paste" a following keystroke can wipe the input box (2026-12-09: a
 *   1,219-character message arrived as its last 197 in a busy session).
 * - New lines use Claude Code's "\\ then Enter".
 */
const CHUNK = 96;      // characters per send-keys call
const GAP_MS = 14;     // pause between pieces
export async function sendText(pane: string, text: string, prep: { clearLines?: number; leaveShell?: boolean } = {}) {
  paneOk(pane);
  // Empty Claude Code's own input box first when asked (text someone typed in a terminal), one line at a time.
  for (let i = 0; i < (prep.clearLines ?? 0); i++) { tmux(['send-keys', '-t', pane, 'C-e']); tmux(['send-keys', '-t', pane, 'C-u']); tmux(['send-keys', '-t', pane, 'BSpace']); await sleep(40); }
  // An empty box left in shell mode ("!") would run the message as a shell command. Backspace leaves it.
  if (prep.leaveShell) { tmux(['send-keys', '-t', pane, 'BSpace']); await sleep(120); }
  const lines = text.replace(/\s+$/, '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (let k = 0; k < line.length; k += CHUNK) {
      tmux(['send-keys', '-t', pane, '-l', line.slice(k, k + CHUNK)]);
      await sleep(GAP_MS);
    }
    if (i < lines.length - 1) {
      await sleep(60);
      tmux(['send-keys', '-t', pane, '-l', '\\']);
      tmux(['send-keys', '-t', pane, 'Enter']);
      await sleep(60);
    }
  }
  // An @file near the end leaves Claude Code's file picker open, and Enter would pick (and rewrite the
  // path) instead of sending. A trailing space closes the picker. Quoted paths have spaces, so any @ counts.
  if (/(^|\s)@/.test(lines[lines.length - 1])) { tmux(['send-keys', '-t', pane, '-l', ' ']); await sleep(150); }
  await sleep(250); // let Claude Code settle before Enter
  tmux(['send-keys', '-t', pane, 'Enter']);
}

// Named keys the app may press. Ctrl+letters cover Claude Code's shortcuts (ctrl+o transcript,
// ctrl+t tasks, ctrl+r history, ctrl+u clear line ...); ctrl+z (suspend) is left out on purpose.
const KEYS = new Set(['Escape', 'Enter', 'Up', 'Down', 'Left', 'Right', 'Tab', 'BTab', 'BSpace', 'DC', 'Home', 'End', 'PPage', 'NPage', 'Space',
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'M-p', 'M-o', 'M-t', 'M-Enter', 'S-Enter',
  ...'abcdefghijklmnopqrstuvwxy'.split('').map((c) => `C-${c}`)]);
export function sendKey(pane: string, key: string) {
  if (!KEYS.has(key)) throw new Error('key not allowed');
  paneOk(pane);
  tmux(['send-keys', '-t', pane, key]);
}

/** The tmux window's size, for making it tall for a moment (aside.ts). fixed = it was set by hand; keep it so. */
export function windowSize(pane: string) {
  const [cols, rows] = tmux(['display-message', '-p', '-t', pane, '#{window_width} #{window_height}']).trim().split(' ').map(Number);
  return { cols, rows, fixed: tmux(['show-options', '-wv', '-t', pane, 'window-size']).trim() };
}
export function resizeWindow(pane: string, to: { cols: number; rows: number; fixed: string }, restore = false) {
  tmux(['resize-window', '-t', pane, '-x', String(to.cols), '-y', String(to.rows)]);
  // resize-window pins the size; un-pin it so the window follows whoever attaches, as before.
  if (restore) tmux(to.fixed ? ['set-option', '-w', '-t', pane, 'window-size', to.fixed] : ['set-option', '-wu', '-t', pane, 'window-size']);
}

/** The Terminal drawer: a short run of keystrokes, typed as-is (no Enter added). */
export function sendRaw(pane: string, keys: { k?: string; t?: string }[]) {
  if (!Array.isArray(keys) || keys.length > 200) throw new Error('bad keys');
  for (const x of keys) if (x.k !== undefined && !KEYS.has(String(x.k))) throw new Error(`key not allowed: ${x.k}`);
  paneOk(pane);
  for (const x of keys) {
    if (x.k !== undefined) tmux(['send-keys', '-t', pane, String(x.k)]);
    else if (x.t) tmux(['send-keys', '-t', pane, '-l', String(x.t).slice(0, 2000)]);
  }
}

/** The bottom of the pane, for showing a permission or choice prompt. Not stored. */
export function promptLines(pane: string): string[] {
  if (!/^%\d+$/.test(pane)) return [];
  const screen = capture(pane) ?? [], side = sidePanel(screen);
  // A docked side panel would put its text in the middle of the question: use the screen without it.
  const txt = side ? side.left.join('\n') : tmux(['capture-pane', '-p', '-t', pane, '-S', '-30']);
  const lines = txt.replace(/\s+$/, '').split('\n');
  // Start at the question line if we can find it.
  // Start at the agent's last bullet (⏺) or the prompt box's top rule, whichever is later.
  let from = Math.max(0, lines.length - 16);
  for (let j = lines.length - 1; j >= 0; j--) if (/^(⏺|[─━]{20,}|╭)/.test(lines[j].trim())) { from = j; if (lines[j].trim().startsWith('⏺') || j < lines.length - 14) break; }
  return lines.slice(from).map((l) => l.replace(/\s+$/, '')).filter((l, k, a) => l || (a[k - 1] ?? '') !== '');
}

export interface AgentDef { key: string; name: string; folder: string }
export function listAgents(): AgentDef[] {
  try {
    return readdirSync(CREW_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^agent-[a-z0-9]+$/.test(d.name) && existsSync(join(CREW_DIR, d.name, 'CLAUDE.md')))
      .map((d) => { const key = d.name.slice(6); return { key, name: key.charAt(0).toUpperCase() + key.slice(1), folder: join(CREW_DIR, d.name) }; })
      .sort((a, b) => a.key.localeCompare(b.key));
  } catch { return []; }
}

const hasSession = (name: string) => spawnSync(TMUX, ['has-session', '-t', `=${name}`]).status === 0;

/** Same as `launch <agent> [project]`, but detached: the session runs on the host and Terminus shows it. */
export function launch(agent: string, project?: string): string {
  const a = agent.toLowerCase();
  const p = (project ?? '').toLowerCase().trim();
  if (!/^[a-z0-9]+$/.test(a)) throw new Error('bad agent name');
  if (p && !/^[a-z0-9][a-z0-9-]{0,30}$/.test(p)) throw new Error('project names are lowercase letters, digits and dashes');
  const def = listAgents().find((x) => x.key === a);
  if (!def) throw new Error(`no agent folder agent-${a}`);
  const sess = p ? `${a}-${p}` : a;
  if (hasSession(sess)) throw new Error(`session ${sess} is already running`);
  tmux(['new-session', '-d', '-s', sess, '-c', def.folder]);
  tmux(['send-keys', '-t', `=${sess}:`, AGENT_CMD, 'Enter']);
  return sess;
}

/** Pick up a past conversation in a new tmux session (claude --resume <id>, as `clauded` runs it). */
export function resume(id: string, cwd: string, label: string): string {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('bad conversation id');
  if (!existsSync(cwd)) throw new Error("that conversation's folder is gone");
  const base = (label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'resume').slice(0, 20);
  // The agent's own session name when it's free: focus, `attach <agent>` and the reboot restore go by it.
  let sess = hasSession(base) ? `${base}-r${id.slice(0, 4)}` : base;
  for (let i = 2; hasSession(sess); i++) sess = `${base}-r${id.slice(0, 4)}${i}`;
  tmux(['new-session', '-d', '-s', sess, '-c', cwd]);
  tmux(['send-keys', '-t', `=${sess}:`, `${AGENT_CMD} --resume ${id}`, 'Enter']);
  return sess;
}

export function tmuxVersion() {
  try { return execFileSync(TMUX, ['-V'], { encoding: 'utf8' }).trim(); } catch { return ''; }
}

// ── One action at a time per pane ─────────────────────────────────────────────────
// Two requests typing into the same pane at once would interleave their keys. Every action that
// types goes through this queue, so a double click or two devices acting at once run in order.
const chains = new Map<string, Promise<unknown>>();
export function withPane<T>(pane: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = chains.get(pane) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chains.set(pane, next.catch(() => {}));
  return next;
}

/** Poll the pane's chrome until pred() holds (or time runs out). Returns the last reading. */
async function waitChrome(pane: string, pred: (c: Chrome) => boolean, ms = 1800): Promise<Chrome | null> {
  const end = Date.now() + ms;
  let c: Chrome | null = null;
  while (Date.now() < end) {
    c = chrome(pane);
    if (c && pred(c)) return c;
    await sleep(70);
  }
  return c;
}

/**
 * Set the permission mode by pressing Shift+Tab and reading the result after each press, until the
 * mode is the one asked for. Idempotent: asking for the current mode presses nothing. Stops after
 * a full cycle if that mode isn't offered (e.g. bypass in a session not started with it).
 */
export async function setMode(pane: string, target: string): Promise<{ ok: boolean; mode?: string; seen: string[]; presses: number }> {
  paneOk(pane);
  let c = chrome(pane);
  if (!c?.input.present) throw Object.assign(new Error('a menu is open in the terminal'), { code: 'picker' });
  const start = c.mode?.id;
  const seen = start ? [start] : [];
  let presses = 0;
  while (c?.mode?.id !== target && presses < 7) {
    const before = c?.mode?.id;
    tmux(['send-keys', '-t', pane, 'BTab']); presses++;
    c = await waitChrome(pane, (x) => x.mode?.id !== before);
    const now = c?.mode?.id;
    if (!now || now === before) break;           // nothing changed: don't keep pressing blind
    if (!seen.includes(now)) seen.push(now);
    if (now === start) break;                     // came all the way round: not offered here
  }
  return { ok: c?.mode?.id === target, mode: c?.mode?.id, seen, presses };
}

// Model and effort go through Claude Code's own pickers with arrows + "s" (this session only).
// Never Enter, a digit or "/model <name>": those save the default for every new session.
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

// Which models the menu offers depends on the Claude Code version (2.1.345 has no Opus 5.6), so the list
// is read from the menu itself, kept per version, and read again after a day.
interface ModelItem { n: number; name: string; desc: string; cursor: boolean }
interface ModelList { at: number; models: { name: string; desc: string }[] }
const MODELS_FILE = join(homedir(), '.terminus', 'models.json');
let modelLists: Record<string, ModelList> | null = null;
function lists() {
  if (!modelLists) { try { modelLists = JSON.parse(readFileSync(MODELS_FILE, 'utf8')); } catch { /* first run */ } }
  return (modelLists ??= {});
}
export function knownModels(version = ''): { models: ModelList['models'] | null; stale: boolean } {
  const l = lists()[version];
  return { models: l?.models ?? null, stale: !l || Date.now() - l.at > 24 * 3600e3 };
}
function parseModels(lines: string[], version: string): ModelItem[] {
  const items: ModelItem[] = [];
  for (const l of lines) {
    const m = l.match(/^\s*(❯)?\s*(\d)\.\s+(.+?)(\s+✔)?\s{2,}(.*)$/);
    if (m) items.push({ n: Number(m[2]), cursor: !!m[1], name: m[3].replace(/\s*✔$/, '').trim(), desc: m[5].trim() });
  }
  if (items.length && version) {
    lists()[version] = { at: Date.now(), models: items.map(({ name, desc }) => ({ name, desc })) };
    try { mkdirSync(join(homedir(), '.terminus'), { recursive: true, mode: 0o700 }); writeFileSync(MODELS_FILE, JSON.stringify(modelLists, null, 1)); } catch { /* kept in memory */ }
  }
  return items;
}
/** Open /model, read what it offers, and leave with Esc (changes nothing). */
export async function readModels(pane: string, version: string) {
  paneOk(pane);
  const items = parseModels(await openPicker(pane, '/model', /Select model/), version);
  tmux(['send-keys', '-t', pane, 'Escape']);
  await waitChrome(pane, (c) => c.input.present, 2500);
  if (!items.length) throw new Error("couldn't read the model menu");
  return items.map(({ name, desc }) => ({ name, desc }));
}

async function openPicker(pane: string, cmd: string, ready: RegExp): Promise<string[]> {
  const c = chrome(pane);
  if (!c?.input.present) throw Object.assign(new Error('a menu is open in the terminal'), { code: 'picker' });
  if (c.input.text) throw Object.assign(new Error("the terminal's input box has text"), { code: 'box-has-text' });
  tmux(['send-keys', '-t', pane, '-l', cmd]);
  await sleep(150);
  tmux(['send-keys', '-t', pane, 'Enter']);
  const end = Date.now() + 3000;
  while (Date.now() < end) {
    const lines = capture(pane) ?? [];
    if (lines.some((l) => ready.test(l)) && lines.some((l) => /s to use this session only/.test(l))) return lines;
    await sleep(80);
  }
  tmux(['send-keys', '-t', pane, 'Escape']);
  throw new Error(`${cmd} didn't open its menu`);
}

export async function setModel(pane: string, name: string, version = ''): Promise<{ ok: boolean; model?: string; needsConfirm?: boolean }> {
  paneOk(pane);
  const items = parseModels(await openPicker(pane, '/model', /Select model/), version);
  const at = items.findIndex((i) => i.cursor);
  const to = items.findIndex((i) => i.name.toLowerCase() === name.toLowerCase());
  if (at < 0 || to < 0) { tmux(['send-keys', '-t', pane, 'Escape']); throw Object.assign(new Error(`${name} isn't in this session's model menu now. Older ones are in Full menu → More models.`), { code: 'no-model' }); }
  const key = to > at ? 'Down' : 'Up';
  for (let i = 0; i < Math.abs(to - at); i++) { tmux(['send-keys', '-t', pane, key]); await sleep(60); }
  await sleep(120);
  tmux(['send-keys', '-t', pane, '-l', 's']);   // this session only
  // Mid-conversation, Claude Code may ask to confirm (the new model re-reads the whole history).
  // That question is Allison's to answer; it shows as a prompt card like any other.
  let confirm = false;
  const c = await waitChrome(pane, (x) => {
    if (x.input.present) return true;
    if ((capture(pane) ?? []).some((l) => /Switch model\?/.test(l))) { confirm = true; return true; }
    return false;
  }, 2500);
  return { ok: !!c?.input.present || confirm, needsConfirm: confirm, model: items[to].name };
}

export async function setEffort(pane: string, target: string, current?: string): Promise<{ ok: boolean }> {
  paneOk(pane);
  const ti = EFFORTS.indexOf(target);
  if (ti < 0) throw new Error('unknown effort level');
  await openPicker(pane, '/effort', /Faster.*Smarter|Effort/);
  // The menu opens at the current level; the status line says which that is.
  const ci = Math.max(0, EFFORTS.indexOf(String(current ?? 'medium')));
  const key = ti > ci ? 'Right' : 'Left';
  for (let i = 0; i < Math.abs(ti - ci); i++) { tmux(['send-keys', '-t', pane, key]); await sleep(60); }
  await sleep(120);
  tmux(['send-keys', '-t', pane, '-l', 's']);
  const c = await waitChrome(pane, (x) => x.input.present, 2500);
  return { ok: !!c?.input.present };
}

// ── Forms: AskUserQuestion and plan approval, answered from the app ─────────────
// Claude Code 2.1.341, read off the screen (2026-12-10):
//  - Each question is a tab ("Ask  Colour   Snacks   Submit"); the cursor starts on option 1.
//  - Single select: arrows to the option, Enter (moves to the next tab).
//  - Multi select: "[ ]" options toggled with Space; a "Next" row after the options, Enter on it.
//  - The last option is "Type something else": moving onto it starts a text field; type, then Enter.
//  - With more than one question there's a Submit tab: "1. Submit answers / 2. Cancel" and a review
//    ("Colour:  Blue"). We check the review against what was asked for before pressing Enter.
//  - Plan approval: numbered options; the last one ("Tell Claude what to change") is a text field too.
const screenText = (pane: string) => (capture(pane) ?? []).join('\n');
const press = async (pane: string, keys: string[], gap = 70) => { for (const k of keys) { tmux(['send-keys', '-t', pane, k]); await sleep(gap); } };
const typeLit = async (pane: string, text: string) => { for (let k = 0; k < text.length; k += CHUNK) { tmux(['send-keys', '-t', pane, '-l', text.slice(k, k + CHUNK)]); await sleep(GAP_MS); } };

export interface FormQ { question: string; header?: string; multiSelect?: boolean; options: { label: string }[] }
export interface FormA { picks: number[]; other?: string } // picks are 1-based option numbers

export async function answerForm(pane: string, qs: FormQ[], answers: FormA[]): Promise<{ ok: boolean; error?: string }> {
  paneOk(pane);
  if (!qs.length || qs.length !== answers.length) throw new Error('answers do not match the questions');
  const scr = screenText(pane);
  if (!scr.includes(qs[0].question.slice(0, 40))) return { ok: false, error: "The question on screen isn't the one you answered. Open the Terminal to check." };
  for (let i = 0; i < qs.length; i++) {
    const q = qs[i], a = answers[i], n = q.options.length;
    const other = (a.other ?? '').replace(/\s+/g, ' ').trim();
    const picks = [...new Set(a.picks.filter((p) => p >= 1 && p <= n))].sort((x, y) => x - y);
    if (!picks.length && !other) return { ok: false, error: `Nothing chosen for "${q.header || q.question}".` };
    if (i > 0) {
      // Wait for this question's tab to be showing.
      const ok = await waitScreen(pane, (t) => t.includes(q.question.slice(0, 40)), 2500);
      if (!ok) return { ok: false, error: `Didn't get to "${q.header || q.question}". Finish in the Terminal.` };
    }
    let at = 1;
    const moveTo = async (k: number) => { await press(pane, Array(Math.max(0, k - at)).fill('Down')); at = k; };
    if (!q.multiSelect) {
      if (other) { await moveTo(n + 1); await sleep(120); await typeLit(pane, other); await sleep(150); }
      else await moveTo(picks[0]);
      await press(pane, ['Enter']);
    } else {
      for (const p of picks) { await moveTo(p); await press(pane, ['Space']); }
      if (other) { await moveTo(n + 1); await sleep(120); await typeLit(pane, other); await sleep(150); }
      await moveTo(n + 2); // "Next"
      await press(pane, ['Enter']);
    }
    await sleep(250);
  }
  if (qs.length > 1) {
    const ok = await waitScreen(pane, (t) => /Submit answers/.test(t), 2500);
    if (!ok) return { ok: false, error: "The Submit step didn't come up. Finish in the Terminal." };
    // Check the review: every header should show what was picked.
    const t = screenText(pane);
    for (let i = 0; i < qs.length; i++) {
      const q = qs[i], a = answers[i];
      const want = [...a.picks.map((p) => q.options[p - 1]?.label), a.other?.trim()].filter(Boolean);
      const line = t.split('\n').find((l) => q.header && l.trim().startsWith(q.header + ':'));
      if (line && !want.every((w) => line.includes(String(w).slice(0, 30)))) return { ok: false, error: `The review shows "${line.trim()}", not what you picked. Nothing was submitted; fix it in the Terminal.` };
    }
    await press(pane, ['Enter']);
  }
  return { ok: true };
}

/** Plan approval and other numbered prompts whose option `n` is a text field ("Tell Claude what to change"). */
export async function answerWithText(pane: string, n: number, text: string): Promise<{ ok: boolean }> {
  paneOk(pane);
  if (!(n >= 1 && n <= 9)) throw new Error('bad option');
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) throw new Error('empty note');
  await press(pane, Array(n - 1).fill('Down'));
  await sleep(120);
  await typeLit(pane, clean);
  await sleep(200);
  await press(pane, ['Enter']);
  return { ok: true };
}

async function waitScreen(pane: string, pred: (t: string) => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (pred(screenText(pane))) return true; await sleep(120); }
  return pred(screenText(pane));
}

// ── Rewind (Esc Esc) to one of her messages ─────────────────────────────────────
// 2.1.341: Esc Esc opens "Rewind" with her messages, cursor on "(current)" at the bottom; ↑ moves up;
// Enter shows what can be restored for that message ("1. Restore conversation", "2. Summarize from
// here", … depending on whether code changed). We walk ↑ until the highlighted line starts like the
// message she clicked, so we never rewind to the wrong one, then hand the options back to the app.
const norm = (s: string) => s.replace(/\s+/g, ' ').replace(/[…]+$/, '').trim();
export async function rewindOpen(pane: string, text: string): Promise<{ ok: boolean; options?: { n: number; label: string }[]; error?: string }> {
  paneOk(pane);
  const want = norm(text).slice(0, 36);
  if (want.length < 3) return { ok: false, error: 'That message is too short to find in the rewind list.' };
  const c0 = chrome(pane);
  if (!c0?.input.present) return { ok: false, error: 'The terminal has a menu open. Close it first.' };
  await press(pane, ['Escape']); await sleep(250); await press(pane, ['Escape']);
  if (!(await waitScreen(pane, (t) => /Rewind/.test(t) && /enter to continue/i.test(t), 2500))) {
    await press(pane, ['Escape']);
    return { ok: false, error: "Rewind didn't open (the agent may be busy, or there's nothing to rewind)." };
  }
  for (let i = 0; i < 80; i++) {
    const sel = (capture(pane) ?? []).map((l) => l.trim()).find((l) => l.startsWith('❯ '));
    if (sel && norm(sel.slice(2)).startsWith(want.slice(0, Math.min(want.length, norm(sel.slice(2)).length)))) {
      await press(pane, ['Enter']);
      if (!(await waitScreen(pane, (t) => /enter to confirm/i.test(t), 2500))) break;
      const opts: { n: number; label: string }[] = [];
      for (const l of capture(pane) ?? []) { const m = l.match(/^\s*(?:❯\s*)?(\d)\.\s+(.+?)\s*$/); if (m) opts.push({ n: Number(m[1]), label: m[2] }); }
      return { ok: true, options: opts };
    }
    await press(pane, ['Up'], 40);
  }
  await rewindCancel(pane);
  return { ok: false, error: "Couldn't find that message in the rewind list. Nothing changed." };
}
export async function rewindChoose(pane: string, n: number): Promise<{ ok: boolean }> {
  paneOk(pane);
  if (!/enter to confirm/i.test(screenText(pane))) throw Object.assign(new Error('The rewind menu has closed. Start again.'), { code: 'gone' });
  if (!(n >= 1 && n <= 9)) throw new Error('bad option');
  await press(pane, [String(n)]);
  await sleep(200);
  if (/enter to confirm/i.test(screenText(pane))) await press(pane, ['Enter']); // digits may only move the cursor
  return { ok: true };
}
export async function rewindCancel(pane: string): Promise<{ ok: boolean }> {
  paneOk(pane);
  for (let i = 0; i < 3 && !chrome(pane)?.input.present; i++) { await press(pane, ['Escape']); await sleep(250); }
  return { ok: !!chrome(pane)?.input.present };
}

const SHELL = /^(-?zsh|-?bash|sh|fish|login)$/;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === 'EPERM'; } };
async function exitClaude(pane: string, pid: number, c: Chrome): Promise<boolean> {
  await sendText(pane, '/exit', { clearLines: c.input.text ? c.input.text.split('\n').length : 0, leaveShell: c.input.shell });
  for (let i = 0; i < 40 && alive(pid); i++) await sleep(250);
  return !alive(pid);
}

/**
 * Restart a session in place: /exit, update Claude Code, start it again in the same pane, so the tmux
 * session (and the focus lock that goes by its name) stays. Claude Code's own /restart refuses while
 * Remote Control is connected, and every crew session has it on.
 * Returns once the start command is typed; the caller watches for the new process.
 */
const UPDATE_CMD = process.env.TERMINUS_UPDATE_CMD ?? 'claude update';
export async function restartSession(pane: string, pid: number, opts: StartOpts): Promise<void> {
  paneOk(pane);
  const c = chrome(pane);
  if (!c?.input.present) throw Object.assign(new Error('A menu is open in its terminal. Close it first.'), { code: 'picker' });
  if (c.input.text) throw Object.assign(new Error("The terminal's own input box has text in it. Move it or clear it first."), { code: 'box-has-text', boxText: c.input.text });
  if (!(await exitClaude(pane, pid, c))) throw new Error('Sent /exit, but it is still running (it may be asking about background work). Check the Terminal.');
  const atShell = () => SHELL.test(tmux(['display-message', '-p', '-t', pane, '#{pane_current_command}']).trim());
  for (let i = 0; i < 20 && !atShell(); i++) await sleep(150);
  if (!atShell()) throw new Error("It quit, but its terminal isn't back at a shell prompt.");
  typeStart(pane, opts);
}
interface StartOpts { resume?: string; model?: string; effort?: string }
function typeStart(target: string, opts: StartOpts) {
  let cmd = AGENT_CMD;
  if (opts.resume && /^[0-9a-f-]{36}$/.test(opts.resume)) {
    cmd += ` --resume ${opts.resume}`;
    // A session-only model or effort isn't kept by --resume; these flags are session-only too.
    if (opts.model && /^[a-z0-9.[\]-]+$/i.test(opts.model)) cmd += ` --model '${opts.model}'`;
    if (opts.effort && EFFORTS.includes(opts.effort)) cmd += ` --effort ${opts.effort}`;
  }
  tmux(['send-keys', '-t', target, '-l', `${UPDATE_CMD}; ${cmd}`]);
  tmux(['send-keys', '-t', target, 'Enter']);
}

/** Start an offline chat's agent again, under the same tmux name so it's the same chat. */
export function wake(name: string, cwd: string, opts: StartOpts) {
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(name)) throw new Error('bad session name');
  if (!existsSync(cwd)) throw new Error("that chat's folder is gone");
  if (!hasSession(name)) { tmux(['new-session', '-d', '-s', name, '-c', cwd]); typeStart(`=${name}:`, opts); return; }
  // Its tmux session is still open (Claude Code quit, the terminal stayed): use a pane that's at a shell prompt.
  const free = tmux(['list-panes', '-s', '-t', `=${name}`, '-F', '#{pane_id} #{pane_current_command}']).trim().split('\n').map((l) => l.split(' ')).find(([, c]) => SHELL.test(c));
  if (!free) throw new Error(`Its terminal (tmux ${name}) is busy with something else.`);
  tmux(['send-keys', '-t', free[0], 'C-u']);
  tmux(['send-keys', '-t', free[0], '-l', `cd '${cwd.replace(/'/g, `'\\''`)}'`]); tmux(['send-keys', '-t', free[0], 'Enter']);
  typeStart(free[0], opts);
}

/** End a Claude Code session: /exit, wait for it to quit, then close its tmux session if nothing else is in it. */
export async function endSession(pane: string, pid: number): Promise<{ ok: boolean; closedTmux?: string }> {
  paneOk(pane);
  const c = chrome(pane);
  if (!c?.input.present) throw Object.assign(new Error('A menu is open in its terminal. Close it first.'), { code: 'picker' });
  if (!(await exitClaude(pane, pid, c))) return { ok: false };
  // Only close the tmux session when this was its only pane and it's back at a shell prompt.
  try {
    const sess = tmux(['display-message', '-p', '-t', pane, '#{session_name}']).trim();
    const panes = tmux(['list-panes', '-s', '-t', `=${sess}`, '-F', '#{pane_current_command}']).trim().split('\n');
    if (panes.length === 1 && SHELL.test(panes[0])) { tmux(['kill-session', '-t', `=${sess}`]); return { ok: true, closedTmux: sess }; }
  } catch { /* already gone */ }
  return { ok: true };
}
