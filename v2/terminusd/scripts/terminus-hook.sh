#!/bin/bash
# Claude Code hook → terminusd's event feed. Installed as ~/.claude/terminus-hook.sh and set in
# ~/.claude/settings.json as an async command hook on a handful of events (see v2/README.md).
# Async, one-second cap, silent, always exits 0: if terminusd is down nothing happens.
curl -s -m 1 -o /dev/null -X POST -H 'Content-Type: application/json' -H 'X-Terminus-Hook: 1' \
  --data-binary @- "http://127.0.0.1:${TERMINUS_PORT:-7870}/api/hook" 2>/dev/null
exit 0
