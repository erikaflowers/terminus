// Finds what's running on the host: every tmux pane, and which of them are Claude Code sessions.
// Claude Code writes ~/.claude/sessions/<pid>.json for each live session, including its tmux
// pane, status and session id. Only those .json files are read; the .key files next to them
// are credentials and are never opened.

import { readdirSync, readFileSync, readlinkSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, basename } from 'node:path';
import { homedir } from 'node:os';
import { chrome } from './screen.ts';

const HOME = homedir();
const SESSIONS_DIR = join(HOME, '.claude', 'sessions');
export const PROJECTS_DIR = join(HOME, '.claude', 'projects');

export interface Pane {
  paneId: string;      // %8
  session: string;     // tmux session name
  window: string;      // window index
  windowName: string;
  pid: number;
  command: string;
  path: string;
  attached: boolean;
  title?: string;      // what the program in it calls its window
}

export interface ClaudeSession {
  engine?: 'codex';    // unset = Claude Code. Codex sessions come from codex.ts and are view only
  id: string;          // Claude Code session id
  pid: number;
  paneId?: string;
  tmuxSession?: string;
  cwd: string;
  status: string;      // idle | busy | … as Claude Code reports it
  version?: string;
  name?: string;
  startedAt?: number;
  transcript?: string; // path to the .jsonl
  agent: string;       // display name: "Renner", "Lee (newsite)", or the tmux name
  agentKey: string;    // "renner", used for color
  group: string;
  waiting: boolean;    // a permission prompt is on screen
  menu?: boolean;      // a menu she opened (/model, /config, /resume …) has the keyboard; not a question
  restarting?: Restarting; // set by restart.ts while the session is being restarted
}
export interface Restarting { step: 'exiting' | 'updating' | 'failed'; error?: string }

function sh(cmd: string, args: string[]): string {
  try { return execFileSync(cmd, args, { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { return ''; }
}

export const TMUX = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'].find(existsSync) ?? 'tmux';

export function listPanes(): Pane[] {
  const sep = '<|>'; // plain text: tmux escapes control characters when no UTF-8 locale is set (launchd)
  const fmt = ['#{pane_id}', '#{session_name}', '#{window_index}', '#{window_name}', '#{pane_pid}', '#{pane_current_command}', '#{pane_current_path}', '#{session_attached}', '#{pane_title}'].join(sep);
  return sh(TMUX, ['list-panes', '-a', '-F', fmt]).split('\n').filter((l) => l.split(sep).length >= 9).map((l) => {
    const [paneId, session, window, windowName, pid, command, path, att, ...title] = l.split(sep);
    return { paneId, session, window, windowName, pid: Number(pid), command, path: path.replace(HOME, '~'), attached: att !== '0', title: title.join(sep) };
  });
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === 'EPERM'; } };

const transcriptCache = new Map<string, string>();
function findTranscript(id: string, cwd: string): string | undefined {
  const hit = transcriptCache.get(id);
  if (hit && existsSync(hit)) return hit;
  // Claude Code names the folder after the cwd with every non-alphanumeric character turned into "-".
  const guess = join(PROJECTS_DIR, cwd.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`);
  if (existsSync(guess)) { transcriptCache.set(id, guess); return guess; }
  for (const d of readdirSync(PROJECTS_DIR)) {
    const p = join(PROJECTS_DIR, d, `${id}.jsonl`);
    if (existsSync(p)) { transcriptCache.set(id, p); return p; }
  }
  return undefined;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function identify(cwd: string, tmuxSession?: string): { agent: string; agentKey: string; group: string } {
  const m = cwd.match(/\/agent-([a-z0-9]+)(?:\/|$)/i);
  if (m) {
    const key = m[1].toLowerCase();
    const copy = tmuxSession && tmuxSession.toLowerCase().startsWith(key + '-') ? tmuxSession.slice(key.length + 1) : '';
    return { agent: cap(key) + (copy ? ` (${copy})` : ''), agentKey: key, group: 'Crew' };
  }
  const name = tmuxSession || basename(cwd);
  return { agent: name, agentKey: name.toLowerCase(), group: basename(cwd) };
}

// A permission or choice prompt on screen means the session is waiting on a human.
// The pane text is only pattern-matched here; it is never stored or sent anywhere.
const WAIT_RE = /(Do you want to |Would you like to |❯ 1\. |Enter to select|Esc to cancel|Press Enter to continue|\(y\/n\))/;
function waitingOnHuman(paneId?: string): boolean {
  if (!paneId) return false;
  const txt = sh(TMUX, ['capture-pane', '-p', '-t', paneId, '-S', '-20']);
  if (!WAIT_RE.test(txt)) return false;
  // A numbered list in the agent's own reply looks the same. While the input box is on screen, nothing is being asked.
  return !chrome(paneId)?.input.present;
}

function yesNoOnScreen(paneId?: string): boolean {
  return !!paneId && /^\s*❯?\s*1\.\s+Yes\b/m.test(sh(TMUX, ['capture-pane', '-p', '-t', paneId]));
}

/** The Claude Code version a new session would start on (the installed one, not the newest released). */
export function installedVersion(): string | undefined {
  try { return basename(readlinkSync(join(HOME, '.local', 'bin', 'claude'))).match(/^\d+\.\d+\.\d+$/)?.[0]; } catch { return undefined; }
}

export function listClaude(panes: Pane[]): ClaudeSession[] {
  let files: string[] = [];
  try { files = readdirSync(SESSIONS_DIR).filter((f) => /^\d+\.json$/.test(f)); } catch { return []; }
  const paneIds = new Set(panes.map((p) => p.paneId));
  const out: ClaudeSession[] = [];
  for (const f of files) {
    let d: any;
    try { d = JSON.parse(readFileSync(join(SESSIONS_DIR, f), 'utf8')); } catch { continue; }
    if (!d?.pid || !d?.sessionId || !alive(d.pid)) continue;
    if (d.entrypoint === 'sdk-cli') continue; // a one-off `claude -p`: nobody to talk to, and not a chat
    const tm = typeof d.tmux === 'string' ? d.tmux : '';
    const paneId = tm.includes('.') ? tm.slice(tm.lastIndexOf('.') + 1) : undefined;
    const pane = panes.find((p) => p.paneId === paneId);
    const tmuxSession = pane?.session ?? (tm ? tm.split(':')[0] : undefined);
    const cwd = String(d.cwd ?? '');
    const who = identify(cwd, tmuxSession);
    // Newer Claude Code reports "waiting" for its own menus too, with this reason (seen on 2.1.355).
    // A yes/no dialog ("Switch model?") has the same reason, but that one is a question for her.
    const menu = d.status === 'waiting' && d.waitingFor === 'dialog open' && !yesNoOnScreen(paneId);
    out.push({
      id: d.sessionId,
      pid: d.pid,
      paneId: paneId && paneIds.has(paneId) ? paneId : undefined,
      tmuxSession,
      cwd: cwd.replace(HOME, '~'),
      status: String(d.status ?? 'unknown'),
      version: d.version,
      name: d.name,
      startedAt: d.startedAt,
      transcript: findTranscript(d.sessionId, cwd),
      ...who,
      // Claude Code reports "waiting" itself when a prompt is up; the screen check catches older versions.
      waiting: !menu && (d.status === 'waiting' || (d.status !== 'busy' && waitingOnHuman(paneId))),
      menu,
    });
  }
  return out.sort((a, b) => a.group.localeCompare(b.group) || a.agent.localeCompare(b.agent));
}
