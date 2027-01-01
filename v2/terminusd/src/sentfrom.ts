// Which device a message came from, told to the agent with that message (server.ts, focusNote). A send
// through Terminus is remembered here for a few minutes; the prompt hook hands over the words Claude Code
// got, and a match gives the line. Words typed straight into a terminal match nothing, so they get no line.
// In memory only.

const KEEP = 30 * 60_000; // a message sent while the agent works can wait this long to be read
const sent = new Map<string, { text: string; at: number; line: string }[]>();
const norm = (t: unknown) => String(t ?? '').replace(/\s+/g, ' ').trim();

/** The line for a device: `who` is its tailnet name, `ua` the browser's own description, `alert` an answer given on a phone alert. */
export function deviceLine(who: string, ua = '', alert = false): string {
  const isPhone = /iPhone|Android.*Mobile/i.test(ua) || /^iphone/i.test(who);
  const app = /TerminusApp|Electron\//.test(ua) ? 'the Terminus app' : /Mozilla/.test(ua) ? 'a browser' : '';
  if (isPhone) return `Terminus device: Allison sent this from her phone (${alert ? 'answering an alert' : app || 'Terminus'}). Write back like a text message: the answer first, a few short sentences, no tables, headings or long code. Still say every warning and every decision she has to make. Offer the detail instead of writing it out. This is about how you write, not how carefully you work.`;
  if (who === 'local' && !app) return ''; // a script on this machine
  return `Terminus device: Allison sent this from ${who === 'local' ? 'this machine' : `her computer, ${who}`}${app ? ` (${app})` : ''}.`;
}

/** Remember a send. Returns a way to forget it, for a send that failed. */
export function remember(chat: string, text: string, line: string): () => void {
  const L = (sent.get(chat) ?? []).filter((x) => Date.now() - x.at < KEEP).slice(-20);
  const e = { text: norm(text), at: Date.now(), line };
  L.push(e); sent.set(chat, L);
  return () => { const now = sent.get(chat); if (now) sent.set(chat, now.filter((x) => x !== e)); };
}

/** The line for a prompt Claude Code just got, or nothing. Messages that waited can arrive joined: the newest match wins. */
export function take(chat: string, prompt: unknown): string {
  const L = (sent.get(chat) ?? []).filter((x) => Date.now() - x.at < KEEP), raw = String(prompt ?? ''), p = norm(raw);
  if (!p || !L.length) return '';
  const rows = new Set(raw.split(/\r?\n/).map(norm));
  const hit = L.filter((x) => p === x.text || rows.has(x.text) || (x.text.length >= 20 && p.includes(x.text.slice(0, 200))));
  if (!hit.length) return '';
  sent.set(chat, L.filter((x) => !hit.includes(x)));
  return hit[hit.length - 1].line;
}
