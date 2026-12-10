# Terminus 2.0 (`v2/`)

New code for Terminus 2.0. The plan is `docs/terminus-2/PRD.md`. Terminus 1.x (the Wave fork) is everything outside this folder and keeps working until 2.0 replaces it.

## terminusd (P0 + first slice of P1)

The host service. It finds every tmux pane and Claude Code session on the host, follows each session's transcript, and serves a web view: a host map of the agents, each conversation rendered as chat with a message box, and an inspector beside it. It can start agents (the same thing `launch <agent> [project]` does, detached) and type into their sessions.

- **Run:** `cd v2/terminusd && npm start` (Node 24+, no dependencies). It binds `127.0.0.1:7870` (`TERMINUS_PORT` to change).
- **On the Mini:** LaunchAgent `com.macmini.terminusd`, mounted at `https://julians-mac-mini.taila3dc77.ts.net:7840/terminus`. Logs: `~/Library/Logs/terminusd.log`.
- **Who can see it:** only the devices listed in `~/.config/terminus/devices.json`. Write that file with `npm run devices -- --deny "Device name,…"` after adding or removing a device: it allows this machine and every device owned by the same Tailscale user, minus the denied ones. Other users' devices are never allowed. On the Mini: `npm run devices -- --deny "Patton’s Mac mini,pattons-mac-mini"`.
- **What it reads:** `~/.claude/sessions/<pid>.json` (never the `.key` files beside them), `~/.claude/projects/*/<session>.jsonl`, and `tmux list-panes` / `capture-pane` (only to spot a permission prompt; pane text isn't kept or sent). Text that looks like a credential is hidden before it leaves the host (`src/redact.ts`).
- **Repo of interest (`src/repo.ts`):** for each conversation, the project folder the agent's tools touched most recently (crew agents' own Matilda folder only as a fallback), or the one Allison pinned (`~/.config/terminus/state.json`). Its facts come from the repo itself, so they read the same whichever agent works there: branch, worktree, uncommitted count, recent commits (credited to the agent from `Co-Authored-By`), open PRs and the latest CI run (`gh`, cached 2 min), Markdown docs (viewable in the app: only `.md` inside the repo, no dotfiles), the project card whose `repos:` lists it, and services.
- **Services:** found from the repo's own files (git remote, `.github/workflows`, `CNAME`, `netlify.toml`, `supabase/` plus `supabase/.temp/project-ref` only, railway/wrangler/vercel/firebase configs) and from `.env` **key names** read with `grep -o '^NAME='` (values never enter terminusd). Each links to its console. Provider health comes from the public status pages (GitHub, Netlify, Supabase, Cloudflare, Vercel, Anthropic, OpenAI), every 5 minutes.
- **Projects (project-first, `src/projects.ts`):** every folder in `~/claude projects` with branch, changed files, ahead/behind, latest commit, services and which agents are in it. A project page lists its files one folder at a time with git status (names only; Markdown opens in the app), its repo panel, and "＋ Agent here", which launches an agent, pins the repo, waits until Claude Code is ready, then sends an optional first message.
- **What it changes (`src/actions.ts`, the only file that does):**
  - **Send:** types the message into the session's tmux pane and presses Enter, as if typed. Typed in small pieces (96 characters, 14 ms apart) with Claude Code's `\` + Enter for new lines, never pasted. Claude Code tags pastes, and fast bursts it mistakes for pastes, as `<pasted_content>`, and a burst can race its paste handling and wipe the input box. The page checks each message as it lands; if it arrived short, it says so and puts the text back in the box.
  - **Keys:** Esc (interrupt), Enter, arrows and 1–9 (answering a prompt). Nothing else.
  - **Launch:** `tmux new-session -d -s <agent>[-<project>] -c Matilda/agent-<agent>`, then types `unset CLAUDECODE && clauded` (as `launch` does). Refuses a session name that already exists. Typing is refused while the session has a prompt or dialog open (text would land in the dialog).
  - Every action needs the `X-Terminus: 1` header plus JSON, comes from an allowed device, and is logged (device, action, session, length; never the text).
- **Side by side with Terminus 1:** sessions stay ordinary tmux sessions. Terminus 1, `attach <name>` and the reboot restore all see the same panes. If someone is scrolled back in a pane (tmux copy mode), sending first leaves copy mode.

Files: `src/scan.ts` (sessions and panes), `src/transcript.ts` (the only place that knows the transcript format), `src/access.ts` (device allowlist), `src/server.ts` (HTTP), `web/` (plain HTML/CSS/JS in Labrador's look; P1 moves to React with Labrador's components).

## app (Terminus 2.app, the desktop shell)

`v2/app`: a thin Electron shell. It loads the page terminusd serves (default `https://julians-mac-mini.taila3dc77.ts.net:7840/terminus`), so **UI changes need only a reload (⌘R), not a rebuild**. Rebuild only when the shell itself changes.

- **Adds:** a dock icon and a badge with how many agents need you; native notifications ("Lee needs you", "Heavy finished"; click to open that conversation); a global hotkey **⌃⌥Space** to show or hide it; ⌘N new session, ⌘0 host map; an offline screen that reconnects by itself; `terminus2://session/<id>` links (for the menu-bar companion later).
- **Holds nothing:** window size and an optional host URL in `~/Library/Application Support/Terminus 2/config.json` (`{"url": "…"}`; Help → Settings File…). No Node in the page, no file access.
- **Build:** `cd v2/app && npm install && node node_modules/electron/install.js && npm run dist` (Apple Silicon DMG, ad-hoc signed, in `dist/`). `dist.sh` builds from a staging copy because electron-builder otherwise walks up into Terminus 1's `package.json`.
- Separate app id (`dev.matilda.terminus2`) and link scheme from Terminus 1, so both can be installed side by side.
