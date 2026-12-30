// The iPhone app, for installing it from the phone itself: open <address>/app in Safari and tap Install.
// ../ios/install.sh leaves the signed app in ~/.terminus/app. Only devices on the list can fetch it, like
// everything here, and only phones named in its Apple profile can open it.

import { createReadStream, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import type { ServerResponse } from 'node:http';

export const ADDRESS = (process.env.TERMINUS_URL ?? 'https://julians-mac-mini.taila3dc77.ts.net:7840/terminus/').replace(/\/*$/, '/');
const DIR = process.env.TERMINUS_APP_DIR ?? join(homedir(), '.terminus', 'app');
const ICON = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'icon', 'terminus.svg');
interface Build { bundle: string; version: string; build: string; at: string }
export function build(): Build | null { try { return JSON.parse(readFileSync(join(DIR, 'app.json'), 'utf8')); } catch { return null; } }

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const LINK = `itms-services://?action=download-manifest&url=${encodeURIComponent(ADDRESS + 'app/manifest.plist')}`;

/** /app, /app/manifest.plist, /app/Terminus.ipa, /app/icon.svg. Returns false for anything else. */
export function serve(path: string, res: ServerResponse): boolean {
  const out = (code: number, type: string, body: string | Buffer) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(body); return true; };
  const b = build();
  if (path === '/app/icon.svg') return out(200, 'image/svg+xml', readFileSync(ICON));
  if (path === '/app' || path === '/app/') return out(200, 'text/html; charset=utf-8', page(b));
  if (!b) return false;
  if (path === '/app/manifest.plist') return out(200, 'text/xml', `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>items</key><array><dict>
<key>assets</key><array><dict><key>kind</key><string>software-package</string><key>url</key><string>${esc(ADDRESS)}app/Terminus.ipa</string></dict></array>
<key>metadata</key><dict><key>bundle-identifier</key><string>${esc(b.bundle)}</string><key>bundle-version</key><string>${esc(b.version)}</string><key>kind</key><string>software</string><key>title</key><string>Terminus</string></dict>
</dict></array></dict></plist>`);
  if (path === '/app/Terminus.ipa') {
    const f = join(DIR, 'Terminus.ipa');
    try { res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': statSync(f).size, 'Cache-Control': 'no-store' }); } catch { return false; }
    createReadStream(f).on('error', () => res.destroy()).pipe(res);
    return true;
  }
  return false;
}

const page = (b: Build | null) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>Terminus for iPhone</title>
<style>body{margin:0;background:#000;color:#fff;font:17px/1.5 -apple-system,sans-serif;min-height:100vh;display:grid;place-items:center}main{width:min(340px,86vw);padding:32px 0}img{width:112px;display:block;border:2px solid #fff}h1{font-size:34px;letter-spacing:-.03em;margin:24px 0 4px}p{margin:0 0 24px;color:#ccc}a{display:block;background:#00FF80;color:#000;font-weight:700;text-align:center;padding:14px;text-decoration:none;box-shadow:4px 4px 0 #fff}a:active{transform:translate(4px,4px);box-shadow:none}small{display:block;margin-top:24px;color:#999;font-size:14px}</style></head>
<body><main><img src="${esc(ADDRESS)}app/icon.svg" alt=""><h1>Terminus</h1>${b ? `<p>Version ${esc(b.version)} (${esc(b.build)}), built ${esc(new Date(b.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }))}</p><a href="${esc(LINK)}">Install</a><small>Open this page in Safari, with Tailscale on. After you tap Install, the app appears on the Home Screen. It replaces the one you have and keeps its settings.</small>` : '<p>No build is ready yet.</p>'}</main></body></html>`;
