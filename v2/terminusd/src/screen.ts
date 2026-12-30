// The live screen of a Claude Code pane: what Terminus 1 shows raw. Used for two things:
// 1. Reading Claude Code's own bottom chrome (input box, permission mode, spinner, notices) so the
//    app's composer can show the same state.
// 2. The Terminal drawer: a colour copy of the visible screen, for anything the app doesn't do
//    natively (pickers like /model and /config, rewind, /resume ...). Keys go back via actions.ts.
// Nothing is stored. Every line goes through redact() before it leaves the host.

import { spawnSync } from 'node:child_process';
import { TMUX } from './scan.ts';
import { redact } from './redact.ts';

const ESC_RE = /\x1b\[[0-9;:?]*[A-Za-z]/g;
const strip = (s: string) => s.replace(ESC_RE, '').replace(/\x1b[()][A-Z0-9]/g, '');

export function capture(pane: string, ansi = false): string[] | null {
  if (!/^%\d+$/.test(pane)) return null;
  const r = spawnSync(TMUX, ['capture-pane', '-p', '-N', ...(ansi ? ['-e'] : []), '-t', pane], { encoding: 'utf8', timeout: 3000 });
  if (r.status !== 0) return null;
  // Links come through as OSC 8 sequences; keep their text only.
  return r.stdout.replace(/\x1b\]8;[^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/\n$/, '').split('\n');
}

// Characters that take two columns. Enough to find a column on a line that has emoji or CJK in it.
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60]|\p{Emoji_Presentation}/u;
function atColumn(l: string, col: number): number {
  let x = 0, i = 0;
  for (const ch of l) { if (x >= col) break; x += WIDE.test(ch) ? 2 : ch === '\ufe0f' || ch === '\u200d' ? 0 : 1; i += ch.length; }
  if (l[i] === '│') return i;
  for (const d of [1, -1, 2, -2]) if (l[i + d] === '│') return i + d;
  return -1;
}
/**
 * On a wide terminal Claude Code can dock a panel on the right (/btw, /diff). Its first line ends in ✕ and a
 * vertical rule runs down its left side. Returns the lines without it, and the panel's own lines.
 */
export function sidePanel(lines: string[]): { left: string[]; right: string[]; width: number } | null {
  const top = lines.findIndex((l) => l.trim());
  const head = lines[top]?.replace(/\s+$/, '') ?? '';
  if (!/│.*✕$/.test(head)) return null;
  const at = head.lastIndexOf('│');
  let col = 0; for (const ch of head.slice(0, at)) col += WIDE.test(ch) ? 2 : 1;
  const left: string[] = [], right: string[] = [];
  let miss = 0;
  for (let i = 0; i < lines.length; i++) {
    const k = i < top ? -1 : atColumn(lines[i], col);
    if (k < 0) { left.push(lines[i]); if (i >= top && ++miss && right.length) { left.push(...lines.slice(i + 1)); break; } continue; }
    left.push(lines[i].slice(0, k)); right.push(lines[i].slice(k + 1).replace(/^ /, ''));
  }
  return right.length > 5 ? { left, right, width: head.length - at - 1 } : null;
}

export interface Chrome {
  input: { present: boolean; text: string; shell: boolean; suggestion?: string };
  mode?: { id: string; label: string };    // bypass | auto | manual | acceptEdits | plan | default
  spinner?: string;                        // "Simmering… (29s · ↓ 2.6k tokens)"
  notice?: string;                         // "✔ Update installed · Restart to update"
  picker: boolean;                         // a menu or dialog has the keyboard (pickers, AskUserQuestion, permission prompts)
  hint?: string;                           // the picker's own key help line
}

// A full-width rule. Claude Code may print the session's name inside the top one: "──── my-task ─".
const RULE = /^(?=.{30,})[─━]{4,}(?: [^─━]{1,80} [─━]+)?\s*$/;
const MODES: [RegExp, string][] = [
  [/bypass permissions on/i, 'bypass'], [/auto mode on/i, 'auto'], [/manual mode on/i, 'manual'],
  [/accept edits on/i, 'acceptEdits'], [/plan mode on/i, 'plan'],
];

