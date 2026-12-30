# macOS runtime P0 • retest on 2026-12-30

**Decision — keep P0 open.** Development branch only. The chronological notes below describe older builds. This section supersedes those results for the checks repeated here.

| Area | What was observed | Evidence boundary |
|---|---|---|
| Native build | Apple Silicon Mac, macOS 26.7.2, Swift 6.3.3. Bundle compiled, plist lint and ad hoc signature verification passed. Native smoke verified 20/20 in-memory operations, expiry during slow preflight, replay, stop, concurrency and five simulated follow-ups. | No arbitrary OS actions or voice conversation in this test. |
| Microphone | Three 15-second local trials via LaunchServices received 752, 750 and 751 valid buffers. All finished with both capture flags false. | Counter only. No recording, audio quality or transcription claim. |
| Screen | The OS reported screen authorization false for all three trials. Combined result BLOCKED each time. | No physical screen frames or visual comprehension score. No permission or privacy setting changed by the test runner. |
| WebKit | Local QA bundle loaded the real page using a nonpersistent web view, checked idle sharing rejection, a live canvas track, an audio/video/data SDP offer with H.264 and STOP. | No hardware in this check, no provider session. |
| WebRTC | Chromium local peers passed with default VP8 and forced H.264. Decoded red → green JPEG → red fallback. Mic mute, nonzero two-way audio and outgoing video, duplicate status suppression and acknowledgment passed. The real broker accepted the four valid POSTs and refused both Duo endpoints before session, with wrong token and after STOP. | Generated microphone audio and frames, simulated provider and Duo. The receiver saw the changed frame after adding a 2 Hz refresh. |
| STOP | A sample local Swift stop fence took 0.792 μs. One instrumented browser run observed ended tracks by the end of the synchronous click handler at 58.6 ms (VP8) and 3.9 ms (H.264). | Individual observations only. Excludes hardware shutdown, network confirmation, provider billing and cancellation of admitted backend work. |
| Duo | 18 Node tests passed on Mac, including six handler checks. Duplicate requests admitted one execution. Ownership, scope, budget, persistent attempt marker, cost and artifact/task readback checked with fakes. | Real auth, isolated DB, executor, audit persistence and provider costs remain unverified. |
| CI | [Web suite and media job](https://github.com/thecubiqo/thecubiqo/actions/runs/52780714140) passed for 48e041d. [Portable Swift tests and smoke](https://github.com/thecubiqo/thecubiqo/actions/runs/52780714143) passed for that revision. | Full Xcode job queued at checkpoint. Local Command Line Tools lack XCTest. See issue #232 for later runs. |

Reproduce with the [Mac guide](../apps/macos/README.md) and [provider guide](../apps/macos/provider-probe/README.md). Hardware runs used the stable signed 48e041d development bundle. Follow-up source adds direct WebKit microphone revocation and explicit application exit after a cancelled permission wait. Those changes compiled on the Mac. The web suite now also starts the production build on loopback to verify disabled test routes.

**Remaining acceptance checks** include screen permission and frame counts, 10 provider connections, 15/20 visual identifications, five actual spoken follow-ups during execution, real isolated Duo persistence, and independently verified AX operations. No user media or credentials are attached. No release or production change is implied.

---

# Original evidence checkpoint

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


## Microphone, Live transport and read-only Duo integration

- Previous stream commit passed full native and web CI: https://github.com/thecubiqo/thecubiqo/actions/runs/52765707129 and https://github.com/thecubiqo/thecubiqo/actions/runs/52765707113.
- Added native AVCaptureSession microphone output/counter and scoped nonpersistent WKWebView Live WebRTC test panel. Explicit local permission and manual start; no standalone native WebRTC SDK or actual screen track. Own local mic proof never saves or uploads buffers; Live test sends mic and synthetic canvas to provider only when manually started.
- Added disabled-by-default authenticated Duo status endpoint and server-side fixed localhost reader, synthetic default, explicit test project scope, read-only numeric aggregates, strict status response validation and delegation dedupe. No agent task mutation, persistent task execution or external actions.
- Connected Mac: native executable compiled, smoke suite and app bundle passed after both initial implementation and follow-up panel/permission isolation revision. Node probe/bridge/query tests passed 5/5 with mocked upstream and mocked database query client. Browser JS syntax check passed.
- Actual GUI launch, mic permission/capture, WebRTC session, audio playback, authenticated test database, device identity and agent task execution not run. Real provider and real Duo integration acceptance is blocked pending approved test project entitlement, test-user access and user media consent. Native full-duplex and selected-screen video remain unverified. No production or main changes.

Follow-up: browser transport script executed in a simulated DOM/WebRTC environment; pre-start delegation ignored, duplicate suppressed, synthetic source labeled, acknowledgement counted, local stop aborts pending fetch and late response is discarded, tracks and connection closed. Full probe suite now 6/6 passed on connected Mac. This is mock browser/transport behavior, not actual WebRTC or voice.


## Real-device permission trial and dedicated visual/execution bridges

- At previous branch SHA the web regression completed successfully; native runner returned cancelled before job steps (workflow shown failed). See https://github.com/thecubiqo/thecubiqo/actions/runs/52767478134.
- Actual connected Mac macOS 26.7.2 Apple Silicon: built test app, invoked explicit --cubiqo-device-proof. Result: microphone authorized=false, screen authorized=false; both capture paths blocked, mic_running=false and screen_running=false, no captured/uploaded media. Negative permission behavior observed; positive mic/screen still blocked by TCC. No permission bypass.
- Added native dedicated synthetic window ScreenCaptureKit→latest JPEG slot→WebKit canvas path (bounded 15s, 2fps max, no disk, no arbitrary desktop); JS generation/stop fences drop late decode; origin/permission guard retained. Native compilation and smoke passed. Actual provider WebRTC screen track/visual interpretation not run.
- Added opt-in development-only explicit internal Duo task endpoint, fixed eligible fixture, budget and preconditions, conditional claim, actual Duo deliverable executor reuse, exact generated output check, artifact persistence/readback and completion response gate. No generic task dispatch, external connector, automated dependent execution or approval. Default disabled. No real isolated DB or executor credential configured; actual persistent task still not run.
- Connected Mac: 8/8 mocked Node tests passed (provider, Duo reader, query scoping, client stop, late native frame and fixture execution policy/dispatch); JS syntax, native build, smoke and app bundle passed. This is not proof of successful real media or agentic completion. Scoped Live key and isolated Duo configuration absent from connected session environment.
