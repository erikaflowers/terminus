// Claude Code's own status line data, per session. ~/.claude/terminus-status/<session>.json is written
// by scripts/statusline-tee.sh each time Claude Code redraws its status line (same JSON the status line
// script gets: model, effort, context window, rate limits, cost). Only the fields below leave the host.

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const DIR = process.env.TERMINUS_STATUS_DIR ?? join(homedir(), '.claude', 'terminus-status');

export interface Status {
  at: number;                     // when Claude Code last wrote it (ms)
  model?: string; modelId?: string; effort?: string; fast?: boolean; thinking?: boolean;
  ctx?: { pct: number; size: number; tokens: number; over200k: boolean; etaMin?: number };
  limits?: { five?: { pct: number; resetsAt: number }; seven?: { pct: number; resetsAt: number } };
  cost?: { usd: number; ms: number; added: number; removed: number };
  cache?: { warm: boolean; expiresAt?: number; hit?: number };
  next?: { model: string; effort?: string }; // Codex: picked, and used from her next message
  outputStyle?: string; version?: string; name?: string;
}

const hist = new Map<string, { t: number; pct: number }[]>(); // context % samples, for the compaction ETA
const cache = new Map<string, { mtime: number; s: Status }>();

export function readStatus(id: string): Status | null {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const f = join(DIR, `${id}.json`);
  let mtime: number;
  try { mtime = statSync(f).mtimeMs; } catch { return null; }
  const hit = cache.get(id);
  if (hit && hit.mtime === mtime) return hit.s;
  let d: any;
  try { d = JSON.parse(readFileSync(f, 'utf8')); } catch { return hit?.s ?? null; }
  const cw = d.context_window ?? {};
  const pct = Math.floor(cw.used_percentage ?? 0);
  const s: Status = {
    at: mtime,
    model: d.model?.display_name, modelId: d.model?.id, effort: d.effort?.level,
    fast: !!d.fast_mode, thinking: d.thinking?.enabled,
    ctx: { pct, size: cw.context_window_size ?? 0, tokens: cw.total_input_tokens ?? 0, over200k: !!d.exceeds_200k_tokens },
    limits: {
      five: d.rate_limits?.five_hour ? { pct: Math.floor(d.rate_limits.five_hour.used_percentage ?? 0), resetsAt: d.rate_limits.five_hour.resets_at ?? 0 } : undefined,
      seven: d.rate_limits?.seven_day ? { pct: Math.floor(d.rate_limits.seven_day.used_percentage ?? 0), resetsAt: d.rate_limits.seven_day.resets_at ?? 0 } : undefined,
    },
    cost: d.cost ? { usd: d.cost.total_cost_usd ?? 0, ms: d.cost.total_duration_ms ?? 0, added: d.cost.total_lines_added ?? 0, removed: d.cost.total_lines_removed ?? 0 } : undefined,
    cache: d.prompt_cache ? { warm: !!d.prompt_cache.warm, expiresAt: d.prompt_cache.expires_at, hit: d.prompt_cache.hit_ratio } : undefined,
    outputStyle: d.output_style?.name, version: d.version, name: d.session_name,
  };
  // Compaction ETA: same idea as the status line script (burn rate over recent samples).
  let h = hist.get(id) ?? [];
  if (h.length && pct < h[h.length - 1].pct) h = []; // compacted or cleared
  if (!h.length || h[h.length - 1].pct !== pct) h.push({ t: mtime, pct });
  if (h.length > 30) h = h.slice(-30);
  hist.set(id, h);
  const a = h[0], b = h[h.length - 1];
  if (b.t - a.t >= 30_000 && b.pct > a.pct) s.ctx!.etaMin = Math.round(((100 - b.pct) * (b.t - a.t)) / (b.pct - a.pct) / 60000);
  cache.set(id, { mtime, s });
  return s;
}
