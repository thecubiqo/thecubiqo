# Cubiqo Live and Duo test bridge

This branch uses a SwiftUI host, a nonpersistent WebKit panel, a loopback Node broker and a WebRTC connection. Live opens only after an explicit click. The default Duo data is simulated. Keep the broker on a trusted development machine, never expose the port, and do not use production data or credentials.

## Offline regression

From the repository root, use Node 22+, Python 3.10+ with Playwright, and an H.264-capable Chrome or Chromium.

```sh
node --test apps/macos/provider-probe/*.test.mjs
CHROMIUM_PATH="$(command -v google-chrome)" python3 apps/macos/provider-probe/webrtc-loopback.py
sh apps/macos/Support/test-webkit.sh
```

The browser test exchanges actual media between local peers, including forced H.264, using synthetic microphone audio and generated frames. It checks decoded color transitions, byte counters, duplicate suppression, acknowledgment, execution confirmation and STOP. External services are simulated. The WebKit check requires macOS and tests page loading, media API availability, the local offer and STOP without using any device.

## One billable Live trial

1. In a private development shell configure `CUBIQO_LIVE_TEST_KEY` for an approved OpenAI test project with GPT-Live access. Do not commit keys, paste them into chat, or put them in the browser. Run `node apps/macos/provider-probe/server.mjs`.
2. Open the [development bundle](../README.md) and choose **Open local Live test**, or use http://127.0.0.1:8765/ for a browser-only trial. Confirm the data mode. Click **Start mic + test card session** and allow the microphone. This sends microphone audio and the generated test card. The camera stays off.
3. Wait for the provider's session start event. Verify nonzero audio sent and received, audible speech and changing video counters. Ask for the card's color and number. Change the card and ask again. In the native app with Screen Recording permission, select **Share test window for 15s** and check whether Live recognizes both A and B. Confirm return to the generated card. Frame counts alone cannot verify interpretation.
4. Say “Check test Duo project status” and ask a short follow-up during the lookup. Compare the answer with the known fixture or disposable project and check the acknowledgment count. The only automatic delegation is an aggregate, read-only status request. Task execution requires a separate click.
5. Stop and verify that the device indicators turn off. Distinguish a confirmed provider close from local shutdown. The broker admits one offer per process, up to 20 unique status lookups, and one fixture execution. The browser has a 60-second local cutoff. No automatic broker retry. A timed-out request can still incur charges. Stop the broker after the trial.

The server binds requests to a page nonce and an expiring per-offer token. These protect against other browser origins and stale sessions. A process on the same machine can impersonate a loopback server. This setup does not implement trusted device pairing. The harness saves no recordings, credentials, SDP or transcripts. Provider retention and charges depend on the project.

## Isolated Duo integration

Use a disposable, migrated Supabase test database, a separate authenticated test user and a local Next development server bound to 127.0.0.1:3000. Disable all other workers, cron jobs and connected accounts. Verify the configured database is disposable. Neither the URL allowlist nor an environment variable proves that by itself.

| Process | Required settings |
|---|---|
| Next development server | Test Supabase URL and admin credentials as required by the existing app, `CUBIQO_NATIVE_DUO_TEST_ENABLED=true`, `CUBIQO_DUO_TEST_PROJECT_ID`. Non-loopback databases require an exact HTTPS origin in `CUBIQO_DUO_TEST_SUPABASE_ORIGIN`. |
| Probe server | Live test key, same `CUBIQO_DUO_TEST_PROJECT_ID` and `CUBIQO_DUO_TEST_ACCESS_TOKEN` for the test user. Never give the probe a database admin key. |
| Optional manual execution | Set `CUBIQO_NATIVE_DUO_EXEC_TEST_ENABLED=true` in both processes. Next also needs the fixture UUID in `CUBIQO_DUO_TEST_TASK_ID` and a scoped test `ANTHROPIC_API_KEY` for the existing Duo executor. |

The status route returns counts for the configured project after ownership checks. It never returns titles, IDs or artifacts. Without project and token the probe labels its results as simulated. Production builds reject both routes.

For execution, create only this synthetic fixture with the disposable user's IDs, valid trace UUIDs, timestamps, required domain, and no other tasks, edges, jobs, approvals, connectors or artifacts.

