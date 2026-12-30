# Terminus 2.0: PRD (draft 0.2)

**Author:** Renner (Terminus 1's original builder), from Allison's brief of 2026-12-09.
**Status:** Draft. Allison answered the open questions on 2026-12-09 (see §8). Nothing is built yet. Branch `feature/terminus-2.0`. Private repo; stays private.
**One line:** Terminus becomes the window onto the Mac Mini. It shows every agent, every project and every web thing the Mini runs, automatically. Each conversation has a shared sidebar that both Allison and the agent read and write. Relic, the whiteboard, lives inside it.

---

## 1. Why now

Terminus 1 is a fork of the Wave terminal (Go plus Electron), built in early 2026. Back then, terminal multiplexers were the way to run agents. It works and it's stable (0.15.x). But it has fallen behind on four counts:

- **It's still a terminal.** Agents are scrolling text in columns. Claude Code now writes a structured record of every message, tool call, diff and to-do as it goes. Terminus throws that structure away and shows the raw terminal.
- **Nothing is automatic.** Allison has to remember which tmux session is which, which tailnet port serves which dashboard, which card tracks which project. She has said plainly that she has lost track. The Projects board, MatildaHome, the ledger, ov-desk, Labrador and the tailnet routes are all separate places she forgets to look.
- **There's no shared surface.** A plan, a checklist, the links an agent shared, the PR it opened: today these sit in the scrollback or in files nobody opens. Allison and the agent can't both look at one current "where are we" panel.
- **It's hard to change.** We're 197+ commits behind upstream Wave, the merges conflict, and the parts we actually use are a small slice of a large terminal app.

## 2. Principles

1. **The Mini holds the work; Terminus is only a window.** Sessions keep running in tmux on the host. That way they survive a closed laptop, and the reboot restore (`crew-sessions.sh`) keeps working. This settles one thing T3 does differently: T3 owns its agent processes, and we don't want that.
2. **Show it; don't make her remember it.** Anything running on the host appears without being registered: sessions, dev servers, tailnet routes, worktrees, PRs.
3. **Agents are first-class users.** Every shared surface (the sidebar, plan, checklist, links and whiteboard) has an API that agents call through MCP. Allison and the agent edit the same object.
4. **High fidelity and web-native.** It should look and feel like the Claude app, not an old command-line program. The layout and visual language are lifted from Labrador (§3.0). The terminal is still one click away, but it's no longer the default view.
5. **A real app over one host service.** The Mac app (a proper dock icon) is the main way in; the browser and the phone are other views of the same service on the host. None of them holds state of its own. A new device needs only the tailnet and a pairing code.
6. **Not tied to the Mini.** "Host" is a setting, so a second host (the Studio, or someone else's box) could be added later. No hard-coded paths, names or crew. Built for Allison first; opening it up is not on the roadmap.
7. **Read first, safe by default.** Watching is free; anything that acts (typing into a session, launching or killing one) is explicit and logged. Transcripts can contain secrets, so the client never stores them long-term.

## 3. The pieces

### 3.0 Look and layout: lifted from Labrador

Labrador already solved most of this layout, so 2.0 starts from it rather than from scratch. Labrador is React 19 with plain CSS and a theme system, the same stack the 2.0 client uses.

| Labrador piece (`labrador/src/`) | Becomes in Terminus 2.0 |
|---|---|
| `AppShell`, `layout.css` | The three-pane shell: left navigator, header, centre, right inspector |
| `Sidebar` | Left navigator: hosts, projects, sessions (grouped by project, with state dots), places, boards |
| `TopNav`, `StatusBar` | Header: who you're talking to (agent, color, project, copy name), branch; status bar: host health, attention count |
| `Chat`, `ChatMessage`, `ChatInput`, `markdown.css`, `tool-calls.css` | Conversation view (3.2): messages, tool-call cards, the message box |
| `Inspector`, `inspector.css` | The inspector (3.3) |
| `DocumentCard`, `DocumentViewerModal` | Links to plans, briefs and Markdown files, opened in place |
| `themes/`, `ThemeEditor` | Themes, including per-agent accent colors |
| `ContextSparkline` | Context-window use per session |

**Copied, not shared.** Labrador stays its own product (§8). We copy these components into `v2/` and adapt them. No shared package, so neither app's changes break the other.

### 3.1 Host Map: a live, spatial view of the host

A canvas of every tmux session on the host, updated live and grouped by project.

- **Each session is a card** showing:
  - which agent it is (persona, color, avatar) and which project and folder
  - its state: working, **waiting on you**, idle, stopped, or crashed
  - a one-line "now doing" taken from its latest tool call or its own status post
  - how long it has run, and its git branch and worktree
  - its open PRs, and the dev servers and ports it started
- **Spatial:** cards sit on a canvas in clusters by project, with lines where agents share a repo or hand work to each other. It uses the same canvas engine as Relic (3.5), so the map and the whiteboard are one surface type.
- **Attention queue:** a short list across the top, such as "Muno is waiting on a permission prompt · Heavy finished 12 min ago · Lee has an open PR". One click goes to the right session.
- **Non-Claude sessions** (shells, Codex, dev servers, the `dev` windows) still appear, with less detail.

### 3.2 Conversation view: the agent, rendered properly

Selecting a session opens its conversation as a modern chat, not a terminal.

- **Source:** Claude Code's own session record (`~/.claude/projects/<folder>/<session-id>.jsonl`). It's written live and holds every message, tool call and result. The host service follows the file as it grows.
- **Rendering:**
  - Messages are formatted Markdown.
  - Tool calls are collapsible cards: an edit shows its diff, a shell command shows its command and output, a file read shows a link.
  - Subagents nest under the call that started them, and the agent's to-do list shows as live checkboxes.
- **Input** still goes to the real session, typed into its tmux pane, so the session stays exactly as it is now. A permission prompt shows up as buttons. Esc and interrupt are buttons. A message box with history replaces raw typing.
- **A terminal drawer** opens the real terminal for that pane when the record isn't enough (interactive commands, a non-Claude tool, debugging).
- **Always clear who you're talking to:** the agent's name, color, project and copy name (e.g. "Lee (newsite)") are pinned at the top. That replaces the "which pane am I in" guesswork.

### 3.3 Inspector: a mini dashboard shared by you and the agent

A sidebar attached to every conversation, and also viewable per project.

| Section | Filled by | Notes |
|---|---|---|
| **Plan** | the agent (MCP) or Allison | Markdown with checkboxes; it can mirror a `PLAN.md` in the repo. |
| **Milestones / checklist** | both | Checking a box in the UI is the same as the agent checking it. |
| **Now / next / blocked** | the agent's status posts, the Stop hook | Replaces "scroll up to find where we were". |
| **Links** | harvested automatically, plus pinned | The repo, branch, PRs, files changed, URLs in the conversation, plans and briefs, tailnet pages. |
| **Servers** | host scan | The ports this session started, with health and an Open button. |
| **Project** | the project index (3.6) | The project's status, inbox and latest log line, shown where she actually looks. |
| **Notes** | both | Scratch space for the session. |

- **How the agent sees it:** a Terminus MCP server reachable only on the tailnet. Its tools include `inspector.get`, `plan.set`, `checklist.check`, `links.add`, `status.post("now doing…")` and `note.add`. The tool list is short, so it doesn't crowd the agent's context. Crew instructions (a short section in `Matilda/CLAUDE.md`) tell agents to keep their inspector current.
- **How it stays live without the agent's help:** Claude Code hooks (on each tool call, at stop, on notifications, on each prompt) report events to the host service. The links and "now doing" fill in even if the agent never calls a tool. We already do a version of this with the Hopper inbox and Claude Status.

### 3.4 Places: every web thing on the host

A list built automatically, from three sources, of everything the host serves:

- the tailnet routes (`tailscale serve status`)
- the dev port registry
- the LaunchAgent dashboards: MatildaHome, the Projects board, the ledger, ov-desk, Labrador and the Sunny Day demo

Each has a health dot and opens in an in-app tab beside the conversation. That's the end of "I forget the ports".

### 3.5 Relic board: the whiteboard, inside Terminus

The white whale: a Mural-style board that Allison and agents both work in, live.

- **Stickies, frames, connectors, text and simple diagrams.** It's multiplayer through a shared data model that syncs (a CRDT such as Yjs), so a human cursor and an agent's edits merge cleanly.
- **Agents are on the board** through MCP. Their tools include `board.read`, `sticky.add/move/update`, `connect`, `frame.add`, `cluster("group these by theme")` and `diagram.from_mermaid`. An agent's sticky shows the agent's color and avatar.
- **One board per project** (it appears in that project's inspector), plus a global "Studio wall".
- **Later:** Relic's harness engine (the Source, Transform, Prompt, Agent and Sink nodes that already exist in the `relic` repo) shares this canvas. A board can grow into a machine that runs. Relic lives in Terminus. Labrador stays separate (§8).

### 3.6 Projects index: durable, and part of the app

The card board as a separate page is retired from Allison's view; she has never used it, and it's too busy visually. What stays is the **index**: a durable list of every repo and project, built into Terminus.

- **Built automatically.** terminusd lists every repo under the host's projects folder (`~/claude projects/`), its GitHub remote, branches, worktrees and open PRs, and which sessions are working in it. No registering.
- **The durable part stays in files.** The existing card files (`Matilda/projects/*.md`) are the record of what each project is, its state and its inbox and log. Agents keep using the `card` command. Terminus reads and writes the same files, so nothing is lost and git keeps the history.
- **Shown simply.** In the left navigator, projects are a plain list: name, a state dot, the latest line, and which agents are in it. Opening one gives its page: sessions, places, board, inbox, log, PRs. Repos with no card show up too, with a "make a card" button.
- **The board page keeps running** underneath for now, so nothing breaks, and is switched off once the index covers it.

### 3.7 Focus and control

- **Cmd-K** switches across sessions, projects, places and boards.
- **Terminus knows which session is focused.** It sends notifications to the right one, and the header and inspector follow it.
- **Lifecycle:**
  - New session: pick an agent and a project and it launches (`launch <agent> <project>`), copies included.
  - "Shutdown protocol" for one agent or all of them.
  - **Reboot readiness:** a view of who has unsaved work, plus the restore report after a reboot. This is today's manual checklist, built in.
- **Phone:** the Host Map, attention queue, conversations, permission buttons and the board all work on a phone over the tailnet.

## 4. Architecture

```
 Browser / phone (PWA)        Mac app (Electron, dock icon)
          \                        /
           WebSocket + HTTPS (tailnet only, device pairing)
                         |
          terminusd  (host service on the Mini, Node/TypeScript)
  ┌───────────────┬───────────────┬──────────────┬───────────────┐
  │ session scan  │ transcript    │ hook events  │ places scan   │
  │ tmux panes →  │ tailer (JSONL)│ (local       │ tailscale     │
  │ claude pid →  │ → normalized  │ socket)      │ serve, ports, │
  │ session id    │ event stream  │              │ LaunchAgents  │
  ├───────────────┴───────────────┴──────────────┴───────────────┤
  │ store: SQLite (inspector, links, status, board snapshots)    │
  │ MCP server for agents  ·  pty bridge to tmux (terminal drawer)│
  │ git/gh poller (branches, worktrees, PRs)  ·  card reader      │
  └──────────────────────────────────────────────────────────────┘
                         |
         tmux sessions (unchanged): Claude Code, shells, dev servers
```

- **terminusd** is the only new thing that runs on the host. It is one LaunchAgent with a stack doctrine entry.
  - **How it finds sessions:**
    - `tmux list-panes -a` gives each pane's process.
    - From there it finds the `claude` process and its `~/.claude/sessions/<pid>.json` (the same method `crew-sessions.sh` uses today), which gives the session id.
    - The session id gives the conversation record.
  - **The agent's identity** comes from the folder (`agent-*`) and the tmux name (`<agent>-<project>`).
- **The client** is a new React and TypeScript web app (Vite) that terminusd serves. The terminal drawer uses xterm.js through a terminal bridge on the host, so clients don't need SSH. The Mac app is Electron around the same client: a proper dock icon and badge, a global hotkey, native notifications, a menu-bar item, launch at login and Touch ID for risky actions. It keeps no data of its own. See §9 for why Electron and not native Swift.
- **New code, not more Wave.** 2.0 lives in this repo under `v2/` (separate package). The Wave-based 1.x stays on `main` and keeps working until 2.0 replaces it day to day. Then 1.x is frozen and later removed. Kept from 1.x: the home-session model, the picker and launch flow, agent colors and personas, and the lessons in `docs/REVIEW-2026-09-26.md`.
- **The Claude Code record format isn't a published API** and can change between versions. All parsing goes through one adapter with fixtures from real sessions and a "show raw" fallback. Claude Code's newer official surfaces (the Agent SDK, remote control from the Claude apps) are evaluated in the spike. If one gives a stable feed of events without taking sessions out of tmux, we use it.
- **Security:**
  - Reachable on the tailnet only, with pairing for each device and an approval step for new ones.
  - The agent MCP is limited to the inspector, the board and status. It has no shell and no file writes.
  - Actions are logged. Typing into a session needs a paired device.
  - Clients don't keep transcripts on disk, and known secret patterns are hidden in the view.

## 5. What this replaces (one place, not seven)

| Today | In 2.0 |
|---|---|
| Terminus 1 panes and the crew panel | Host Map + conversations |
| Projects board (cards) she never opens | Projects index in the navigator (3.6); the card files stay as the durable record |
| Remembering tailnet ports | Places |
| Hopper inbox, Claude Status | Hook events in the inspector and attention queue |
| Manual reboot checklist | Reboot readiness + restore report |
| Relic as a separate canvas | Relic board inside Terminus (3.5). Labrador stays separate (§8) |

The board and the dashboards keep running underneath. 2.0 surfaces them; it doesn't rewrite them.

## 6. Phases

| Phase | Delivers | Done when |
|---|---|---|
| **P0 Spike** (built 2026-12-09, `v2/terminusd`) | terminusd finds every session on the Mini and follows the records; a read-only web page on the tailnet shows the Host Map and one rendered conversation. Check the record format against the current Claude Code; try the hooks. | Allison opens it on her phone and sees the crew live. |
| **P1 Observer** (started 2026-12-09: message box, live chat, prompt buttons, Stop, launcher are in) | The Labrador-derived shell; the Mac app (Electron, dock icon) and the native menu-bar companion; Host Map with states and the attention queue; read-only conversations; terminal drawer with input; Places; the projects index; Cmd-K. Used daily alongside Terminus 1. | She stops opening tailnet URLs by hand. |
| **P2 Inspector + MCP** | Plan, checklist, links (harvested automatically), now/next, servers, the project card in context. Agents write to it; the crew instructions are updated. | She and an agent check off the same plan. |
| **P3 Chat-native** | Message box, permission buttons, interrupt, launch and copies, shutdown and reboot readiness, notifications, phone polish. | Terminus 1 isn't needed for daily work. |
| **P4 Relic board** | Live board with agents as participants: stickies, clusters, diagrams; boards per project and the global wall. | We run a planning session on stickies together. |
| **P5 Second host (optional)** | Host-agnostic setup and install script; the Studio as a second host. Stays private. | Terminus shows the Studio's sessions next to the Mini's. |

**Crew:** Renner builds terminusd and the host side. Siddig writes the API and event contract first (the standing hand-off). Heavy builds the client against it. Qin reviews before P1 and P3 ship.

## 7. Risks

- **It becomes one more dashboard.** The cure is §5: every phase retires something she checks today.
- **The record format changes.** One adapter, fixtures, a raw fallback, and a pinned, tested Claude Code version on the Mini.
- **Typing into tmux is fragile** (paste limits, long lines; we hit this launching Muno). Send through tmux's paste buffer rather than simulated keystrokes, and confirm the message landed in the record.
- **Scope.** The board is the most ambitious piece. It comes after the observer and the inspector prove themselves.
- **Cost:** none ongoing. It reads local files; no model calls of its own. Anything later that summarizes with a model states its cost first.

## 8. Decisions (Allison, 2026-12-09)

1. **Labrador stays separate.** They're related but not the same thing. Terminus is the software-factory wrapper: a view into Claude Code and the tmux world, self-hosted. Labrador is the evolved web-chat idea: a cloud-oriented, eternal-memory personality engine, a persistent parallel voice, which the agent setup here lacks entirely. ("Jarvis vs. Ultron vs. Vision.") Their relationship needs a deeper brainstorm with Allison and Julian later. For now: no integration; Terminus copies Labrador's UI pieces (3.0).
2. **It's a real app.** A dock icon and OS hooks matter. Electron is fine if it keeps things easy; native macOS and iOS are open questions, with pros and cons in §9.
3. **Retire the card board page; keep a durable index inside Terminus** (3.6).
4. **Keep the name.** Terminus is Gallow's flagship and seat of power in *The Dauntless Gambit*, a counterpart to Matilda, the hero's ship. **Look:** lift Labrador's design (3.0).
5. **Private.** Too bespoke for anyone else for now; opening it up isn't on the roadmap.

## 9. The app shell: Electron or native

| | Electron (recommended) | Native Swift (macOS + iOS) | Tauri |
|---|---|---|---|
| Code | One React client for the Mac, the browser and the phone | A second UI for each platform, besides the web client the phone uses | One React client, in the system WebView |
| Reuse | Labrador's components as they are; Terminus 1 is Electron, so we know its quirks | None of the UI | Most of the UI; new Rust shell |
| OS hooks | Dock icon and badge, notifications, global hotkey, menu bar, launch at login, Touch ID, deep links | All of those, plus widgets, Shortcuts and Siri, Focus filters, Live Activities, Handoff | Most of Electron's list |
| Cost | ~150 MB app and some memory per window | Leanest and most native feel | Small app; Safari engine quirks |
| Time to P1 | Weeks | Months | Weeks, plus learning Rust |

**Decided (2026-12-09): Electron is the desktop app, plus a native menu-bar companion.**

- **The desktop app is Electron.** Every window, conversation, inspector and board lives there.
- **The menu-bar companion is a small native Swift app** that Allison can leave running all day. It shows agent status at a glance: one dot per agent (working, needs you, idle) and a count in the menu bar when someone needs her. Its menu lists the agents with their "now doing" line.
- **It's a companion, not a second app.** It reads status from terminusd (the same `/api/host` feed the web view uses) and every click hands off to the Electron app through a deep link (`terminus://session/<id>`), which opens or focuses that conversation. It has no conversation view, no inspector and no settings beyond which host to watch.
- **Why native for this piece:** it's always on, so it should be tiny (a few MB of memory, not an Electron process). Native also gets the things Electron can't: macOS widgets, a Shortcuts action ("which agents need me?") and later a Live Activity on the iPhone. It's small enough that a second codebase is cheap.
- **When:** P1 alongside the Electron app; it needs only `/api/host` and the deep link.

**Earlier recommendation, for the record:** Electron for the Mac app now. On the phone, a home-screen web app first (iOS gives those push notifications). If she later wants a widget, a Live Activity for "Muno needs a yes", or Shortcuts, add a small native Swift companion that talks to the same terminusd. That avoids rewriting the client.
