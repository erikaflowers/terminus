// The only part of terminusd that changes anything: it types into tmux panes and starts sessions,
// exactly as Allison would from a terminal. Sessions stay ordinary tmux sessions, so Terminus 1,
// `attach <name>` from any terminal and the reboot restore all keep working alongside this.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { TMUX } from './scan.ts';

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
  const txt = tmux(['capture-pane', '-p', '-t', pane, '-S', '-30']);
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

export function tmuxVersion() {
  try { return execFileSync(TMUX, ['-V'], { encoding: 'utf8' }).trim(); } catch { return ''; }
}
