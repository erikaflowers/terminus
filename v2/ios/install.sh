#!/bin/bash
# Build Terminus for iPhone/iPad, put it on <address>/app for installing from the phone itself (over Tailscale,
# from anywhere), and straight onto the phone if it's paired and on this Wi-Fi.
#   ./install.sh [device name or id, or "page" to only put it on <address>/app]
# If signing fails with "No Accounts": open Terminus2.xcodeproj in Xcode for a minute. Xcode has the Apple account
# and gets the signing profile; a build started over SSH or tmux can use the profile but can't fetch one.
set -euo pipefail
cd "$(dirname "$0")"
grep -qs DEVELOPMENT_TEAM Local.xcconfig || { echo "Put your Apple team in Local.xcconfig first: DEVELOPMENT_TEAM = XXXXXXXXXX"; exit 1; }
xcodebuild -project Terminus2.xcodeproj -scheme Terminus -configuration Release -destination 'generic/platform=iOS' -derivedDataPath .build/device \
  -allowProvisioningUpdates -quiet CURRENT_PROJECT_VERSION="$(git rev-list --count HEAD)" build
APP="$PWD/.build/device/Build/Products/Release-iphoneos/Terminus.app"
codesign --verify --deep --strict "$APP"

OUT="$HOME/.terminus/app"; STAGE="$(mktemp -d)"; trap 'rm -rf "$STAGE"' EXIT
mkdir -p -m 700 "$OUT"; mkdir "$STAGE/Payload"; cp -R "$APP" "$STAGE/Payload/"
(cd "$STAGE" && zip -qry Terminus.ipa Payload)
info() { plutil -extract "$1" raw "$APP/Info.plist"; }
printf '{"bundle":"%s","version":"%s","build":"%s","at":"%s"}\n' "$(info CFBundleIdentifier)" "$(info CFBundleShortVersionString)" "$(info CFBundleVersion)" "$(date -u +%FT%TZ)" > "$STAGE/app.json"
mv "$STAGE/Terminus.ipa" "$STAGE/app.json" "$OUT/"
echo "Ready to install from the phone: open <Terminus address>/app in Safari."

DEVICE="${1:-}"
if [ -z "$DEVICE" ]; then
  xcrun devicectl list devices --json-output "$STAGE/list" >/dev/null
  DEVICE="$(python3 -c '
import json, sys
found = [d for d in json.load(open(sys.argv[1]))["result"]["devices"] if d["hardwareProperties"].get("reality") == "physical" and d["hardwareProperties"].get("platform") in ("iOS", "iPadOS") and d["connectionProperties"].get("pairingState") == "paired" and d["connectionProperties"].get("tunnelState") != "unavailable"]
print(found[0]["identifier"] if len(found) == 1 else "")' "$STAGE/list")"
fi
if [ "$DEVICE" = page ]; then :; elif [ -n "$DEVICE" ]; then xcrun devicectl device install app --device "$DEVICE" "$APP"; else echo "No paired phone on this network, so it wasn't put on one directly."; fi
