#!/bin/sh
# Start our own loopback-only server before loading WebKit. Refuse port
# conflicts, use no credentials, never click Start, never send an offer.
set -eu
cd "$(dirname "$0")/.."
dir=$(mktemp -d "${TMPDIR:-/tmp}/cubiqo-webkit.XXXXXXXX")
trap 'rm -rf "$dir"' EXIT
app="$dir/QA.app"
mkdir -p "$app/Contents/MacOS"
cp Support/Info.plist "$app/Contents/Info.plist"
/usr/libexec/PlistBuddy -c 'Set :CFBundleIdentifier ai.cubiqo.runtime.webkittest' "$app/Contents/Info.plist"
swiftc -parse-as-library Support/WebKitCheck.swift -o "$app/Contents/MacOS/CubiqoRuntime"
codesign -s - --force "$app"
node --input-type=module - "$app/Contents/MacOS/CubiqoRuntime" <<'JS'
import { createProbe } from './provider-probe/server.mjs';
import { spawn } from 'node:child_process';
const server = createProbe({key:'offline',fetchImpl:async()=>{throw Error('No upstream');}});
server.listen(8765,'127.0.0.1',()=>{
  const child=spawn(process.argv[2],[],{stdio:'inherit', timeout:25000});
  child.on('exit',code=>{
    process.exitCode=code??1;
    server.close();
    server.closeAllConnections();
  });
});
JS