/** Read Claude Code's bottom chrome from plain screen lines. */
/** Split a line into what's typed and what's dim (Claude Code's suggested next prompt is drawn dim). */
function undim(ansiLine: string): { typed: string; dim: string } {
  let typed = '', dim = '', isDim = false, last = 0;
  const re = /\x1b\[([0-9;:]*)m|\x1b\[[0-9;:?]*[A-Za-z]/g;
  let m: RegExpExecArray | null;
  const take = (t: string) => { if (isDim) dim += t; else typed += t; };
  while ((m = re.exec(ansiLine))) {
    take(ansiLine.slice(last, m.index)); last = re.lastIndex;
    if (m[1] !== undefined) for (const p of (m[1] || '0').split(/[;:]/).map(Number)) { if (p === 2) isDim = true; else if (p === 0 || p === 22) isDim = false; }
  }
  take(ansiLine.slice(last));
  return { typed, dim };
}

export function parseChrome(lines: string[], ansi?: string[]): Chrome {
  const L = (sidePanel(lines)?.left ?? lines).map((l) => l.replace(/\s+$/, ''));
  let last = L.length - 1;
  while (last > 0 && !L[last].trim()) last--;
  // The input box sits between the last two full-width rules.
  let bottom = -1, top = -1;
  for (let i = last; i >= Math.max(0, last - 40); i--) if (RULE.test(L[i].trim())) { if (bottom < 0) bottom = i; else { top = i; break; } }
  const c: Chrome = { input: { present: false, text: '', shell: false }, picker: false };
  if (top >= 0 && bottom > top && /^[❯!>]/.test(L[top + 1] ?? '')) {
    const box = L.slice(top + 1, bottom);
    c.input.present = true;
    c.input.shell = box[0].startsWith('!');
    let text = box.map((l, k) => (k === 0 ? l.slice(1) : l)).map((l) => l.replace(/^ {1,2}/, '')).join('\n').trim();
    if (ansi) {
      // Leave out dim text: the placeholder and Claude Code's suggested next prompt aren't typed text.
      const parts = ansi.slice(top + 1, bottom).map(undim);
      const typed = parts.map((p, k) => (k === 0 ? p.typed.replace(/^\s*[❯!>]/, '') : p.typed)).map((l) => l.replace(/^ {1,2}/, '')).join('\n').trim();
      const dim = parts.map((p) => p.dim).join(' ').trim();
      if (dim && !typed && !/^Try "/.test(dim)) c.input.suggestion = dim;
      text = typed;
    }
    if (/^Try "[^"]*"$/.test(text)) text = ''; // the placeholder
    c.input.text = text;
    const below = L.slice(bottom + 1, last + 1).map((l) => l.trim()).filter(Boolean);
    for (const l of below) for (const [re, id] of MODES) if (re.test(l)) c.mode = { id, label: l.replace(/\s*\(shift\+tab to cycle\)\s*/i, '').replace(/^[⏵⏸▶︎\s]+/, '').replace(/ on$/, '') };
    if (!c.mode) c.mode = { id: 'default', label: 'default' };
    const above = L.slice(Math.max(0, top - 6), top);
    for (let j = above.length - 1; j >= 0; j--) {
      const t = above[j].trim();
      if (/^[✻✽✶✳✢·*⏺]?\s*\S+…\s*\(/.test(t) || /^[✻✽✶✳✢·*]\s+\S+…/.test(t)) { c.spinner = t.replace(/^[✻✽✶✳✢·*]\s*/, ''); break; }
    }
    const n = L.slice(Math.max(0, top - 2), top + 1).map((l) => l.trim()).find((l) => /Restart to update|Update installed|update available/i.test(l));
    if (n) c.notice = n.replace(/^.*?(✔|✓)/, '$1').trim();
  } else {
    // No input box: a menu, a dialog or a full-screen view has the keyboard.
    c.picker = true;
    const tail = L.slice(Math.max(0, last - 4), last + 1).map((l) => l.trim()).reverse();
    c.hint = tail.find((l) => /(esc|enter|↑|←|tab) to /i.test(l)) || undefined;
  }
  return c;
}

/** Plain lines of the pane (for parsing). */
export function chrome(pane: string): Chrome | null {
  const ansi = capture(pane, true);
  return ansi ? parseChrome(ansi.map(strip), ansi) : null;
}

// ── ANSI → HTML for the Terminal drawer ─────────────────────────────────────────
const BASE16 = ['#1e1e1e', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5',
  '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'];
function xterm(n: number): string {
  if (n < 16) return BASE16[n];
  if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})`; }
  const i = n - 16, r = Math.floor(i / 36), g = Math.floor(i / 6) % 6, b = i % 6;
  const c = (x: number) => (x ? 55 + x * 40 : 0);
  return `rgb(${c(r)},${c(g)},${c(b)})`;
}
const escH = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

interface Sgr { fg?: string; bg?: string; b?: boolean; d?: boolean; i?: boolean; u?: boolean; r?: boolean }
function applySgr(st: Sgr, params: number[]) {
  for (let k = 0; k < params.length; k++) {
    const p = params[k];
    if (p === 0) { for (const key of Object.keys(st)) delete (st as any)[key]; }
    else if (p === 1) st.b = true; else if (p === 2) st.d = true; else if (p === 3) st.i = true; else if (p === 4) st.u = true; else if (p === 7) st.r = true;
    else if (p === 22) { st.b = false; st.d = false; } else if (p === 23) st.i = false; else if (p === 24) st.u = false; else if (p === 27) st.r = false;
    else if (p >= 30 && p <= 37) st.fg = BASE16[p - 30]; else if (p >= 90 && p <= 97) st.fg = BASE16[p - 82];
    else if (p >= 40 && p <= 47) st.bg = BASE16[p - 40]; else if (p >= 100 && p <= 107) st.bg = BASE16[p - 92];
    else if (p === 39) delete st.fg; else if (p === 49) delete st.bg;
    else if (p === 38 || p === 48) {
      let col: string | undefined;
      if (params[k + 1] === 5) { col = xterm(params[k + 2] ?? 0); k += 2; }
      else if (params[k + 1] === 2) { col = `rgb(${params[k + 2] ?? 0},${params[k + 3] ?? 0},${params[k + 4] ?? 0})`; k += 4; }
      if (p === 38) st.fg = col; else st.bg = col;
    }
  }
}
function style(st: Sgr): string {
  let fg = st.fg, bg = st.bg;
  if (st.r) { [fg, bg] = [bg ?? 'var(--term-bg)', fg ?? 'var(--term-fg)']; }
  const css: string[] = [];
  if (fg) css.push(`color:${fg}`); if (bg) css.push(`background:${bg}`);
  if (st.b) css.push('font-weight:700'); if (st.d) css.push('opacity:.6'); if (st.i) css.push('font-style:italic'); if (st.u) css.push('text-decoration:underline');
  return css.join(';');
}

/** One screen line with colours as HTML spans. If redaction changes the line, colours are dropped for it. */
export function lineToHtml(line: string, st: Sgr): string {
  const plain = strip(line);
  const safe = redact(plain);
  if (safe !== plain) return escH(safe);
  let out = '', last = 0, cur = style(st);
  const flush = (txt: string) => { if (!txt) return; out += cur ? `<span style="${cur}">${escH(txt)}</span>` : escH(txt); };
  const re = /\x1b\[([0-9;:]*)m|\x1b\[[0-9;:?]*[A-Za-z]|\x1b[()][A-Z0-9]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    flush(line.slice(last, m.index)); last = re.lastIndex;
    if (m[1] !== undefined) { applySgr(st, (m[1] || '0').split(/[;:]/).map((x) => Number(x) || 0)); cur = style(st); }
  }
  flush(line.slice(last));
  return out;
}

export function screenHtml(pane: string): { rows: string[]; chrome: Chrome } | null {
  const ansi = capture(pane, true);
  if (!ansi) return null;
  const st: Sgr = {};
  const rows = ansi.map((l) => lineToHtml(l, st));
  while (rows.length && !strip(ansi[rows.length - 1]).trim()) { rows.pop(); ansi.pop(); }
  return { rows, chrome: parseChrome(ansi.map(strip), ansi) };
}
