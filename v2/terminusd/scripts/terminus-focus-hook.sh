#!/bin/bash
# Claude Code UserPromptSubmit hook (synchronous): print this chat's Terminus focus, so the agent knows
# which project Allison means, and which device she sent the message from. terminusd matches the prompt to
# what was just sent through Terminus; it answers with nothing when the chat's focus is on Auto and the
# words came from somewhere else. Claude Code adds whatever is printed to the prompt's context.
# Installed as ~/.claude/terminus-focus-hook.sh. One-second cap, always exits 0: if terminusd is down,
# nothing is added and the prompt goes through as usual.
curl -s -f -m 1 -X POST -H 'Content-Type: application/json' -H 'X-Terminus-Hook: 1' -H "X-Terminus-Pane: ${TMUX_PANE:-}" \
  --data-binary @- "http://127.0.0.1:${TERMINUS_PORT:-7870}/api/focus" 2>/dev/null
exit 0
