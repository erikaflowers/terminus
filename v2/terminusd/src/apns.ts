// Apple's push service: how an alert reaches a locked iPhone. Apple is told which agent it is and nothing
// else; the app's extension asks this host for the question and its answers, over the tailnet (../ios/Alerts).
//
// The key is Allison's. She makes it on Apple's developer site and saves the file Apple gives her,
// AuthKey_XXXXXXXXXX.p8, in ~/.config/terminus/ (its name holds the key's id). It never leaves this file.

import { connect, type ClientHttp2Session } from 'node:http2';
import { sign } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const KEYS = process.env.TERMINUS_APNS_DIR ?? join(homedir(), '.config', 'terminus');
const XCCONFIG = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'ios', 'Local.xcconfig');
const HOSTS: Record<string, string> = { development: 'https://api.sandbox.push.apple.com', production: 'https://api.push.apple.com' };

function credentials(): { id: string; pem: string; team: string } | null {
  try {
    const name = readdirSync(KEYS).filter((f) => /^AuthKey_[A-Z0-9]{10}\.p8$/.test(f)).sort().pop();
    const team = process.env.TERMINUS_APNS_TEAM ?? readFileSync(XCCONFIG, 'utf8').match(/^DEVELOPMENT_TEAM\s*=\s*([A-Z0-9]{10})/m)?.[1];
    return name && team ? { id: name.slice(8, 18), team, pem: readFileSync(join(KEYS, name), 'utf8') } : null;
  } catch { return null; }
}
export const hasKey = () => credentials() !== null;

// One token for 50 minutes: Apple turns down tokens over an hour old, and new ones made too often.
let token: { id: string; at: number; jwt: string } | null = null;
function jwt(): string {
  const c = credentials();
  if (!c) throw new Error('no push key');
  if (token && token.id === c.id && Date.now() - token.at < 50 * 60_000) return token.jwt;
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = `${b64({ alg: 'ES256', kid: c.id })}.${b64({ iss: c.team, iat: Math.floor(Date.now() / 1000) })}`;
  token = { id: c.id, at: Date.now(), jwt: `${head}.${sign('sha256', Buffer.from(head), { key: c.pem, dsaEncoding: 'ieee-p1363' }).toString('base64url')}` };
  return token.jwt;
}

const links = new Map<string, ClientHttp2Session>();
function link(host: string): ClientHttp2Session {
  const l = links.get(host);
  if (l && !l.closed && !l.destroyed) return l;
  const n = connect(host);
  n.on('error', () => n.destroy());
  n.on('close', () => { if (links.get(host) === n) links.delete(host); });
  n.setTimeout(10 * 60_000, () => n.close());
  n.unref();
  links.set(host, n);
  return n;
}

export interface Push { device: string; env: string; topic: string; payload: object; type?: 'alert' | 'background'; collapse?: string; ttl?: number }
/** gone = that phone no longer has the app (or its address changed): forget it. */
export function push(p: Push): Promise<{ ok: boolean; gone?: boolean; error?: string }> {
  return new Promise((done) => {
    let req;
    try {
      req = link(process.env.TERMINUS_APNS_HOST ?? HOSTS[p.env] ?? HOSTS.development).request({
        ':method': 'POST', ':path': `/3/device/${p.device}`, authorization: `bearer ${jwt()}`,
        'apns-topic': p.topic, 'apns-push-type': p.type ?? 'alert', 'apns-priority': p.type === 'background' ? '5' : '10',
        'apns-expiration': String(Math.floor(Date.now() / 1000) + (p.ttl ?? 3600)), ...(p.collapse ? { 'apns-collapse-id': p.collapse } : {}),
      });
    } catch (e: any) { return done({ ok: false, error: e.message }); }
    let status = 0, body = '';
    req.setTimeout(10_000, () => req.destroy(new Error('Apple did not answer')));
    req.on('response', (h) => { status = Number(h[':status']); });
    req.setEncoding('utf8');
    req.on('data', (d) => { body += d; });
    req.on('error', (e) => done({ ok: false, error: e.message }));
    req.on('close', () => {
      if (status === 200) return done({ ok: true });
      let why = ''; try { why = JSON.parse(body).reason ?? ''; } catch { /* no reason given */ }
      if (why === 'ExpiredProviderToken' || why === 'InvalidProviderToken') token = null;
      done({ ok: false, gone: status === 410 || why === 'BadDeviceToken' || why === 'DeviceTokenNotForTopic', error: why || `HTTP ${status}` });
    });
    req.end(JSON.stringify(p.payload));
  });
}
