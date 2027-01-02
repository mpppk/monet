#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
export MACOSX_DEPLOYMENT_TARGET=13.0
app=dist/monet.app/Contents
mkdir -p "$app/MacOS" "$app/Resources"
cp macos/Info.plist "$app/"
iconset_dir=$(mktemp -d)
trap 'rm -rf "$iconset_dir"' EXIT
iconset="$iconset_dir/AppIcon.iconset"
mkdir -p "$iconset"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" macos/AppIcon.png --out "$iconset/icon_${size}x${size}.png" >/dev/null
  double=$((size * 2))
  sips -z "$double" "$double" macos/AppIcon.png --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$app/Resources/AppIcon.icns"
version=$(bun -p 'require("./package.json").version')
plutil -replace CFBundleVersion -string "${version%%-*}" "$app/Info.plist"
plutil -insert CFBundleShortVersionString -string "${version%%-*}" "$app/Info.plist"
if [[ "${CI:-}" == "true" ]]; then
  xcrun swiftc -parse-as-library macos/BrowserTabs.swift macos/tests/BrowserTabsTests.swift -o "$iconset_dir/test-tabs"
  "$iconset_dir/test-tabs"
  xcrun swiftc -parse-as-library macos/OpenPanel.swift macos/tests/OpenPanelTests.swift -o "$iconset_dir/test-open-panel"
  "$iconset_dir/test-open-panel"
fi
xcrun swiftc -parse-as-library -O macos/main.swift macos/BrowserTabs.swift macos/OpenPanel.swift -o "$app/MacOS/monet"
OUTFILE="$app/MacOS/monet-server" bun run build:binary
codesign --force --sign - "$app/MacOS/monet-server"
codesign --force --sign - dist/monet.app
