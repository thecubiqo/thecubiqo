# Cubiqo for macOS • development runtime

Build on macOS 14 or newer from the repository root. The conversation simulator, local device check, embedded Live panel, and manual Accessibility trial are separate. Opening the app never starts a paid session.

## Build and verify

```sh
swift run --package-path apps/macos CubiqoRuntimeSmoke
swift test --package-path apps/macos
sh apps/macos/Support/build-app.sh
sh apps/macos/Support/test-webkit.sh
node --test apps/macos/provider-probe/*.test.mjs
```

The smoke command works with Command Line Tools. For XCTest use Xcode on macOS or the portable Swift job on Linux. The WebKit check needs a logged-in Mac, Node 22+ and free loopback port 8765. It loads the real probe page and produces a local WebRTC offer. No mic, camera, screen, API key or network provider is used.

## Local hardware check

Use one stable development bundle. For a first installation, run these commands after building. They refuse to replace an existing copy.

```sh
(
  set -eu
  app="$PWD/apps/macos/.build/Cubiqo Phase 0.app"
  target="$HOME/Library/Application Support/Cubiqo/NativeTests/Cubiqo Phase 0.app"
  test ! -e "$target"
  codesign --force -s - --identifier ai.cubiqo.runtime.phase0 "$app"
  mkdir -p "$(dirname "$target")"
  ditto "$app" "$target"
  codesign --verify --strict "$target"
)
```

Run `sh apps/macos/Support/test-device.sh` to test the installed copy, or supply an absolute path to another signed test bundle. Ad hoc signing is for development. Rebuilding can change macOS consent behavior. Recheck permissions on a new build. Never reset the user's privacy settings automatically.

1. Allow only the app's requested devices in System Settings → Privacy & Security. Screen Recording may require a relaunch. The diagnostic targets the unique Cubiqo test window in this process.
2. For 15 seconds the app counts valid microphone buffers and complete screen frames. It retains no samples or images. It does not open the provider page. A positive result requires both streams to have data and both to stop. Denial, empty streams, interruption, timeout and an unverified shutdown return a nonzero exit.
3. Press STOP or Escape in the app to revoke the local trial. A permission response cannot restart a stopped trial. For a deliberate denial or cancellation test, expect a nonzero exit. Verify the OS indicators clear.

## Live, Duo and manual actions

Follow the [provider setup](provider-probe/README.md) for the separate networked trial. Window visibility alone never authorizes sharing. The app requires a started Live session, open data channel and negotiated sending video track. Sharing sends only a newly created Cubiqo A/B window for up to 15 seconds.

The synthetic note uses an in-memory lease. It checks scope, command identity, expiration and observation freshness again immediately before writing, then independently reads back. The simulated task and text lane demonstrate concurrency only.

**Run one AX fixture trial** is an independent, manual Accessibility check. It checks trust without prompting, selects the own-app process, uniquely titled window and exact text field, and toggles between two fixed values. Verify denied access before testing with optional user-granted Accessibility access. Check the visible change and receipt, then revoke access. STOP prevents new work but cannot retract an OS call already admitted. Never retry an unknown result without inspection.

No general mouse, keyboard, external application, payment, send, publish or unattended worker path is enabled here. Real provider entitlement, account isolation, full desktop policy and release signing remain separate acceptance gates. See the [evidence log](../../docs/macos-runtime-p0-evidence.md).

## Research and document mode

The optional audio-only research mode connects Live to a bounded local
research runner. See [provider setup and acceptance boundaries](provider-probe/README.md#autonomous-public-research-and-document-mode).
It does not need Screen Recording permission. Existing video and manual AX
proofs remain separate.
