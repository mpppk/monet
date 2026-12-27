#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
export MACOSX_DEPLOYMENT_TARGET=13.0
app=dist/monet.app/Contents
mkdir -p "$app/MacOS"
cp macos/Info.plist "$app/"
version=$(bun -p 'require("./package.json").version')
plutil -replace CFBundleVersion -string "${version%%-*}" "$app/Info.plist"
plutil -insert CFBundleShortVersionString -string "${version%%-*}" "$app/Info.plist"
xcrun swiftc -parse-as-library -O macos/main.swift -o "$app/MacOS/monet"
OUTFILE="$app/MacOS/monet-server" bun run build:binary
codesign --force --sign - "$app/MacOS/monet-server"
codesign --force --sign - dist/monet.app
