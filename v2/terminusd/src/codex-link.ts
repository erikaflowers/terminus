// The line to Codex's own background service on this machine (`codex app-server`, which every Codex terminal
// shares): JSON messages in WebSocket frames over a private Unix socket. Checked against Codex 0.180.0.
//
// Sends only what's in ASKS below, plus answers to approvals Codex has put to us (codex.ts decides when).
// It never starts the service: no socket simply means no live answers, and nothing can be sent.

import { createConnection, type Socket } from 'node:net';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SOCK = process.env.TERMINUS_CODEX_SOCK ?? join(homedir(), '.codex', 'app-server-control', 'app-server-control.sock');
const ASKS = new Set(['initialize', 'thread/list', 'account/rateLimits/read', 'model/list',
  'turn/start', 'turn/interrupt', 'thread/compact/start',   // what she says, Stop, /compact
  'thread/inject_items',                                    // what Claude Code gets from our prompt hook: focus, open document or board
  'thread/resume', 'thread/unsubscribe']);                  // listen to a chat while it has an approval open, then leave
const TIMEOUT = 10_000;

export class CodexLink {
  private sock: Socket | null = null;
  private buf = Buffer.alloc(0);
  private parts: Buffer[] = [];
  private open = false;       // the WebSocket handshake is done
  private n = 0;
  private waits = new Map<number, { ok: (r: any) => void; no: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private lastTry = 0;
  ready = false;              // Codex has said hello
  private onNote: (method: string, params: any) => void;
  private onReady: () => void;
  onAsk: (id: number | string, method: string, params: any) => void = () => {}; // Codex wants a decision
  onDrop: () => void = () => {};

  constructor(onNote: (method: string, params: any) => void, onReady: () => void) { this.onNote = onNote; this.onReady = onReady; }

  /** Connect if we aren't, at most every 5 seconds. */
  connect() {
    if (this.sock || Date.now() - this.lastTry < 5000) return;
    this.lastTry = Date.now();
    const s = this.sock = createConnection(SOCK);
    s.on('connect', () => s.write(`GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    s.on('data', (d) => { try { this.read(d); } catch (e: any) { this.drop(e.message); } });
    s.on('error', () => this.drop('not running'));
    s.on('close', () => { if (this.sock === s) this.drop('closed'); });
  }
  /** Hang up, so Terminus is no reason for Codex to keep its service up. */
  drop(why = 'closed') {
    const s = this.sock; this.sock = null; s?.destroy();
    this.open = this.ready = false; this.buf = Buffer.alloc(0); this.parts = [];
    for (const w of this.waits.values()) { clearTimeout(w.timer); w.no(new Error(`Codex's service: ${why}`)); }
    this.waits.clear();
    this.onDrop();
  }

  ask(method: string, params: object = {}): Promise<any> {
    if (!ASKS.has(method)) return Promise.reject(new Error(`Terminus doesn't send ${method} to Codex`));
    if (!this.open) return Promise.reject(new Error("Codex's service isn't connected"));
    const id = ++this.n;
    return new Promise((ok, no) => {
      this.waits.set(id, { ok, no, timer: setTimeout(() => { this.waits.delete(id); no(new Error(`${method}: no answer`)); }, TIMEOUT) });
      this.send({ id, method, params });
    });
  }

  /** Answer something Codex asked (onAsk). */
  reply(id: number | string, result: object) { if (!this.ready) throw new Error("Codex's service isn't connected"); this.send({ id, result }); }

  private send(o: object) { this.frame(1, Buffer.from(JSON.stringify(o))); }
  private frame(op: number, data: Buffer) {
    const mask = randomBytes(4), n = data.length;
    const head = n < 126 ? Buffer.from([0x80 | op, 0x80 | n]) : n < 65536 ? Buffer.from([0x80 | op, 0x80 | 126, n >> 8, n & 255]) : Buffer.alloc(10);
    if (n >= 65536) { head[0] = 0x80 | op; head[1] = 0x80 | 127; head.writeBigUInt64BE(BigInt(n), 2); }
    const body = Buffer.allocUnsafe(n);
    for (let i = 0; i < n; i++) body[i] = data[i] ^ mask[i & 3];
    this.sock?.write(Buffer.concat([head, mask, body]));
  }

  private read(d: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    if (!this.open) {
      const end = this.buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      if (!/^HTTP\/1\.1 101/.test(this.buf.toString('latin1', 0, 20))) throw new Error('refused');
      this.buf = this.buf.subarray(end + 4);
      this.open = true;
      this.ask('initialize', { clientInfo: { name: 'terminus', title: 'Terminus', version: '2.0' }, capabilities: { experimentalApi: true } })
        .then(() => { this.send({ method: 'initialized' }); this.ready = true; this.onReady(); }, (e) => this.drop(e.message));
    }
    for (;;) {
      const b = this.buf;
      if (b.length < 2) return;
      let n = b[1] & 127, at = 2;
      if (n === 126) { if (b.length < 4) return; n = b.readUInt16BE(2); at = 4; }
      else if (n === 127) { if (b.length < 10) return; n = Number(b.readBigUInt64BE(2)); at = 10; }
      if (b.length < at + n) return;
      const op = b[0] & 15, body = b.subarray(at, at + n);
      this.buf = b.subarray(at + n);
      if (op === 8) throw new Error('closed');
      if (op === 9) { this.frame(10, body); continue; }
      if (op === 10) continue;
      this.parts.push(body);
      if (!(b[0] & 128)) continue;
      const text = Buffer.concat(this.parts).toString('utf8'); this.parts = [];
      this.message(JSON.parse(text));
    }
  }
  private message(m: any) {
    if (m.method) { if (m.id === undefined) this.onNote(m.method, m.params ?? {}); else this.onAsk(m.id, m.method, m.params ?? {}); return; }
    const w = this.waits.get(m.id); if (!w) return;
    this.waits.delete(m.id); clearTimeout(w.timer);
    if (m.error) w.no(new Error(String(m.error.message ?? 'refused'))); else w.ok(m.result);
  }
}
