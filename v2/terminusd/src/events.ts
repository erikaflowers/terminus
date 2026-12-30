// The event feed. Claude Code hooks (scripts/terminus-hook.sh, async, so they never slow a session)
// POST each event here from this machine. terminusd keeps a short in-memory log per session (never
// on disk), rescans at once, and pushes a small notice to every open app over Server-Sent Events, so
// pages refresh the moment something happens instead of on the next poll. Scans and transcripts stay
// the source of truth; the hooks only say "look now" and add a few facts the files don't carry
// (notification text, background tasks at Stop).

import type { IncomingMessage, ServerResponse } from 'node:http';
import { redact } from './redact.ts';

export interface HookEv { t: number; event: string; sid: string; type?: string; text?: string; agentId?: string; agentType?: string; bg?: any[] }

const LOG_MAX = 60;
const log = new Map<string, HookEv[]>();
export const facts = new Map<string, { notice?: { type: string; text: string; t: number }; bg?: { list: any[]; t: number }; lastEvent?: HookEv; tasks?: Map<string, { id: string; text: string; done: boolean }> }>();
let counter = 0;
const seenShape = new Set<string>();
export const feedStats = { received: 0, lastAt: 0, clients: 0 };

const clip = (s: unknown, n: number) => (typeof s === 'string' ? redact(s.slice(0, n)) : undefined);

/** Turn a raw hook payload into the few fields we keep. Tool inputs and prompts are not kept. */
export function ingest(d: any): HookEv | null {
  const sid = String(d?.session_id ?? '');
  const event = String(d?.hook_event_name ?? '');
  if (!/^[0-9a-f-]{36}$/.test(sid) || !/^[A-Za-z]+$/.test(event)) return null;
  const ev: HookEv = { t: Date.now(), event, sid };
  // Shape check while the feed is new: field names only, never values.
  if (!seenShape.has(event)) { seenShape.add(event); console.log(`${new Date().toISOString()} hook ${event} fields: ${Object.keys(d).join(',')}${Array.isArray(d.background_tasks) && d.background_tasks[0] ? ' bg: ' + Object.keys(d.background_tasks[0]).join(',') : ''}`); }
  if (event === 'Notification') { ev.type = String(d.notification_type ?? ''); ev.text = clip(d.message, 300); }
  if (event === 'SubagentStart' || event === 'SubagentStop') { ev.agentId = d.agent_id; ev.agentType = d.agent_type; }
  if (event === 'Stop' || event === 'SubagentStop') { if (Array.isArray(d.background_tasks)) ev.bg = d.background_tasks.slice(0, 20).map((b: any) => ({ id: b?.id ?? b?.task_id, kind: b?.type ?? b?.kind, desc: clip(b?.description ?? b?.command ?? b?.name ?? '', 160), status: b?.status })); }
  if (event === 'SessionStart') ev.type = String(d.source ?? '');
  if (event === 'SessionEnd') ev.type = String(d.reason ?? '');
  if (event === 'TaskCreated' || event === 'TaskCompleted') { ev.text = clip(d.task_subject, 200); ev.type = String(d.task_id ?? ''); }
  if (event === 'PostModelSwitch') ev.text = clip(`${d.from_model ?? ''} → ${d.to_model ?? ''}`, 120);
  const L = log.get(sid) ?? [];
  L.push(ev); if (L.length > LOG_MAX) L.shift();
  log.set(sid, L);
  const f = facts.get(sid) ?? {};
  f.lastEvent = ev;
  if (event === 'Notification' && ev.type) f.notice = { type: ev.type, text: ev.text ?? '', t: ev.t };
  if (['UserPromptSubmit', 'Stop', 'SessionEnd', 'SessionStart'].includes(event)) delete f.notice;
  if (event === 'Stop' && !ev.bg) delete f.bg;
  if (ev.bg) f.bg = { list: ev.bg, t: ev.t };
  // The checklist, from Claude Code's task hooks (current models use task tools, not TodoWrite).
  if ((event === 'TaskCreated' || event === 'TaskCompleted') && ev.type) {
    const T = (f.tasks ??= new Map());
    T.set(ev.type, { id: ev.type, text: ev.text ?? T.get(ev.type)?.text ?? '', done: event === 'TaskCompleted' });
    if (T.size > 60) T.delete(T.keys().next().value!);
  }
  facts.set(sid, f);
  feedStats.received++; feedStats.lastAt = ev.t;
  return ev;
}

export const eventsOf = (sid: string) => log.get(sid) ?? [];
export function forget(live: Set<string>) { for (const k of log.keys()) if (!live.has(k)) { log.delete(k); facts.delete(k); } }

// ── Server-Sent Events ─────────────────────────────────────────────────────────
const clients = new Set<ServerResponse>();
export function subscribe(req: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(`retry: 3000\n\n`);
  clients.add(res); feedStats.clients = clients.size;
  const bye = () => { clients.delete(res); feedStats.clients = clients.size; };
  req.on('close', bye); res.on('error', bye);
}
export function broadcast(kind: string, data: unknown) {
  const msg = `id: ${++counter}\nevent: ${kind}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) { try { c.write(msg); } catch { clients.delete(c); } }
}
// Keep proxies from closing an idle stream.
setInterval(() => { for (const c of clients) { try { c.write(': ping\n\n'); } catch { clients.delete(c); } } }, 15_000);
