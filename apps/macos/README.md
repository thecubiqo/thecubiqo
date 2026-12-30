# Cubiqo macOS Runtime — P0

This Swift package builds a native SwiftUI demonstration and deterministic **synthetic fixture**, not a live AI-enabled desktop agent.

- `swift build --package-path apps/macos --product CubiqoRuntime`
- `swift run --package-path apps/macos CubiqoRuntimeSmoke` (does not require XCTest)
- `swift test --package-path apps/macos` (requires Xcode/XCTest)
- `sh apps/macos/Support/build-app.sh` — assemble a local development app bundle with usage descriptions (not installed, signed for distribution, or launched). Open the resulting app manually if desired; no real OS input, no network/provider session. Click the explicit permission/preview controls only if you want the read-only one-shot preview of this app's fixture window. The development bundle provides usage descriptions; release signing/notarization and real permission behavior are still unverified. Do not enter real private information in the fixture.

The lease and receipt implementation is limited to in-memory operations. ScreenCaptureKit and microphone permission controls are a local prototype, not continuous capture. The separate text/task lane is a labeled simulator. Real GPT-Live WebRTC, device pairing/consent backend, live mic, true AX driver, approved action policies and continuous selected-screen video remain gated work under #232.
