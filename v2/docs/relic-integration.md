# Relic in Terminus: what's built, what's next

For the sprint with Allison, Heavy (Relic) and Renner (Terminus). Written 2026-12-22 against Relic `9b2d08c` (tag `relic-wb-M2`).

**The split.** Relic stays its own app, repo and server (`relicd`). Terminus never imports Relic code or reads its files. It uses three things Relic already has: a board's web address, the HTTP API, and the `X-Relic-Agent` name on writes. Anything else that can speak HTTP can use Relic the same way.

## Built on the Terminus side

- **Board pane** (`web/board.js`): the ▦ button in a chat's header opens a board beside the chat, in the document pane's place. Pick a board, make one, or go back to the last one used in that chat. It is Relic's own page in a frame.
- **Board list** (`src/relic.ts`): terminusd asks relicd, because Relic refuses calls from other sites' pages. It uses `http://127.0.0.1:5198`; `TERMINUS_RELIC` changes that. The pane and the agents use the public address Relic puts on each board.
- **The agent knows:** while a board is open, each prompt to that chat carries a line naming the board, its API address and the header to send. "The board" means that one.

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
| 2 | Tell the parent page what is selected: `postMessage({relic: 1, board, name, selection: [refs]}, <allowed origin>)` when the selection or name changes | "These three" in the chat can then mean the stickies she has selected. Terminus would add the refs to the agent's line |
| 3 | A plain-text outline of a board (`GET /boards/<id>/outline`): areas, columns and connections in reading order | Agents get JSON today. An outline is cheaper to read, and Relic's column-first order is already decided |
| 4 | A picture of a board or a selection (PNG) | Layout and grouping are hard to judge from coordinates |
| 5 | Crew access: a small CLI or MCP server over the same API | Agents outside Terminus need boards too. Needs Allison's Go to register |

## Questions for the sprint

- Does a board belong to a chat, a project, or neither? Terminus remembers the last board per chat, on each device.
- Should an agent be able to open a board in the pane for her, or only suggest it?
- When she writes a sticky that reads like a request, is it one? Terminus's note only says which board is open.
- Two agents on one board: is Relic's "who is here" enough, or should Terminus show it too?

## First sprint, in order

1. Done: the address and the service.
2. Embedded mode: done. Next, Heavy: the selection message. Renner: put the selection in the agent's line.
3. One real working session on a board, with Allison and one agent. What gets in the way decides the rest.
