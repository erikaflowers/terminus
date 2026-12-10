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
import { redact } from './redact.ts';
import { check } from './access.ts';
import { sendText, sendKey, promptLines, listAgents, launch } from './actions.ts';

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

  if (req.method === 'POST') return handlePost(req, res, path, who.who);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    req.resume();
    req.on('end', () => send(res, 405, '{"error":"method not allowed"}'));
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
    const before = Number(url.searchParams.get('before') ?? 0) || 0;
    if (before) return json(res, { events: t ? t.before(before) : [], first: t?.events[0]?.n ?? 0 });
    let prompt: string[] | undefined;
    if (s.waiting && s.paneId) { try { prompt = promptLines(s.paneId).map(redact); } catch { /* pane gone */ } }
    return json(res, {
      session: summary(s),
      prompt,
      first: t?.events[0]?.n ?? 0,
      events: t ? t.since(since) : [],
      seq: t?.seq ?? 0,
      meta: t ? { todos: t.meta.todos ?? [], files: t.meta.files, links: t.meta.links.slice(-30), prs: t.meta.prs } : null,
    });
  }

  if (path === '/api/agents') {
    const running = new Set(sessions.map((s) => s.tmuxSession));
    return json(res, { agents: listAgents().map((a) => ({ key: a.key, name: a.name, running: running.has(a.key) })) });
  }

  if (path === '/api/health') return json(res, { ok: true, scannedAt, sessions: sessions.length });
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
  let body: any;
  try { body = await readBody(req); } catch (e: any) { return json(res, { error: e.message }, 400); }
  if (req.headers['x-terminus'] !== '1' || !String(req.headers['content-type'] ?? '').startsWith('application/json')) {
    return json(res, { error: 'missing X-Terminus header' }, 403);
  }
  const log = (what: string) => console.log(`${new Date().toISOString()} ${who} ${what}`);
  try {
    const m = path.match(/^\/api\/session\/([0-9a-f-]{36})\/(send|key)$/);
    if (m) {
      const s = sessions.find((x) => x.id === m[1]);
      if (!s) return json(res, { error: 'no such session' }, 404);
      if (!s.paneId) return json(res, { error: 'this session has no tmux pane to type into' }, 409);
      if (m[2] === 'send') {
        const text = String(body.text ?? '').replace(/\r\n?/g, '\n');
        if (!text.trim()) return json(res, { error: 'empty message' }, 400);
        await sendText(s.paneId, text);
        log(`send ${s.agent} (${s.tmuxSession} ${s.paneId}) ${text.length} chars`);
      } else {
        sendKey(s.paneId, String(body.key ?? ''));
        log(`key ${String(body.key)} -> ${s.agent} (${s.tmuxSession} ${s.paneId})`);
      }
      setTimeout(scan, 400);
      return json(res, { ok: true });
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
    return json(res, { error: e.message }, 400);
  }
}

scan();
setInterval(scan, 2000);
createServer(handle).listen(PORT, BIND, () => console.log(`terminusd on http://${BIND}:${PORT} (${sessions.length} Claude sessions on ${HOST})`));
