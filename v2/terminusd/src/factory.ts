// The Factory: one view of everything across the Mini that is waiting on Allison, everything in
// flight, and everything queued for the crew. Sources:
//  - live Claude Code sessions (scan.ts + transcript.ts): prompts on screen, turns that ended
//  - open pull requests on her GitHub account (gh CLI, cached; refreshed every few minutes)
//  - unticked inbox items on the project cards (the board's own checkout, read only)
// Nothing here writes anywhere. The actions on the page go through the normal session endpoints.

import { execFile } from 'node:child_process';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { redact } from './redact.ts';

const GH = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'].find(existsSync) ?? 'gh';
const OWNER = process.env.TERMINUS_GH_OWNER ?? 'erikaflowers';
const BOARD = process.env.TERMINUS_BOARD_DIR ?? join(homedir(), '.local', 'share', 'projects-board', 'matilda', 'projects');

function run(cmd: string, args: string[], ms = 20000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: ms, maxBuffer: 4 << 20, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}

// ── Pull requests ────────────────────────────────────────────────────────────
export interface PR {
  url: string; repo: string; number: number; title: string; draft: boolean;
  createdAt: string; updatedAt: string; branch?: string;
  checks?: 'pass' | 'fail' | 'pending' | 'none'; mergeable?: string; review?: string;
  size?: { add: number; del: number; files: number };
}
export const prs: { list: PR[]; at: number; error?: string; running: boolean } = { list: [], at: 0, running: false };

function rollup(r: any[]): PR['checks'] {
  if (!Array.isArray(r) || !r.length) return 'none';
  const st = r.map((c) => String(c.conclusion || c.state || c.status || '').toUpperCase());
  if (st.some((x) => /FAIL|ERROR|CANCEL|TIMED_OUT|ACTION_REQUIRED/.test(x))) return 'fail';
  if (st.some((x) => /PENDING|QUEUED|IN_PROGRESS|EXPECTED|^$/.test(x))) return 'pending';
  return 'pass';
}

export async function refreshPRs(): Promise<void> {
  if (prs.running) return;
  prs.running = true;
  try {
    const raw = JSON.parse(await run(GH, ['search', 'prs', '--owner', OWNER, '--state', 'open', '--limit', '60',
      '--json', 'repository,number,title,url,isDraft,createdAt,updatedAt']));
    const list: PR[] = raw.map((p: any) => ({
      url: p.url, repo: p.repository?.name ?? '', number: p.number, title: redact(String(p.title ?? '')),
      draft: !!p.isDraft, createdAt: p.createdAt, updatedAt: p.updatedAt,
    }));
    // Details per repo (checks, mergeable, size). One call per repo that has open PRs.
    const repos = [...new Set(list.map((p) => p.repo))];
    await Promise.all(repos.map(async (r) => {
      try {
        const d = JSON.parse(await run(GH, ['pr', 'list', '-R', `${OWNER}/${r}`, '--state', 'open', '--limit', '50',
          '--json', 'number,headRefName,mergeable,reviewDecision,statusCheckRollup,additions,deletions,changedFiles']));
        for (const x of d) {
          const p = list.find((y) => y.repo === r && y.number === x.number);
          if (!p) continue;
          p.branch = x.headRefName; p.mergeable = x.mergeable; p.review = x.reviewDecision || undefined;
          p.checks = rollup(x.statusCheckRollup);
          p.size = { add: x.additions ?? 0, del: x.deletions ?? 0, files: x.changedFiles ?? 0 };
        }
      } catch { /* details are a bonus */ }
    }));
    prs.list = list; prs.at = Date.now(); prs.error = undefined;
  } catch (e: any) {
    prs.error = /auth|login/i.test(String(e?.message)) ? 'gh is not signed in' : 'could not reach GitHub';
  } finally { prs.running = false; }
}

// ── Card inboxes ─────────────────────────────────────────────────────────────
export interface Ask { card: string; title: string; state: string; n: number; text: string; by?: string; date?: string }
let cardCache: { key: string; asks: Ask[]; cards: number } = { key: '', asks: [], cards: 0 };

export function cardAsks(): { asks: Ask[]; cards: number; error?: string } {
  let files: string[];
  try { files = readdirSync(BOARD).filter((f) => f.endsWith('.md') && f !== 'README.md'); } catch { return { asks: [], cards: 0, error: 'board checkout not found' }; }
  const key = files.map((f) => { try { return f + statSync(join(BOARD, f)).mtimeMs; } catch { return f; } }).join('|');
  if (key === cardCache.key) return cardCache;
  const asks: Ask[] = [];
  for (const f of files) {
    let txt = '';
    try { txt = readFileSync(join(BOARD, f), 'utf8'); } catch { continue; }
    const fm = txt.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
    const title = fm.match(/^title:\s*(.+)$/m)?.[1]?.trim() ?? f.replace(/\.md$/, '');
    const state = fm.match(/^state:\s*(\w+)/m)?.[1] ?? 'idea';
    const at = txt.search(/^## Inbox\s*$/m);
    const inbox = at < 0 ? '' : txt.slice(at).split('\n').slice(1).join('\n').split(/^## /m)[0];
    let n = 0;
    for (const line of inbox.split('\n')) {
      const m = line.match(/^- \[( |x)\]\s+(.*)$/i);
      if (!m) continue;
      n++;
      if (m[1].toLowerCase() === 'x') continue;
      const tail = m[2].match(/\s+—\s+([^,—]+),\s*(\d{4}-\d{2}-\d{2})\s*$/);
      asks.push({ card: f.replace(/\.md$/, ''), title, state, n, text: redact((tail ? m[2].slice(0, tail.index) : m[2]).trim()), by: tail?.[1]?.trim(), date: tail?.[2] });
    }
  }
  asks.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  cardCache = { key, asks, cards: files.length };
  return cardCache;
}

// ── Reading a finished turn ──────────────────────────────────────────────────
/** Did the agent end its turn by asking Allison something? */
export function asksSomething(tail?: string): boolean {
  if (!tail) return false;
  const end = tail.slice(-500);
  return /\?\s*(\*\*)?\s*$/.test(end.trim()) || /\bGo\s*\/\s*No[- ]go\b/i.test(end) || /\?\s*\n/.test(end.split('\n').slice(-4).join('\n')) ||
    /\b(want me to|should I|shall I|your call|let me know|which (one|do you)|confirm)\b/i.test(end.split('\n').slice(-3).join('\n'));
}
