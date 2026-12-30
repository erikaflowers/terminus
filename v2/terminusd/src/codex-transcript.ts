// Follows one Codex chat's file (~/.codex/sessions/<y>/<m>/<d>/rollout-…-<thread id>.jsonl) and turns it
// into the same display events as a Claude Code transcript, so the archive and the app treat both alike.
// Checked against Codex 0.180.0. Like transcript.ts, every assumption about the format lives in this
// file, and record types it doesn't know are skipped.
//
// What the chat shows is in `event_msg` / `item_completed` records: one per message, command, file change
// and so on, written when that step is done. `response_item` records say the same again for the model.

import { redact } from './redact.ts';
import { clip, tidy, Transcript, MAX_RESULT } from './transcript.ts';

export interface CodexFacts {
  model?: string; effort?: string; sandbox?: string; asks?: string; plan?: boolean; version?: string;
  turn?: string; // the job it's on, or was on last
  tokens?: number; window?: number; limits?: any; at?: number;
  busy: boolean; // from the file alone: a job started and hasn't ended. The live answer is Codex's own (codex.ts)
}

const iso = (ms: unknown, or: string) => (typeof ms === 'number' && ms > 0 ? new Date(ms).toISOString() : or);
const first = (s: string) => s.trim().split('\n')[0].slice(0, 160);

export class CodexTranscript extends Transcript {
  codex: CodexFacts = { busy: false };

  protected ingest(line: string) {
    if (line.slice(0, 160).includes('"type":"response_item"')) return;
    let d: any;
    try { d = JSON.parse(line); } catch { return; }
    const t: string = d.timestamp ?? '', p = d.payload ?? {}, c = this.codex;
    switch (d.type) {
      case 'session_meta':
        c.version = p.cli_version;
        if (p.git?.branch) this.meta.branch = p.git.branch;
        return;
      case 'turn_context':
        c.model = p.model ?? c.model; c.effort = p.effort ?? c.effort;
        c.sandbox = p.sandbox_policy?.type ?? c.sandbox; c.asks = p.approval_policy ?? c.asks;
        if (c.model) this.meta.model = c.model;
        return;
      case 'event_msg': break;
      default: return;
    }
    switch (p.type) {
      case 'task_started': c.busy = true; c.turn = p.turn_id; c.plan = p.collaboration_mode_kind === 'plan'; delete this.meta.nowDoing; return;
      case 'task_complete': c.busy = false; return;
      case 'turn_aborted':
        c.busy = false;
        this.rec = `${p.turn_id}:aborted`; this.recN = 0;
        this.push({ t, kind: 'command', text: 'interrupted' });
        return;
      case 'thread_settings_applied': {
        const s = p.thread_settings ?? {};
        c.model = s.model ?? c.model; c.effort = s.reasoning_effort ?? c.effort; c.asks = s.approval_policy ?? c.asks;
        c.plan = s.collaboration_mode?.mode === 'plan';
        return;
      }
      case 'token_count':
        c.at = Date.parse(t) || Date.now();
        if (p.info) { c.tokens = p.info.last_token_usage?.total_tokens ?? c.tokens; c.window = p.info.model_context_window ?? c.window; }
        if (p.rate_limits) c.limits = p.rate_limits;
        return;
      case 'item_completed':
        if (!p.item) return;
        this.rec = String(p.item.id ?? t); this.recN = 0;
        if (t) this.meta.lastAt = t;
        this.item(t, p.item, iso(p.started_at_ms, t));
    }
  }

