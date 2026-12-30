#!/bin/sh
# Build an unsigned development bundle only; never installs, launches, signs or grants permissions.
set -eu
package_dir=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
swift build --package-path "$package_dir" --product CubiqoRuntime
bin_dir=$(swift build --package-path "$package_dir" --show-bin-path)
app="$package_dir/.build/Cubiqo Phase 0.app"
mkdir -p "$app/Contents/MacOS"
cp "$bin_dir/CubiqoRuntime" "$app/Contents/MacOS/CubiqoRuntime"
cp "$package_dir/Support/Info.plist" "$app/Contents/Info.plist"
plutil -lint "$app/Contents/Info.plist"
printf 'Development bundle: %s\n' "$app"
