// terminusd, P0 spike: a read-only window onto the host's sessions.
// Binds loopback only. On the Mini it's mounted on the tailnet at :7840/terminus (doctrine §9c).
// Nothing here writes to tmux, to Claude Code's files or anywhere else on the host.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostname } from 'node:os';
import { listPanes, listClaude, type ClaudeSession, type Pane } from './scan.ts';
import { Transcript } from './transcript.ts';
import { check } from './access.ts';

const PORT = Number(process.env.TERMINUS_PORT ?? 7870);
const BIND = '127.0.0.1';
const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const HOST = (process.env.TERMINUS_HOST_NAME ?? hostname()).split('.')[0];

let sessions: ClaudeSession[] = [];
let otherPanes: Pane[] = [];
let scannedAt = '';
const transcripts = new Map<string, Transcript>();

function transcriptFor(s: ClaudeSession): Transcript | undefined {
  if (!s.transcript) return undefined;
  let t = transcripts.get(s.id);
  if (!t || t.path !== s.transcript) { t = new Transcript(s.transcript); transcripts.set(s.id, t); }
  t.update();
  return t;
}

function scan() {
  try {
    const panes = listPanes();
    sessions = listClaude(panes);
    const claudePanes = new Set(sessions.map((s) => s.paneId).filter(Boolean));
    otherPanes = panes.filter((p) => !claudePanes.has(p.paneId));
    for (const s of sessions) transcriptFor(s);
    for (const id of transcripts.keys()) if (!sessions.some((s) => s.id === id)) transcripts.delete(id);
    scannedAt = new Date().toISOString();
  } catch (e) {
    console.error('scan failed', e);
  }
}

function state(s: ClaudeSession, t?: Transcript): string {
  if (s.waiting) return 'waiting';
  if (s.status === 'busy') return 'working';
  return 'idle';
}

function summary(s: ClaudeSession) {
  const t = transcripts.get(s.id);
  const m = t?.meta;
  return {
    id: s.id, agent: s.agent, agentKey: s.agentKey, group: s.group, cwd: s.cwd,
    tmux: s.tmuxSession, pane: s.paneId, pid: s.pid, version: s.version, startedAt: s.startedAt,
    state: state(s, t), status: s.status,
    title: m?.title, branch: m?.branch, nowDoing: m?.nowDoing, lastAt: m?.lastAt, lastKind: m?.lastKind,
    prs: m?.prs ?? [], model: m?.model,
  };
}

function send(res: ServerResponse, code: number, body: string | Buffer, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
  res.end(body);
}
const json = (res: ServerResponse, obj: unknown, code = 200) => send(res, code, JSON.stringify(obj));

const STATIC: Record<string, string> = {
  '/': 'index.html', '/index.html': 'index.html',
  '/app.js': 'app.js', '/app.css': 'app.css', '/boot.js': 'boot.js',
};
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };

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

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    // Read-only service. Drain the body before answering (doctrine §9c, step 7).
    req.resume();
    req.on('end', () => send(res, 405, '{"error":"read-only"}'));
    return;
  }

  if (STATIC[path]) {
    const f = STATIC[path];
    try { return send(res, 200, readFileSync(join(WEB, f)), TYPES[f.split('.').pop()!]); }
    catch { return send(res, 404, 'not found', 'text/plain'); }
  }

  if (path === '/api/host') {
    return json(res, {
      host: HOST, scannedAt,
      sessions: sessions.map(summary),
      panes: otherPanes.map((p) => ({ session: p.session, window: p.window, windowName: p.windowName, command: p.command, path: p.path, attached: p.attached })),
    });
  }

  const m = path.match(/^\/api\/session\/([0-9a-f-]{36})$/);
  if (m) {
    const s = sessions.find((x) => x.id === m[1]);
    if (!s) return json(res, { error: 'no such session' }, 404);
    const t = transcriptFor(s);
    const since = Number(url.searchParams.get('since') ?? 0) || 0;
    return json(res, {
      session: summary(s),
      events: t ? t.since(since) : [],
      seq: t?.seq ?? 0,
      meta: t ? { todos: t.meta.todos ?? [], files: t.meta.files, links: t.meta.links.slice(-30), prs: t.meta.prs } : null,
    });
  }

  if (path === '/api/health') return json(res, { ok: true, scannedAt, sessions: sessions.length });
  send(res, 404, '{"error":"not found"}');
}

scan();
setInterval(scan, 3000);
createServer(handle).listen(PORT, BIND, () => console.log(`terminusd on http://${BIND}:${PORT} (${sessions.length} Claude sessions on ${HOST})`));
