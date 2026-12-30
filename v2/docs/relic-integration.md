# Relic in Terminus: what's built, what's next

For the sprint with Allison, Heavy (Relic) and Renner (Terminus). Written 2026-12-22 against Relic `9b2d08c` (tag `relic-wb-M2`).

**The split.** Relic stays its own app, repo and server (`relicd`). Terminus never imports Relic code or reads its files. It uses three things Relic already has: a board's web address, the HTTP API, and the `X-Relic-Agent` name on writes. Anything else that can speak HTTP can use Relic the same way.

## Built on the Terminus side

- **Board pane** (`web/board.js`): the ▦ button in a chat's header opens a board beside the chat, in the document pane's place. Pick a board, make one, or go back to the last one used in that chat. It is Relic's own page in a frame.
- **Board list** (`src/relic.ts`): terminusd asks relicd, because Relic refuses calls from other sites' pages. It uses `http://127.0.0.1:5198`; `TERMINUS_RELIC` changes that. The pane and the agents use the public address Relic puts on each board.
- **The agent knows (`src/outline.ts`):** while a board is open, each prompt to that chat carries the board as text: every object with its color, words and place (areas, then columns), the arrows, what she has selected, and what changed since the agent's last prompt. It is sent whole when something changed or the agent may have forgotten (new session, compacted), kept under about 8,000 characters, and says how to read the rest. If Relic doesn't answer in 0.7 s, only the board's name and address are sent.
- **Selection:** Relic's page posts `{relic: 1, type: 'selection', board, seq, refs}` to this page when it is embedded. The pane's title shows "2 selected". Only refs are passed on, and nothing is stored.
- **Links to objects:** an agent links a sticky as `[words](<board address>#o=<ref>)`. In a chat it looks like a yellow note, and a click opens the pane there.
- **Agents contribute (Allison, 2026-12-24).** Each prompt invites the agent to add to the open board without being asked: a few short stickies at a time, beside what they are about, under its own name. It doesn't change, move or delete what she made unless she asks, and it says in the chat what it added, with links (`INVITE` in `src/outline.ts`). How an agent's work looks on the board is Relic's side.

Tested against a separate relicd with throwaway boards. An agent given only that line read the board, added a frame with three stickies, and they appeared in the pane.

## Live since 2026-12-22

- **Address:** `https://julians-mac-mini.taila3dc77.ts.net:5198`, tailnet only. Old `http://` links to 5198 no longer open.
- **Service:** LaunchAgent `com.macmini.relicd`, from its own checkout `~/claude projects/relic-live` (detached, at `f6c9ade`). Boards are in `~/Relic`. Previews and tests use another port and their own `RELIC_HOME`.
- **To deploy a version:** `git -C ~/"claude projects"/relic-live checkout --detach <commit>`, then `npm ci && npm run build` in `whiteboard/`, then `launchctl kickstart -k gui/$(id -u)/com.macmini.relicd`.
- **Backup:** `com.macmini.relic-backup`, 03:40 nightly, dated copies in `~/Backups/relic/` (same disk).
- **Who can reach it:** this Mini and the devices Terminus allows. Relic reads the same `~/.config/terminus/devices.json` (`RELIC_DEVICES_FILE`) and refuses everything else.
- **Embedded mode:** the pane opens a board with `?embed=1`, which leaves out Relic's own way back to the board list. A board renamed in the pane keeps its old name in the pane's title until the list is loaded again.

The questions and proposals below are parked until Allison picks them up.

## Proposed for Relic (Heavy)

| # | What | Why |
|---|---|---|
| 3 | A plain-text outline of a board (`GET /boards/<id>/outline`), like the one Terminus makes now | Agents outside Terminus need it too, and then the reading order lives in one place |
| 4 | A picture of a board or a selection (PNG) | Layout and grouping are hard to judge from coordinates |
| 5 | Crew access: a small CLI or MCP server over the same API | Agents outside Terminus need boards too. Needs Allison's Go to register |

## Questions for the sprint

- Does a board belong to a chat, a project, or neither? Terminus remembers the last board per chat, on each device.
- Should an agent be able to open a board in the pane for her, or only suggest it?
- When she writes a sticky that reads like a request, is it one? Terminus's note only says which board is open.
- Two agents on one board: is Relic's "who is here" enough, or should Terminus show it too?

## First sprint, in order

1. Done: the address and the service.
2. Embedded mode, the board as text, links to stickies, the selection in the agent's line and Relic's Area tool: done, live since 2026-12-24 (Relic `5ee41eb`).
3. One real working session on a board, with Allison and one agent. What gets in the way decides the rest.

## Agents contribute on their own (built 2026-12-29 on Allison's Go; `src/contribute.ts`)

- **Switch:** "Lee adds notes", in the line under the board's title. It is per board, off until she turns it on, and saved in `~/.terminus/contribute.json`.
- **When:** she has changed something and then left the board alone for 2 minutes. The agent whose chat the board is open beside takes one look. At least 5 minutes between looks, at most 12 an hour. No look for deletes, for moving an agent's note, for what other agents write, while that agent is working in its chat, or once the board is closed.
- **What it sees:** the board as text (`src/outline.ts`), which objects she last worked on, the last few messages of the chat, the first line of its own role, and which of its notes she threw out. It has no tools. It answers with up to three short notes, each placed `near` one of hers, or with none.
- **Who writes:** Terminus adds them to Relic under that agent's name, so they carry its portrait. It can only add. If she has gone on editing by then, they wait for 30 quiet seconds.
- **Her controls:** the switch; Undo for the last batch (a note she rewrote or locked stays); and it pauses itself when two batches in a row are gone. "Start again" clears that.
- **How it runs:** `claude -p` on the Mini, Opus 5.6, in an empty folder with nothing saved, so the agent's own chat is not interrupted or filled. `src/scan.ts` leaves such one-off runs out of the chat list.
- **Cost, at API prices:** $0.037 a look measured on "Terminus 2 Ideas" (9 objects), 2 to 5 seconds. The biggest board (1,319 objects) adds about a cent.
- **Hard cap:** $1 a day over all boards. A look counts as $0.15 until its real cost is known, and only starts with that much left, so a crash or a failed look can't go over it.
- **Limits:** a board bigger than 2,000 objects is read as its first 2,000. A note near something in an area lands outside the area, in the nearest free spot.
- **Tests:** `TERMINUS_CONTRIBUTE_*` (FILE, CLAUDE, QUIET, GAP, TICK) point it at a stand-in and shorten the waits.
