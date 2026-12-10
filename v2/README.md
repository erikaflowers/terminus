# Terminus 2.0 (`v2/`)

New code for Terminus 2.0. The plan is `docs/terminus-2/PRD.md`. Terminus 1.x (the Wave fork) is everything outside this folder and keeps working until 2.0 replaces it.

## terminusd (P0 spike)

A read-only host service. It finds every tmux pane and Claude Code session on the host, follows each session's transcript, and serves a web view: a host map of the agents and each conversation rendered as chat, with an inspector beside it.

- **Run:** `cd v2/terminusd && npm start` (Node 24+, no dependencies). It binds `127.0.0.1:7870` (`TERMINUS_PORT` to change).
- **On the Mini:** LaunchAgent `com.macmini.terminusd`, mounted at `https://julians-mac-mini.taila3dc77.ts.net:7840/terminus`. Logs: `~/Library/Logs/terminusd.log`.
- **Who can see it:** only the devices listed in `~/.config/terminus/devices.json`. Write that file with `npm run devices -- --deny "Device name,…"` after adding or removing a device: it allows this machine and every device owned by the same Tailscale user, minus the denied ones. Other users' devices are never allowed. On the Mini: `npm run devices -- --deny "Patton’s Mac mini,pattons-mac-mini"`.
- **What it reads:** `~/.claude/sessions/<pid>.json` (never the `.key` files beside them), `~/.claude/projects/*/<session>.jsonl`, and `tmux list-panes` / `capture-pane` (only to spot a permission prompt; pane text isn't kept or sent). Text that looks like a credential is hidden before it leaves the host (`src/redact.ts`).
- **What it writes:** nothing, apart from its log. It never types into a session.

Files: `src/scan.ts` (sessions and panes), `src/transcript.ts` (the only place that knows the transcript format), `src/access.ts` (device allowlist), `src/server.ts` (HTTP), `web/` (plain HTML/CSS/JS in Labrador's look; P1 moves to React with Labrador's components).
