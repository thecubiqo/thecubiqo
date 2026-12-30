# Cubiqo macOS Runtime — P0

This Swift package builds a native SwiftUI demonstration and deterministic **synthetic fixture**, not a live AI-enabled desktop agent.

- `swift build --package-path apps/macos --product CubiqoRuntime`
- `swift run --package-path apps/macos CubiqoRuntimeSmoke` (does not require XCTest)
- `swift test --package-path apps/macos` (requires Xcode/XCTest)
- `sh apps/macos/Support/build-app.sh` — assemble a local development app bundle with usage descriptions (not installed, signed for distribution, or launched). Open the resulting app manually if desired; no automatic OS writes or network/provider session. Click the explicit permission/preview controls only if you want the read-only one-shot preview of this app's fixture window. The development bundle provides usage descriptions; release signing/notarization and real permission behavior are still unverified. Do not enter real private information in the fixture.

The lease and receipt implementation is limited to in-memory operations. ScreenCaptureKit and microphone permission controls are a local prototype, not continuous capture. The separate text/task lane is a labeled simulator. Real GPT-Live WebRTC, device pairing/consent backend, live mic, a fully integrated AX driver, approved action policies and continuous selected-screen video remain gated work under #232.


## Manual own-app Accessibility proof

The native app includes a separate **Run one AX fixture trial** button. It is
not connected to the synthetic execution engine or a model. It checks OS
Accessibility trust without prompting, restricts the target to its own bundle,
process, one uniquely titled window and one exact text-field identifier/role,
and permits only a single toggle between the two fixed test strings. It checks
freshness before writing, independently re-resolves and reads after writing,
and reports unknown on failed verification. No keyboard, mouse, coordinate,
other application, external target or arbitrary payload path exists.

1. Build the app bundle. Open it manually. Do not enter private information.
2. Without Accessibility permission, click **Run one AX fixture trial**;
   expect blocked and no field change.
3. If you explicitly approve the manual test, grant Accessibility access to
   this development app in macOS System Settings > Privacy & Security >
   Accessibility. You can revoke it after the test; do not grant the terminal,
   general-purpose agent or another app for this trial.
4. Click the trial button once. Record the displayed outcome AND observe the
   synthetic field switching between A and B. Repeat 20 manually authorized
   single trials; no automation or unattended work. If unknown, verify by
   inspecting the field directly rather than blindly retrying.
5. Try an altered field value, or two fixture windows; expect refusal rather
   than a write. Try STOP during a trial; no later mutation is admitted, but an
   already-admitted OS call can finish. Confirm no new trials start on their own.
6. Revoke Accessibility access. Verify the app does not resume the trial or
   write without another explicit click.

This is a compile-verified implementation, not evidence that real AX calls
work on the device. No TCC permissions were granted, app launched or actual
AX write attempted by CI/development. An in-flight OS call is not preemptible
by this local proof. The full local action lease and real-driver integration,
stop latency, revocation behavior and physical Mac test remain acceptance gaps.

Apple API references:
- https://developer.apple.com/documentation/applicationservices/1460434-axuielementsetattributevalue
- https://developer.apple.com/documentation/applicationservices/1459345-axuielementsetmessagingtimeout
- https://developer.apple.com/documentation/appkit/nsaccessibilityprotocol


## Bounded local stream proof

The new **Run 15s local stream proof** button is separate from the one-shot preview and the live provider diagnostic. It checks the signed-bundle identifier, existing screen permission, own PID, unique own fixture window, and opens only a single-window ScreenCaptureKit video stream (no audio). The callback counts only complete frames without reading pixel values or retaining sample buffers. No recording or network output is connected. It requests OS shutdown after 15 seconds or local stop, permission loss, or a stream error. Local frame acceptance stops synchronously; OS shutdown may take longer. Errors after startup admission lock out new runs until app restart.

Manual acceptance:
- Denied permission: no stream and zero new frames.
- Grant screen permission to the test app explicitly, start the proof and change the fixture window. Observe the count increase and verify the screen indicator. Stop midway; confirm the counter no longer grows and the OS indicator clears.
- Let a second trial reach its 15-second local limit; verify no automatic restart. Test duplicate window rejection and permission revocation explicitly.
- Log actual frame counts, run duration, OS indicator and permission conditions, not screen content. Revoke the test app's permission when done.

Compile only: no real capture, permission change or actual frames tested. Full native WebRTC and selected-screen provider transmission remain unimplemented.

Apple reference: https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos
