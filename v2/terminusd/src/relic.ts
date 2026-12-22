// Relic boards beside a chat. Relic is its own project with its own server (relicd); Terminus only asks it
// which boards exist, shows one in a pane, and tells the chat's agent which board Allison has open. The
// browser can't ask Relic itself (it refuses other sites' pages), so the list goes through here.

const RELIC = (process.env.TERMINUS_RELIC ?? 'http://julians-mac-mini.taila3dc77.ts.net:5198').replace(/\/+$/, '');
export const RELIC_DOCS = '~/claude projects/relic/whiteboard/server/API.md';

export interface Board { id: string; name: string; url: string; folder: string | null; editedAt: string; editedBy: string; objects: number }
const slim = (b: any): Board => ({ id: b.id, name: String(b.name ?? '').replace(/\s+/g, ' ').slice(0, 120), url: b.url, folder: b.folder?.path ?? null, editedAt: b.editedAt, editedBy: b.editedBy?.name ?? '', objects: b.objectCount ?? 0 });

async function ask(path: string, body?: unknown): Promise<any> {
  let r: Response;
  // Only her own clicks write through here, so they are recorded as hers. Agents write to Relic themselves.
  try {
    r = await fetch(RELIC + '/api/v1' + path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json', 'X-Relic-Session': 'terminus', 'X-Relic-Device': 'Terminus' } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(4000) });
  } catch { throw new Error('Relic is not running on the host'); }
  if (!r.ok) throw new Error(`Relic answered ${r.status}`);
  return r.json();
}
export const boards = async (): Promise<Board[]> => (await ask('/boards?sort=edited')).boards.map(slim);
export const newBoard = async (name: string): Promise<Board> => slim(await ask('/boards', { name }));
export const board = async (id: string): Promise<Board | null> => (/^[a-z0-9]{12}$/.test(id) ? slim(await ask('/boards/' + id)) : null);

/** What the chat's agent is told while a board is open beside it. */
export function boardNote(b: Board, agent: string): string {
  return `Terminus board pane: Allison has the Relic board "${b.name}" open beside this chat. "The board" means it. You can read and change it, and she sees your changes live: start with GET ${RELIC}/api/v1/boards/${b.id}/summary, send the header "X-Relic-Agent: ${agent}" with every write, and see ${RELIC_DOCS} for the rest (objects, batch, changes).`;
}