- Project title `CUBIQO NATIVE RUNTIME FIXTURE`, goal `Create one synthetic internal note.`, status `working`, metadata flag `native_runtime_fixture=true`, budget £0.05–£0.10 and at least £0.05 remaining.
- Task title `CUBIQO NATIVE FIXTURE NOTE`, description `Write exactly two lines: Cubiqo fixture one. Cubiqo fixture two.`, status `ready`, low risk, no approval required, no dependencies, only API routing or unset, same metadata flag and no prior attempt marker.
- Click **Run one internal Duo fixture task** once. The backend conditionally claims that task, runs the internal deliverable executor, checks the exact two lines and reads back project cost, artifact and task status. The project cost is the app's estimate. The test does not certify provider invoices, durable audit logs, or a hard spend cap. Confirm those separately.
- An admitted execution can continue after disconnect. A transport error, partial write or changed claim yields an unverified outcome. Inspect the test board, artifacts, cost and logs before considering another trial. Never clear the attempt marker to force a retry.

Official references include the [model](https://developers.openai.com/api/docs/models/gpt-live-1.2), [Live sessions](https://developers.openai.com/api/reference/resources/live/methods/create/), [WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc) and [client delegation](https://developers.openai.com/api/docs/guides/live-delegation?delegation-mode=client).

## Autonomous public research and document mode

Enable with `CUBIQO_LIVE_RESEARCH_ENABLED=true` and the scoped test keys
`CUBIQO_LIVE_TEST_KEY` and `CUBIQO_RESEARCH_TEST_KEY` in a private shell.
Never commit them or paste them into chat. Launch the existing loopback server
and open the Mac Live panel. Research mode is audio-only, limited to five
minutes and one admitted research task. After explicitly starting the call,
say “Cubiqo, research the history of public libraries and prepare a document.”
Use a specific public topic; if the transcript cannot be matched, type it.
No desktop, file or arbitrary connector commands are supported.

The local task manager persists progress as the conversation continues. A
bounded Responses request runs web search, validates structured citation URLs,
and prepares a Markdown document. The final file is verified by independent
readback and SHA-256. Citation validation does not guarantee every claim
is factually correct. STOP interrupts unfinished tasks; already admitted
provider work can still incur charges. No automatic retries.

Offline demo and typed fallback from the repository root:

```sh
node apps/macos/provider-probe/research-cli.mjs --demo start "Public library history"
node apps/macos/provider-probe/research-cli.mjs --demo status
node --test apps/macos/provider-probe/*.test.mjs
```

The demo is generated fixture data, never real research. Remove `--demo` for
a real CLI run with the enabled flag and research key. Use `status [task-id]`,
`show <task-id>`, `resume <task-id>` and `cancel <task-id>` to inspect and
manage persisted jobs after closing the local Live broker. The private
default directory is ~/Library/Application Support/Cubiqo/Research on macOS.

The local research executor remains separate from the cloud planner/worker.
Optional development-only publication now connects a completed report to
one fixed isolated Duo test task, after explicit confirmation and verified
readback. Full cloud dispatch and unified budget accounting remain future
stages. Existing approvals remain unchanged. See RESEARCH.md for details.

### Duo test publication

On both the local Next development process and the Live broker, set
`CUBIQO_NATIVE_DUO_TEST_ENABLED=true`,
`CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED=true`,
`CUBIQO_DUO_TEST_PROJECT_ID` and `CUBIQO_DUO_TEST_TASK_ID`.
The broker alone receives `CUBIQO_DUO_TEST_ACCESS_TOKEN` for the test user.
Next must use an isolated test database and the pinned
`CUBIQO_DUO_TEST_SUPABASE_ORIGIN` for a non-loopback database.
Never configure production credentials.

Use a dedicated project titled CUBIQO LOCAL RESEARCH (working, valid
domain) and one task titled IMPORT RESEARCH REPORT (ready, low risk,
no approval, API route or unset, no connector). Both need the test owner,
valid trace UUIDs and metadata.native_runtime_research=true.
No other tasks, jobs, dependencies, approvals, artifacts or workers.
The task is dedicated to a single report. After inspecting the verified
report, explicitly publish it. The API reads back the exact artifact.
It does not complete the task or update the project's usage/cost.
If the outcome is unknown, inspect the task before further action.
The normal planning and approval gates and production behavior remain
unchanged. Production rejects all native test routes.

### Private interactive credential setup

On your own Mac, from the clean development checkout, open Terminal and run:

```sh
bash apps/macos/provider-probe/launch-private.sh research
```

Enter both scoped test keys at the hidden prompts. The launcher never echoes
them, writes a credential file, includes them in arguments or contacts an
OpenAI endpoint during preflight. Keys exist in the broker's process environment
until exit; another process running as the same user may be able to inspect it.
Do not use a shared or recorded terminal. The script refuses noninteractive
input and production mode. It never starts a Live session automatically.

For the optional Duo publication trial, first start the separately configured
isolated Next test server as described above. Then run:

```sh
bash apps/macos/provider-probe/launch-private.sh duo-research
```

The launcher prompts for the fixed project/task IDs and test user access token.
Preflight performs only an authenticated, read-only request to the fixed
loopback Duo status endpoint; only a single unfinished task passes the
aggregate check. It does not prove the exact task matches or the database
is isolated. The server enforces its existing publication gates when you
explicitly approve a report. No automatic posting or provider call occurs
until you start a Live trial. STOP and Control-C after the trial.

### Database-backed CI integration

The separate **macOS Duo — isolated real database QA** GitHub workflow
starts an independent local Supabase stack in a disposable GitHub runner.
It uses the fixture schema under `apps/macos/Support/duo-db-fixture/`,
a narrow subset of the repository's Duo schema, not the full product
migration chain. It creates two synthetic authenticated users and a
dedicated project/task, starts the actual development Next API, and
exercises owner and non-owner requests, wrong scope/digest, a queued task,
competing publications, idempotent replay and exact persisted readback.
No OpenAI request or remote Supabase project is involved.
The job is evidence for the test route/database contract only; it is not
verification of provider research, full app migrations, cloud planning,
billing, or production readiness.

The isolated database CI also runs a second fresh fixture from the actual
Live broker and research adapter with synthetic provider responses. A
delegated task automatically creates Markdown and Word, verifies local bytes,
then the separate explicit preview approval publishes the report through the
actual authenticated Next route into Supabase. It checks the independent
persisted row and STOP/duplicate fences. The OpenAI offer and search response
remain simulated; this is not live-provider verification.

### Isolated lifecycle experiment (CI only)

The real database CI fixture now also installs the service-role-only
`native_research_lifecycle` transaction in its disposable local database.
The independently enabled `CUBIQO_NATIVE_DUO_RESEARCH_LIFECYCLE_TEST_ENABLED`
switch must be set on both the development Next API and test broker. The
normal launcher explicitly clears this switch. No product migration or
hosted instance is configured for it.

A dedicated marked ready task admits one random broker run with no topic or
document uploaded, before the local provider is dispatched. On user-approved
publication, the fixed task's report and completed status commit together.
The route independently reads back task and artifact; mismatches fail closed.
STOP or failed research attempts to mark the same run failed. A lost
admission/stop response or crash can leave a running record; do not retry
blindly. A committed completed record cannot be reverted by STOP.
Existing manual publication, generic cloud planning, project cost, approvals
and worker queues remain separate. This is narrow lifecycle orchestration,
not the full general-purpose Duo execution or shared billing workflow.

### Approved multi-step Duo plan mode (development-only)

This is a new, separately gated bridge to the existing `executeTask` Duo
worker, not a replacement planner. On a **disposable loopback database with
the full application schema**, use the existing project planner and plan
review UI, then prepare an already approved dedicated fixture project and
1–3 internal API-route tasks marked `metadata.native_runtime_plan_test=true`
on the project and all tasks. Every task must be low risk, no connector,
no approval requirement, no prior attempt, and have a consistent acyclic graph.
Set `CUBIQO_NATIVE_DUO_PLAN_TEST_ENABLED=true`, fixed test project UUID, and
the normal test flags and scoped test credentials. **Disable all other Duo
workers, cron and general queue consumers for this fixture**. The normal
launcher clears this flag; never enable it against a shared or hosted DB.

The Live panel exposes an explicit run button. One permanent project claim
prevents native duplicate dispatch. It executes eligible tasks in dependency
order, verifies the actual saved artifact, reported cost and task status
before continuing, and stops on a missing dependency, approval, uncertain
result, unexpected task/route, or budget estimate. Existing plan review and
worker approvals are not bypassed. Cancel requests stop local dispatch when
observed; an admitted provider request may still execute. The existing budget
is an estimate and not a provider invoice or hard spend cap.
The plan runs for up to three tasks; general desktop/connector actions are
deliberately excluded. CI exercises the coordinator with a simulated worker,
including actual isolated database claim, readback and graph order. Real
worker execution, full product schema and model credentials remain separate
acceptance gates.
