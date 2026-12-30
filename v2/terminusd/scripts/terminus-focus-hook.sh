#!/bin/bash
# Claude Code UserPromptSubmit hook (synchronous): print this chat's Terminus focus, so the agent knows
# which project Allison means. terminusd answers with nothing when the chat's focus is on Auto or the
# session isn't a Terminus-visible tmux chat; Claude Code adds whatever is printed to the prompt's context.
# Installed as ~/.claude/terminus-focus-hook.sh. One-second cap, always exits 0: if terminusd is down,
# nothing is added and the prompt goes through as usual.
sid=$(head -c 65536 | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([0-9a-f-]\{36\}\)".*/\1/p' | head -1)
pane=${TMUX_PANE:-}
curl -s -m 1 -G "http://127.0.0.1:${TERMINUS_PORT:-7870}/api/focus" --data-urlencode hook=1 \
  --data-urlencode "sid=$sid" --data-urlencode "pane=$pane" 2>/dev/null
exit 0
