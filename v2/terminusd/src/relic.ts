// Relic boards beside a chat. Relic is its own project with its own server (relicd); Terminus only asks it
// which boards exist, shows one in a pane, and tells the chat's agent which board Allison has open. The
// browser can't ask Relic itself (it refuses other sites' pages), so the list goes through here.

import { INVITE } from './outline.ts';
import { face } from './portraits.ts';

// Relic's address on this machine, for terminusd only. Each board also carries Relic's public address
// (its RELIC_PUBLIC_URL), and the pane and the agents use that one.
const RELIC = (process.env.TERMINUS_RELIC ?? 'http://127.0.0.1:5198').replace(/\/+$/, '');
export const RELIC_DOCS = '~/claude projects/relic/whiteboard/server/API.md';

export interface Board { id: string; name: string; url: string; seq: number; folder: string | null; editedAt: string; editedBy: string; objects: number }
const slim = (b: any): Board => ({ id: b.id, name: String(b.name ?? '').replace(/\s+/g, ' ').slice(0, 120), url: b.url, seq: b.seq ?? 0, folder: b.folder?.path ?? null, editedAt: b.editedAt, editedBy: b.editedBy?.name ?? '', objects: b.objectCount ?? 0 });

async function ask(path: string, body?: unknown, ms = 4000, agent?: string): Promise<any> {
  let r: Response;
  // Her own clicks are recorded as hers. Agents write to Relic themselves, except the notes contribute.ts adds under their name.
  try {
    r = await fetch(RELIC + '/api/v1' + path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json', ...(agent ? { 'X-Relic-Agent': agent } : { 'X-Relic-Session': 'terminus', 'X-Relic-Device': 'Terminus' }) } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(ms) });
  } catch { throw new Error('Relic is not running on the host'); }
  if (!r.ok) throw new Error(`Relic answered ${r.status}`);
  return r.json();
}
export const boards = async (): Promise<Board[]> => (await ask('/boards?sort=edited')).boards.map(slim);
export const newBoard = async (name: string): Promise<Board> => slim(await ask('/boards', { name }));
export const board = async (id: string): Promise<Board | null> => (/^[a-z0-9]{12}$/.test(id) ? slim(await ask('/boards/' + id)) : null);

/** Everything on a board, for the agent beside it. A board bigger than 2,000 objects comes as its first 2,000. */
export async function contents(id: string): Promise<{ seq: number; objects: any[] }> { return ask(`/boards/${id}/objects?limit=2000`, undefined, 700); }

export const objects = async (id: string, refs: string[]): Promise<any[]> => (refs.length ? (await ask(`/boards/${id}/objects?refs=${refs.join(',')}`)).objects : []);
/** What happened to each object after a point in the board's history, oldest first. */
export const changes = async (id: string, since: number): Promise<any[]> => (await ask(`/boards/${id}/changes?since=${since}`)).changes;
/** One write, all of it or none: as an agent, or as her when none is named. */
export const batch = (id: string, ops: unknown[], label: string, agent?: string): Promise<{ seq: number; results: any[] }> => ask(`/boards/${id}/batch`, { ops, label }, 8000, agent);

let facesAt = 0;
/** Gives each agent on Relic its crew portrait, the first time Relic knows it. One that has a picture keeps it. */
export async function giveFaces(): Promise<string[]> {
  if (Date.now() - facesAt < 60_000) return [];
  facesAt = Date.now();
  const given: string[] = [];
  for (const a of (await ask('/agents')).agents) {
    const jpg = a.avatar?.type === 'image' ? null : face(String(a.name).toLowerCase().replace(/\s*\(.*$/, '')); // "Lee (newsite)" is Lee
    if (!jpg) continue;
    const r = await fetch(`${RELIC}/api/v1/agents/${encodeURIComponent(a.name)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Relic-Session': 'terminus', 'X-Relic-Device': 'Terminus' }, body: JSON.stringify({ avatar: 'data:image/jpeg;base64,' + jpg.toString('base64') }), signal: AbortSignal.timeout(4000) });
    if (r.ok) given.push(a.name);
  }
  return given;
}

/** What the chat's agent is told when the board's content can't be fetched in time. */
export function boardNote(b: Board, agent: string): string {
  return `Terminus board pane: Allison has the Relic board "${b.name}" open beside this chat. "The board" means it. She sees your changes live. Start with GET ${new URL(b.url).origin}/api/v1/boards/${b.id}/summary, send the header "X-Relic-Agent: ${agent}" with every write, and see ${RELIC_DOCS} for the rest (objects, batch, changes). ${INVITE}`;
}
