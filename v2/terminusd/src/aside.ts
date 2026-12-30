// Side questions: Claude Code's /btw, asked from the chat while the agent works. Claude Code shows
// the answer only on its own screen (a side panel on a wide terminal, an overlay on a narrow one) and
// never saves it. So terminusd types the question, waits for the answer there, reads it in full, puts the
// terminal back as it was, and keeps question and answer in the chat's archive.

import { capture, sidePanel, chrome } from './screen.ts';
import { sendText, sendKey, resizeWindow, windowSize } from './actions.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ASK_MS = 90_000;

/** What the terminal shows of the newest side question: still answering, or the answer so far. */
export function readAside(lines: string[]): { where: 'panel' | 'overlay'; answering: boolean; done: boolean; cut: boolean; rows: string[]; width: number } | null {
  const p = sidePanel(lines);
  if (p) {
    const L = p.right.map((l) => l.replace(/\s+$/, ''));
    // The panel's own box sits between its last two rules; its key help is under them.
    let rule = -1; for (let i = L.length - 1; i >= 0; i--) if (/^[─━]{10,}$/.test(L[i].trim())) { rule = i; } else if (rule >= 0 && rule - i > 3) break;
    if (rule < 0 || !L.some((l) => /Ask a side question/.test(l))) return null;
    const body = L.slice(1, rule), help = L.slice(rule).join(' ');
    let q = -1; body.forEach((l, i) => { if (l.startsWith('❯ ')) q = i; });
    const a = body.findIndex((l, i) => i > q && /^⏺ /.test(l));
    const cut = body.some((l) => /^\s*(↑ \d+ more|↓ \d+ more)/.test(l));
    const rows = a < 0 ? [] : body.slice(a).filter((l) => !/^\s*(↑ \d+ more|↓ \d+ more)/.test(l)).map((l) => l.slice(2));
    const answering = body.some((l, i) => i > q && /^\S? ?Answering…/.test(l.trim())) || /esc to stop/.test(help);
    return { where: 'panel', answering, done: !answering && rows.length > 0, cut, rows, width: p.width - 2 };
  }
  const L = lines.map((l) => l.replace(/\s+$/, ''));
  let top = -1; L.forEach((l, i) => { if (/^▔{20,}/.test(l)) top = i; });
  if (top < 0) return null;
  // Past questions are listed above the newest one, all at the same indent (2, or 4 before 2.1.33x); its answer sits 2 further in.
  let q = -1, pad = 0; for (let i = top + 1; i < L.length; i++) { const m = L[i].match(/^( {2,4})\/btw\b/); if (m && (!pad || m[1].length === pad)) { q = i; pad = m[1].length; } }
  if (q < 0) return null;
  let end = L.length; for (let i = L.length - 1; i > q; i--) if (L[i].search(/\S/) === pad && /(esc to|to dismiss|to scroll)/i.test(L[i])) { end = i; break; }
  if (end > 0 && L[end - 1]?.search(/\S/) === pad && /to scroll/.test(L[end - 1])) end--;
  const help = L.slice(end).join(' ');
  const width = lines[top].trim().length - pad - 2;
  const body = L.slice(q + 1, end);
  const answering = body.some((l) => /^\S Answering…/.test(l.trim()));
  const rows = body.map((l) => l.replace(/\s+[↑↓]$/, '').slice(pad + 2));
  while (rows.length && !rows[0].trim()) rows.shift();
  return { where: 'overlay', answering, done: !answering && rows.some((l) => l.trim()), cut: /to scroll/.test(help) || body.some((l) => /\s[↑↓]$/.test(l)), rows, width };
}