  private item(t: string, i: any, began: string) {
    const m = this.meta;
    switch (i.type) {
      case 'UserMessage': {
        const said = (i.content ?? []).map((x: any) => x.type === 'text' ? x.text
          : x.path?.includes('/.terminus/uploads/') ? `@${x.path}` : /image/i.test(x.type) ? `[image${x.path ? ' ' + String(x.path).split('/').pop() : ''}]` : /audio/i.test(x.type) ? '[audio]' : x.name ? `@${x.name}` : '').filter(Boolean).join('\n');
        this.userText(t, said);
        return;
      }
      case 'AgentMessage': {
        const said = (i.content ?? []).map((x: any) => x.text ?? '').join('');
        // Codex can attach questions to a message. The answer is an ordinary reply.
        const qs = (i.questions ?? []).map((q: any) => `**${q.title}**${(q.options ?? []).map((o: string) => `\n- ${o}`).join('')}`).join('\n\n');
        const all = [said, qs].filter((x) => x.trim()).join('\n\n');
        if (!all) return;
        this.said(t, all);
        if (i.phase === 'commentary') m.nowDoing = redact(first(said)); // "I'll run the tests next": the best sign of what it's on
        return;
      }
      case 'Plan': if (i.text?.trim()) this.said(t, i.text); return;
      case 'CommandExecution': {
        const cmd = Array.isArray(i.command) ? String(i.command[i.command.length - 1] ?? '') : String(i.command ?? '');
        const ps: any[] = i.parsed_cmd ?? [];
        const reads = ps.length > 0 && ps.every((x) => x.type === 'read');
        const title = reads ? `Read ${[...new Set(ps.map((x) => x.name))].join(', ')}` : ps.length === 1 && ps[0].type === 'search' ? `Search ${ps[0].query ?? ''}${ps[0].path ? ` in ${tidy(ps[0].path)}` : ''}`
          : ps.length && ps.every((x) => x.type === 'list_files') ? `List ${tidy(ps[0].path ?? '') || 'files'}` : first(cmd);
        const out = String(i.aggregated_output ?? '');
        this.step(began, t, i.id, reads ? 'Read' : 'Bash', title, { detail: clip(cmd, 4000) }, out, i.status === 'failed' || i.status === 'declined' || !!i.exit_code);
        this.touch({ cmd, cwd: String(i.cwd ?? '').replace(/^file:\/\//, '').replace(/%20/g, ' ') });
        if (/\bgh pr create\b/.test(cmd)) for (const x of out.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g))
          if (!m.prs.some((q) => q.url === x[0])) m.prs.push({ url: x[0], number: Number(x[2]), repo: x[1] });
        return;
      }
      case 'FileChange':
        Object.entries<any>(i.changes ?? {}).forEach(([path, ch], k) => {
          const f = tidy(path), name = ch.type === 'add' ? 'Write' : 'Edit';
          const title = `${ch.type === 'add' ? 'Write' : ch.type === 'delete' ? 'Delete' : 'Edit'} ${f}${ch.move_path ? ` → ${tidy(ch.move_path)}` : ''}`;
          const side = (mark: string) => String(ch.unified_diff ?? '').split('\n').filter((l) => l[0] === mark && !/^(\+\+\+|---) /.test(l)).map((l) => l.slice(1)).join('\n');
          this.step(began, t, `${i.id}:${k}`, name, title, ch.type === 'update' ? { diff: { old: clip(side('-'), 2000), new: clip(side('+'), 2000) } } : { detail: clip(String(ch.content ?? ''), 1500) },
            k ? '' : String(i.stderr || ''), i.status === 'failed' || i.status === 'declined');
          m.files = [f, ...m.files.filter((x) => x !== f)].slice(0, 40);
          this.touch({ path });
        });
        return;
      case 'McpToolCall': {
        const args = JSON.stringify(i.arguments ?? {});
        const out = (i.result?.content ?? []).map((x: any) => x?.text ?? (x?.type === 'image' ? '[image]' : '')).join('\n');
        this.step(began, t, i.id, String(i.appName ?? i.server ?? 'tool'), `${i.actionName ?? i.tool ?? ''}`.replace(/_/g, ' '), args !== '{}' ? { detail: clip(args, 1200) } : {}, out || String(i.error?.message ?? ''), i.status === 'failed' || !!i.result?.isError);
        this.touch(i.arguments);
        return;
      }
      case 'ImageView': this.step(began, t, i.id, 'Read', `Look at ${String(i.path ?? 'an image').split('/').pop()}`, {}, '', false); return;
      case 'ContextCompaction':
        this.push({ t, kind: 'compact', text: 'Context was compacted here. Earlier conversation was summarized.' });
        m.lastKind = 'compact'; m.compactedAt = t;
        return;
      case 'SubAgentActivity':
        if (i.kind === 'started') this.step(began, t, i.id, 'Agent', `Agent started: ${String(i.agent_path ?? '').split('/').pop()?.replace(/_/g, ' ')}`, {}, '', false);
        return;
      case 'Extension':
        if (i.kind === 'image_gen.generation' && i.savedPath) {
          // A picture it made: shown in the chat like a file an agent sent her. The record also holds the picture itself; that part is left out.
          m.sent = [...new Set([...(m.sent ?? []), String(i.savedPath)])].slice(-200);
          this.push({ t, kind: 'tool', id: i.id, name: 'SendUserFile', title: 'Made a picture', made: true, files: [String(i.savedPath)] });
          m.lastKind = 'tool'; m.nowDoing = 'Made a picture';
        } else if (i.kind === 'web.search') this.step(began, t, i.id, 'WebSearch', `Search: ${typeof i.query === 'string' && i.query ? i.query : i.action?.url ?? i.action?.type ?? 'the web'}`, {}, '', false);
        else if (i.kind !== 'clock.sleep') this.step(began, t, i.id, 'Tool', String(i.kind ?? 'tool').replace(/[._]/g, ' '), {}, '', i.status === 'failed');
        return;
      // Reasoning is encrypted. Waiting on subagents, hook notes and the like aren't worth a line.
    }
  }

  /** One finished step: the tool line and its result together. */
  private step(began: string, t: string, id: string, name: string, title: string, more: { detail?: string; diff?: { old: string; new: string } }, out: string, error: boolean) {
    const ev: any = { t: began, kind: 'tool', id, name, title: redact(title) };
    if (more.detail) ev.detail = redact(more.detail);
    if (more.diff) ev.diff = { old: redact(more.diff.old), new: redact(more.diff.new) };
    this.push(ev);
    this.push({ t, kind: 'result', id, text: redact(clip(out, MAX_RESULT)), error });
    this.meta.lastKind = 'result'; this.meta.nowDoing = ev.title;
  }
}

/** The right reader for a session file, by where it lives. */
export const openTranscript = (path: string) => (/\/\.codex\/|\/rollout-[^/]+\.jsonl$/.test(path) ? new CodexTranscript(path) : new Transcript(path));
