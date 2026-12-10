// Subagents ("agents on missions"): Claude Code writes each one's transcript next to the parent's,
// at <transcript dir>/<session id>/subagents/agent-<id>.jsonl, with agent-<id>.meta.json beside it
// (description, type, model, the parent's tool_use id, background or not, and finished: true once
// it's done). Read only. Hook events (SubagentStart/Stop) make the page refresh at once; these files
// are the truth.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Transcript } from './transcript.ts';

export interface Sub {
  id: string; desc: string; type: string; model?: string; background: boolean; depth: number;
  toolUseId?: string; running: boolean; stalled: boolean;
  startedAt?: string; lastAt?: string; steps: number; now?: string; result?: string;
}

const STALL_MS = 20 * 60_000;      // no write for this long and not finished: probably orphaned
const KEEP_DONE_MS = 30 * 60_000;  // finished ones stay listed this long
const metaCache = new Map<string, { m: number; d: any }>();
const subT = new Map<string, Transcript>();

function readMeta(f: string): any {
  let m: number;
  try { m = statSync(f).mtimeMs; } catch { return null; }
  const hit = metaCache.get(f);
  if (hit && hit.m === m) return hit.d;
  try { const d = JSON.parse(readFileSync(f, 'utf8')); metaCache.set(f, { m, d }); return d; } catch { return hit?.d ?? null; }
}

/** Subagents of one session: running ones, plus ones that finished in the last half hour (or all, for the inspector). */
export function subagentsOf(transcriptPath: string | undefined, all = false): Sub[] {
  if (!transcriptPath) return [];
  const dir = join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents');
  let files: string[];
  try { files = readdirSync(dir).filter((f) => /^agent-[a-z0-9]+\.jsonl$/.test(f)); } catch { return []; }
  const now = Date.now();
  const out: Sub[] = [];
  for (const f of files) {
    const id = f.slice(6, -6);
    const path = join(dir, f);
    let mt = 0;
    try { mt = statSync(path).mtimeMs; } catch { continue; }
    const meta = readMeta(join(dir, `agent-${id}.meta.json`)) ?? {};
    const finished = !!meta.finished;
    const recent = now - mt < (finished ? KEEP_DONE_MS : STALL_MS);
    if (!all && !recent) continue;
    let t = subT.get(path);
    if (!t) { t = new Transcript(path, { sidechain: true }); subT.set(path, t); }
    t.update();
    const tools = t.events.filter((e) => e.kind === 'tool');
    out.push({
      id, desc: String(meta.description ?? 'Subagent'), type: String(meta.agentType ?? 'agent'),
      model: meta.model ?? meta.pickedEffortModel, background: meta.requestShape === 'background', depth: Number(meta.spawnDepth ?? 1),
      toolUseId: meta.toolUseId, running: !finished && now - mt < STALL_MS, stalled: !finished && now - mt >= STALL_MS,
      startedAt: t.events[0]?.t, lastAt: new Date(mt).toISOString(), steps: tools.length,
      now: finished ? undefined : (tools[tools.length - 1] as any)?.title,
      result: finished ? t.meta.lastTail : undefined,
    });
  }
  // Forget transcripts we no longer list, so memory doesn't grow with old missions.
  for (const k of subT.keys()) if (k.startsWith(dir) && !out.some((s) => k.endsWith(`agent-${s.id}.jsonl`))) subT.delete(k);
  return out.sort((a, b) => Number(b.running) - Number(a.running) || (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));
}

/** One subagent's steps, for expanding it in the app. */
export function subagentEvents(transcriptPath: string | undefined, id: string) {
  if (!transcriptPath || !/^[a-z0-9]+$/.test(id)) return null;
  const path = join(transcriptPath.replace(/\.jsonl$/, ''), 'subagents', `agent-${id}.jsonl`);
  let t = subT.get(path);
  if (!t) { t = new Transcript(path, { sidechain: true }); subT.set(path, t); }
  t.update();
  return t.events.slice(-300);
}
