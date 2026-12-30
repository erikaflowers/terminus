#!/bin/bash
# Build Terminus for iPhone/iPad and put it on a device paired with this Mac (same Wi-Fi or cable).
# ./install.sh [device name or id]   With no argument it takes the only device that's connected.
set -euo pipefail
cd "$(dirname "$0")"
grep -qs DEVELOPMENT_TEAM Local.xcconfig || { echo "Put your Apple team in Local.xcconfig first: DEVELOPMENT_TEAM = XXXXXXXXXX"; exit 1; }
DEVICE="${1:-}"
if [ -z "$DEVICE" ]; then
  LIST="$(mktemp)"; trap 'rm -f "$LIST"' EXIT
  xcrun devicectl list devices --json-output "$LIST" >/dev/null
  DEVICE="$(python3 -c '
import json, sys
found = [d for d in json.load(open(sys.argv[1]))["result"]["devices"] if d["hardwareProperties"].get("reality") == "physical" and d["hardwareProperties"].get("platform") in ("iOS", "iPadOS") and d["connectionProperties"].get("pairingState") == "paired"]
if len(found) != 1: sys.exit("Name the device: " + (", ".join(d["deviceProperties"]["name"] for d in found) or "none is paired"))
print(found[0]["identifier"])' "$LIST")"
fi
xcodebuild -project Terminus2.xcodeproj -scheme Terminus -configuration Release -destination 'generic/platform=iOS' -derivedDataPath .build/device -quiet build
xcrun devicectl device install app --device "$DEVICE" .build/device/Build/Products/Release-iphoneos/Terminus.app
