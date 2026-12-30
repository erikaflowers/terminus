#!/bin/bash
# Build Terminus 2.app + DMG. electron-builder walks up into Terminus 1's package.json when run
# inside the repo, so we build from a staging copy outside it (APFS clones: fast, no extra space).
set -euo pipefail
cd "$(dirname "$0")"
STAGE="${TMPDIR:-/tmp}/terminus2-build"
rm -rf "$STAGE"; mkdir -p "$STAGE"
cp -c -R main.js preload.js offline.html package.json build node_modules "$STAGE/"
(cd "$STAGE" && CSC_IDENTITY_AUTO_DISCOVERY=false ./node_modules/.bin/electron-builder --mac dmg --arm64)
mkdir -p dist && cp "$STAGE"/dist/*.dmg dist/ && rm -rf dist/mac-arm64 && cp -c -R "$STAGE/dist/mac-arm64" dist/
ls -la dist/*.dmg
