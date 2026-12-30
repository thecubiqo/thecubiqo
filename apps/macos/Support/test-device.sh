#!/bin/sh
# Run only by explicit request on a Mac. Never grant or reset permissions.
set -eu
app=${1:-"$HOME/Library/Application Support/Cubiqo/NativeTests/Cubiqo Phase 0.app"}
case "$app" in
    /*) ;;
    *) echo "Provide an absolute path to the development app." >&2; exit 2 ;;
esac
test -d "$app" || { echo "Build and sign the development bundle first. See apps/macos/README.md." >&2; exit 2; }
test "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")" = ai.cubiqo.runtime.phase0
/usr/bin/codesign --verify --strict "$app"
umask 077
report=$(mktemp -d "${TMPDIR:-/tmp}/cubiqo-device.XXXXXXXX")
log="$report/proof.log"
touch "$log"
trap 'rm -f "$log"; rmdir "$report"' EXIT
echo "Local diagnostic only. Allow microphone and Screen Recording for Cubiqo Phase 0 if prompted."
/usr/bin/open -n -W --stdout "$log" "$app" --args --cubiqo-device-proof &
launcher=$!
# The 15s test is bounded separately from macOS consent prompts. Never kill
# an arbitrary app or retry automatically if the user leaves a prompt open.
elapsed=0
while kill -0 "$launcher" 2>/dev/null; do
    if [ "$elapsed" -ge 120 ]; then
        kill "$launcher" 2>/dev/null || true
        echo "Timed out waiting for the app. Cancel any pending prompt and close the test window." >&2
        exit 3
    fi
    sleep 1
    elapsed=$((elapsed+1))
done
wait "$launcher"
grep '^CUBIQO_DEVICE_PROOF ' "$log" || { echo "No device report was returned." >&2; exit 1; }
grep -qx 'CUBIQO_DEVICE_PROOF RESULT=PASS microphone=passed screen=passed' "$log" &&
grep -qx 'CUBIQO_DEVICE_PROOF finished; mic_running=false screen_running=false' "$log" || exit 1
