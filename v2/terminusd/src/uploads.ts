// Files Allison hands to an agent from any device (paste, drop, the 📎 button, a phone photo).
// Saved on the host under ~/.terminus/uploads/<date>/, then the composer puts "@<path>" in the
// message, so Claude Code reads the file as if she'd typed the path (Terminus 1 did the same).
// Private to this account (folder mode 700, files 600). Nothing here deletes anything.

import { mkdirSync, writeFileSync, existsSync, statSync, readFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';

export const UPLOADS = join(homedir(), '.terminus', 'uploads');
export const MAX_UPLOAD = 25 << 20; // 25 MB per file

export function saveUpload(name: string, b64: string): { path: string; bytes: number } {
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) throw new Error('empty file');
  if (buf.length > MAX_UPLOAD) throw new Error('files are limited to 25 MB');
  const day = new Date().toISOString().slice(0, 10);
  const dir = join(UPLOADS, day);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Keep a readable name, no path tricks, no spaces (so "@path" needs no quotes).
  const ext = extname(name).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 8);
  const stem = name.slice(0, name.length - extname(name).length).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 60) || 'file';
  const path = join(dir, `${stem}-${randomBytes(3).toString('hex')}${ext}`);
  writeFileSync(path, buf, { mode: 0o600 });
  return { path, bytes: buf.length };
}

const TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.heic': 'image/heic', '.pdf': 'application/pdf' };
/** Serve back a file from the uploads folder only (thumbnails in the composer and chat). */
export function readUpload(path: string): { buf: Buffer; type: string } | null {
  if (!path.startsWith(UPLOADS + '/') || path.includes('..')) return null;
  if (!existsSync(path) || statSync(path).size > MAX_UPLOAD) return null;
  return { buf: readFileSync(path), type: TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream' };
}
