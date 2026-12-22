# Relic in Terminus: what's built, what's next

For the sprint with Allison, Heavy (Relic) and Renner (Terminus). Written 2026-12-22 against Relic `9b2d08c` (tag `relic-wb-M2`).

**The split.** Relic stays its own app, repo and server (`relicd`). Terminus never imports Relic code or reads its files. It uses three things Relic already has: a board's web address, the HTTP API, and the `X-Relic-Agent` name on writes. Anything else that can speak HTTP can use Relic the same way.

## Built on the Terminus side

- **Board pane** (`web/board.js`): the ▦ button in a chat's header opens a board beside the chat, in the document pane's place. Pick a board, make one, or go back to the last one used in that chat. It is Relic's own page in a frame.
- **Board list** (`src/relic.ts`): terminusd asks relicd, because Relic refuses calls from other sites' pages. `TERMINUS_RELIC` sets the address; the default is the preview.
- **The agent knows:** while a board is open, each prompt to that chat carries a line naming the board, its API address and the header to send. "The board" means that one.

Tested against a separate relicd with throwaway boards. An agent given only that line read the board, added a frame with three stickies, and they appeared in the pane.

## Needs Allison's Go

1. **An https address for Relic.** Terminus is served over https, and a browser won't show an http page inside an https one. Until this exists the pane offers "Open it in its own window". Proposal: a tailnet-only port of its own (Relic uses absolute paths, so it can't be a `:7840/<name>` route; stack doctrine §9c, "Apps on their own port"), with `RELIC_PUBLIC_URL` set to it.
2. **Relic as a service.** Today it runs by hand in tmux `dev:relic-preview`, with its boards inside a checkout, and does not come back after a reboot. Proposal: a LaunchAgent, a data folder outside any checkout, and a nightly backup.

## Proposed for Relic (Heavy)

| # | What | Why |
|---|---|---|
| 1 | An embedded mode, such as `?embed=1`: hide the back arrow, and keep the page on this board | Terminus already has the title and the board list, so they show twice |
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

1. Go on the address and the service, then the pane works in the Mac app and on her phone.
2. Heavy: embedded mode and the selection message. Renner: put the selection in the agent's line.
3. One real working session on a board, with Allison and one agent. What gets in the way decides the rest.
