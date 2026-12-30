# GPT-Live P0 provider feasibility probe (not the native runtime)

This isolated localhost harness validates the documented WebRTC exchange for GPT-Live-1.2 using an explicitly started microphone stream and synthetic canvas video, plus a delayed read-only Duo client-delegation result. It is not a native WebRTC adapter, selected-window screen capture, actual Duo delegation, authenticated device service, or desktop action driver. The provider test is **not yet run**.

## Run on an authorized test device
1. Use a dedicated OpenAI project with access to GPT-Live and a deliberately limited test budget. Set the environment variable `CUBIQO_LIVE_TEST_KEY` securely in the local shell; never paste a key into chat or commit it.
2. Run `node apps/macos/provider-probe/server.mjs` (Node 22+). Visit http://127.0.0.1:8765 in a current browser. The key stays server-side; do not expose the localhost port.
3. Read the disclosure, then manually start the mic + synthetic card session. Speak only fictional test phrases. Verify the status changes when a real session.started arrives; ask for the color and number, change the card and ask again. Say "Check test Duo project status", ask a short follow-up during the fixed delay, and observe the commentary acknowledgment and audio separately.
4. Stop; verify the microphone indicator stops and audio disconnects. Stop is local and immediate for the browser, but provider teardown and billing must be verified separately. The page has a local 60-second timer, one billable attempt per server process, and no automatic retry. A timed-out request could still have created a provider session. Do not assume a hard provider budget cap.
5. For QA-03/04/05, record anonymized session success/failure counters, actual answers to the fixture questions, manual test conditions, and timings. Restart manually for each approved session. The single-run harness is not proof of the full 10-session or 20-fixture acceptance targets.
6. No raw audio, video, SDP, provider IDs or transcript content is saved by the harness. Provider-side handling follows your project settings and terms. This probe must not accept private information or real screen content.

## Automated checks (no provider activity)
`node --test apps/macos/provider-probe/probe.test.mjs`: mock fetch, request shape, strict origin and nonce, one-attempt policy, bounded request and sanitized failure. Actual WebRTC negotiation, media playback, delegation receipt and billing are unverified until the manual test is performed.

Official references, checked 2026-12-30:
- https://developers.openai.com/api/docs/models/gpt-live-1.2
- https://developers.openai.com/api/reference/resources/live/methods/create/
- https://developers.openai.com/api/docs/guides/voice-webrtc
- https://developers.openai.com/api/docs/guides/live-delegation?delegation-mode=client


## Optional isolated Duo integration

By default every delegation reads a labeled synthetic fixture. To test actual Duo state, run a **local dev instance on 127.0.0.1:3000** connected only to a dedicated test Supabase environment with synthetic data. The branch-only endpoint `GET /api/duo/runtime-status?project_id=...` is disabled unless that local Next process has `CUBIQO_NATIVE_DUO_TEST_ENABLED=true`. It uses existing bearer auth, explicit project+user ownership, and read-only aggregate status queries, returning only counts. Do not set this flag in production.

Configure the probe server with a test user's valid session token (not a service-role key) in `CUBIQO_DUO_TEST_ACCESS_TOKEN` and selected test project UUID in `CUBIQO_DUO_TEST_PROJECT_ID`. No project URL or user identity is supplied by the model. Both variables are required for that mode. Verify the page disclosure before the actual trial: only aggregate task counts from the authorized local test project are shared with GPT-Live, only after a status delegation. The configured reader calls a fixed loopback address, no redirect, no production host; errors are sanitized and no mutable actions are supported. Delegation IDs are deduplicated and limited to 20 per accepted session. Stop aborts browser requests and ignores pending results. The server read may have already finished; it cannot mutate state.

No credentials, private titles/goals, artifacts, transcript contents or IDs are returned in status data. **Do not use a production project or paste test secrets into chat.** Actual database, real provider and real WebKit trial are not yet tested.

The automated suite now covers five tests: provider request shape, origin/nonce and no retry, failure sanitization, Duo reader mode/fixed URL/minimal data, delegation order and dedupe, and database query ownership/partial result denial via mock query client.
