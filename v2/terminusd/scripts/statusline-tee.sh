#!/bin/bash
# Terminus 2: keep the latest status-line input per session so terminusd can show the same status
# bar in the app, then hand the input to the real status line unchanged.
# Installed as ~/.claude/terminus-statusline.sh; settings.json statusLine points here.
# The input is Claude Code's own status JSON (model, context %, rate limits, cost, cwd). No secrets.
input=$(cat)
dir="$HOME/.claude/terminus-status"
sid=$(printf '%s' "$input" | /opt/homebrew/bin/jq -r '.session_id // empty' 2>/dev/null)
if [[ "$sid" =~ ^[0-9a-f-]{36}$ ]]; then
  [[ -d "$dir" ]] || mkdir -m 700 -p "$dir"
  printf '%s' "$input" > "$dir/.$sid.tmp" && mv -f "$dir/.$sid.tmp" "$dir/$sid.json"
fi
printf '%s' "$input" | "$HOME/.claude/claude-statusline.sh"
