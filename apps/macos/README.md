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


## Native microphone buffer proof and embedded Live test

- `Run 15s local mic proof` needs the app's explicit microphone grant, checks permission separately and runs a real AVCaptureSession audio-data output on a serial worker. The sink only observes buffer counts (never samples) with a local consumer stop fence and 15-second cutoff once started. It does not save, play back, transcribe or upload audio. The OS session is stopped asynchronously, so verify the OS mic indicator. No concurrent local mic and embedded test panel are allowed through this UI.
- For live test, start the isolated provider-probe server with a dedicated test key, then choose `Open local Live test`. The nonpersistent WKWebView only loads the fixed loopback page, allows an explicit microphone prompt for that main frame, denies camera capture, restricts navigation and has no native JS bridge. It uses WebKit WebRTC, NOT a standalone native WebRTC SDK. The page has manual start, fixed synthetic canvas video, provider-side audio playback and bounded client delegation. Global STOP, panel disconnect and closing unload the test page. This is not connected to the native ScreenCaptureKit stream.
- Follow the provider-probe README to enable an optional authorized local Duo test project read-only aggregate status check. The existing Duo write/execute routes cannot be invoked from this bridge. No arbitrary URLs, task titles, transcripts or credentials are forwarded through Duo.
- Manual acceptance: test local microphone denied, granted, actual count, stop, 15-second cutoff and OS indicator; then run 10 approved provider trials, test live voice, synthetic visual and result acknowledgments, and compare Duo counts against the test board. Real GUI/permission/media/entitlement and database tests remain not run. WebKit API availability at build time is not proof that actual WebRTC media works.

Apple API reference: https://developer.apple.com/documentation/webkit/wkuidelegate/webview(_:requestmediacapturepermissionfor:initiatedbyframe:type:decisionhandler:)


## Real-device denial/positive proof and native Live visual fixture

- Explicit invocation of the built app with `--cubiqo-device-proof` runs the bounded local microphone and own-window screen counters, requests missing OS permissions, logs only authorization state and aggregate counters, and exits after both stop or timeout. No recordings, transcripts, network or raw frames. Run it only with the device owner's knowledge; a refused/unavailable permission blocks the corresponding capture. On the connected Mac this actual test returned microphone=false, screen=false and both captures blocked, no buffers or frames. Positive capture remains unverified. A permission grant may require reopening the app.
- After a scoped GPT-Live session starts in the embedded panel, the explicit **Share 15s synthetic window to Live** control creates a dedicated fixed-content native window. ScreenCaptureKit selects it by exact bundle, PID and unique title, excluding every other window. A latest-only in-memory JPEG slot feeds the local WebRTC canvas at a configured 2 fps maximum. Screen permission is checked; no files, other user content, camera or system audio. The provider may receive these synthetic frames while the track is active. The frame count reflects canvas callback acceptance, not provider interpretation. Stop/close clears the slot, invalidates delayed canvas draws, restores the generated test card and requests OS shutdown. An admitted capture/JS call may finish; no later frames accepted after teardown. This path is compile- and mock-tested, not live-provider-tested.
- The optional internal Duo task button triggers a single fixed synthetic fixture under explicit local test configuration and user confirmation. Reuses budget gate, actual Duo deliverable executor, artifact storage and task state, and checks readback. Does not enable general tasks, external connectors, auto-approval, final send/publish/payment, or worker queue cascade.