/** Undo the terminal's line wrapping, so the answer reads as text and Markdown lists survive. */
export function unwrap(rows: string[], width: number): string {
  const out: string[] = [];
  const box = /[│┌├└┬┼┴─]{2,}|^\s*│/;
  let table = false;
  const full = Math.max(width - 6, ...rows.filter((l) => !box.test(l)).map((l) => l.trimEnd().length));
  for (let i = 0; i < rows.length; i++) {
    const l = rows[i].replace(/\s+$/, '');
    if (box.test(l) !== table) { table = !table; out.push('```'); }
    const prev = rows[i - 1]?.replace(/\s+$/, '') ?? '';
    const first = l.trim().split(' ')[0] ?? '';
    // It was wrapped if this line's first word wouldn't have fitted on the end of the last one.
    if (!table && prev.trim() && l.trim() && !box.test(prev) && !/^\s*([-*•]|\d+[.)])\s/.test(l) && prev.length + 1 + first.length > full) out[out.length - 1] += ' ' + l.trim();
    else out.push(l);
  }
  if (table) out.push('```');
  return out.join('\n').trim();
}

export interface Aside { q: string; at: number; phase: 'asking' | 'reading'; cancel?: boolean }
export const asides = new Map<string, Aside>(); // session id -> the question being answered

/** Ask it and wait. Runs under the pane's lock: until it's answered, keys would land in the side panel. */
export async function askAside(pane: string, sid: string, question: string, prep: { clearLines?: number; leaveShell?: boolean } = {}): Promise<{ answer?: string; stopped?: boolean; error?: string }> {
  const job: Aside = { q: question, at: Date.now(), phase: 'asking' };
  asides.set(sid, job);
  const look = () => { const l = capture(pane); return l ? readAside(l) : null; };
  try {
    await sendText(pane, '/btw ' + question.replace(/\s*\n\s*/g, ' '), prep);
    let r: ReturnType<typeof look> = null, seen = 0;
    while (Date.now() - job.at < ASK_MS) {
      await sleep(250);
      r = look();
      if (r?.answering) seen = Date.now();
      if (job.cancel) { if (r) sendKey(pane, 'Escape'); await tidy(pane, r?.where); return { stopped: true }; }
      if (r?.done && (seen || Date.now() - job.at > 2500)) { await sleep(200); r = look() ?? r; if (r.done) break; } // drawn in full
      if (seen && !r && Date.now() - seen > 3000) return { error: 'It was closed in the terminal before Terminus could read the answer.' };
      if (!seen && !r && Date.now() - job.at > 12_000) return { error: "Claude Code didn't open the side question. Check the Terminal." };
    }
    if (!r?.done) { await tidy(pane, r?.where); return { error: 'No answer after 90 seconds.' }; }
    job.phase = 'reading';
    // The overlay doesn't always say when more is below, so any answer that could fill it is read tall.
    if (r.cut || (r.where === 'overlay' && r.rows.length >= 7)) r = await readTall(pane, look) ?? r;
    const answer = unwrap(r.rows, r.width) + (r.cut ? '\n\n(The rest is on the Terminal: it was too long to read from the screen.)' : '');
    await tidy(pane, r.where);
    return { answer };
  } finally { asides.delete(sid); }
}

/** A long answer scrolls inside its panel. Make the window tall for a moment, read it, and put the size back. */
async function readTall(pane: string, look: () => ReturnType<typeof readAside>) {
  const was = windowSize(pane);
  let best: ReturnType<typeof readAside> = null;
  try {
    for (const h of [160, 500]) {
      resizeWindow(pane, { ...was, rows: h });
      // Claude Code redraws in steps: take the screen only once it has stopped changing.
      let last = '';
      for (let i = 0; i < 14; i++) {
        await sleep(150);
        const r = look(), now = r?.done ? r.rows.join('\n') : '';
        if (r?.done && now === last && i > 2) { best = r; if (!r.cut) return r; if (i > 6) break; }
        last = now;
      }
    }
    return best;
  } finally { resizeWindow(pane, was, true); await sleep(150); }
}

/** Close the overlay, or leave the side panel and fold it away, so the agent's own input box has the keyboard. */
async function tidy(pane: string, where?: 'panel' | 'overlay') {
  if (!where) return;
  const open = () => { const l = capture(pane); return l ? readAside(l) ?? (sidePanel(l) ? { where: 'panel' } : null) : null; };
  if (open()) sendKey(pane, 'Escape');
  await sleep(250);
  if (where === 'panel' && open()?.where === 'panel') {
    const c = chrome(pane);
    if (c?.input.present && !c.input.text) { await sendText(pane, '/btw'); await sleep(200); } // "/btw to hide"
  }
}
