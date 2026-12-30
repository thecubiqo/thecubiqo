# macOS Runtime P0 — evidence checkpoint

Date: 2026-12-30. Scope: isolated development branch, synthetic fixture only.

| Check | Evidence | Status |
|---|---|---|
| Swift native app build | Apple Silicon macOS 26.7.2, Apple Swift 6.3.3 CLT; `swift build --package-path apps/macos --product CubiqoRuntime` | PASS |
| Smoke fixture | `swift run --package-path apps/macos CubiqoRuntimeSmoke`; 20/20 in-memory verified writes, exact target/operation/stale/replay checks, concurrency, local stop fence, five independent simulated text responses during task | PASS (simulation, not native OS actions or actual voice) |
| XCTest | `swift test --package-path apps/macos` initially failed to import XCTest on CommandLineTools-only Mac; full-Xcode runner added | BLOCKED locally; CI pending |
| Baseline web regression | Existing tests and typecheck passed; build failed on previous branch at ElevenLabs SDK eager initialization without credentials. Lazy construction added with missing-key 503, no production secrets | Baseline build failed; new run pending |
| Screen preview | ScreenCaptureKit code compiles. One-shot, own unique fixture window only, explicit user button; not a live video stream | Build verified, real permission/capture not run |
| Live voice/AI | No approved provider API project credentials or native WebRTC integration verified | BLOCKED / not implemented |
| Actual AX / desktop action | In-memory test fixture only; no real desktop input authorized or attempted | NOT RUN |
| Duo runtime integration | Simulated task and explicit standalone scope, not persistent Duo | NOT IMPLEMENTED |

No software was installed or launched and no OS media permissions were modified. Test evidence is from source compiled and run on the Mac (no raw media, secrets or private data). All future real tests must use authorized synthetic content and explicit scoped grants. Do not claim P0 complete or progress to release until live capability, security and actual native action gates are independently verified.

## Follow-up checkpoint

- Native CI passed build, fixture smoke and full XCTest: https://github.com/thecubiqo/thecubiqo/actions/runs/52761550657.
- Web regression passed install, existing tests, typecheck and build: https://github.com/thecubiqo/thecubiqo/actions/runs/52761550549.
- Added a standalone, manually initiated localhost GPT-Live-1.2 WebRTC diagnostic. It offers microphone plus synthetic canvas video, fixed mock delegation result, one session attempt and local 60-second cutoff; no real desktop capture or actions. Node contract tests (mock upstream only) passed 2/2 locally. Live provider proof remains BLOCKED pending scoped test project access and explicit media consent. See `apps/macos/provider-probe/README.md`.


## Own-app OS AX proof checkpoint

- Previous provider-probe commit web CI (including mock probe tests) passed: https://github.com/thecubiqo/thecubiqo/actions/runs/52762337271. Native run for that commit was cancelled before executing any steps: https://github.com/thecubiqo/thecubiqo/actions/runs/52762337281; preceding native full XCTest remained green.
- Added manual native own-app real AX code path. The sole write eligibility is exact bundle/PID/unique window/element ID/role and fixed synthetic A/B value. OS trust checked; independently resolved after write; unknown results not retried. No network, model, other app or arbitrary payload path.
- On connected Mac: fresh isolated branch clone, native build, existing smoke and app bundle plist passed. The smoke still covers the in-memory fixture only. Actual GUI launch, AX calls, permission denial/revocation, real screen and mic or live provider test were not run. No OS permission changed. Actual real AX acceptance BLOCKED pending user-granted access and a manual test. A stop cannot preempt a previously admitted OS IPC call.


## Local screen stream checkpoint

- Added a manual own-window ScreenCaptureKit video stream diagnostic: 5fps configured maximum, 15-second local cutoff, count complete frames without storing pixels/buffers or recording/transmission; no system audio. Synchronous consumer stop fence and uncertain-shutdown lockout.
- On the connected Mac, compiled native executable twice (including fail-closed lockout revision); in-memory smoke and bundle plist passed after each. No app launch, actual media capture, permission requests/grants, real stream frame count or provider requests. This demonstrates SDK/build feasibility only; QA-02/04 still need actual consented real-device/provider trials.
