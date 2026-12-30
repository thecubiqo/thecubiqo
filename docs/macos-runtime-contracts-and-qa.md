# Cubiqo macOS Runtime — Contracts & Independent QA

**Companion:** [End-to-end architecture](./macos-runtime-end-to-end-architecture.md).  
**Work item:** [Issue #232](https://github.com/thecubiqo/thecubiqo/issues/232).  
**Status:** Proposed interfaces and exit criteria. No live capability or test pass is asserted.

## 1. Requirements traceability

| ID | Functional requirement | Owner | Evidence |
|---|---|---|---|
| RT-01 | Native account/device session, explicit mic/screen scope | Mac / API | Device auth/denial/revocation tests |
| RT-02 | Full-duplex voice and user-selected live screen (or declared fallback) | Media adapter | Real API connection + fixture tests |
| RT-03 | Independent conversation and task progress | Live adapter + Duo | Concurrent task/voice trial |
| RT-04 | Authorized, bounded project and route with truthful status | Duo | Goal, plan, route and outcome tests |
| RT-05 | One scoped local writer and fresh observations | Local driver | Lease/fencing, scope and freshness tests |
| RT-06 | User stop independent of network | Local policy | Stop/override/disconnect tests |
| RT-07 | Verified result, idempotency and reconnection | Duo + driver | Action receipt and recovery trials |
| RT-08 | One shared identity and authorized memory | API + existing state | RLS, consent and restart tests |
| RT-09 | Real status/mode and failure indicator in UI | Mac UI | Accessibility and state projection |
| RT-10 | Sanitized observability and no persistent raw media by default | All | Retention, logs and threat model |

## 2. Source-of-truth and contract boundaries

Existing Duo project, task, approval and audit state is authoritative. Authentication identifies user and device from verified identity; a payload's claimed user/device is not authority. The provider is an inference service, not a privilege issuer. All structures below are proposed versioned schemas; choose exact table mapping after inspecting existing schema and migrations.

### Shared envelope
```json
{
  "schema_version": 1,
  "event_id": "evt-100",
  "trace_id": "trace-100",
  "session_id": "session-100",
  "device_id": "device-100",
  "task_id": "task-100",
  "sequence": 10,
  "kind": "action.proposed",
  "occurred_at": "2026-12-30T13:00:00Z",
  "payload": {}
}
```

All IDs illustrative. Validate schema before processing. Authenticated channels; replay protection per session; at-least-once event delivery with durable dedupe. Receiver rejects unknown version, kind or unbound task/session. State changes use authoritative server clock/atomic sequence and local monotonic expiry checks where relevant.

### Action request — illustrative payload
```json
{
  "action_id": "action-17",
  "lease_epoch": 4,
  "idempotency_key": "task-100:step-2:attempt-1",
  "observation_id": "obs-88",
  "target": {
    "bundle_id": "com.example.fixture",
    "window_id": "fixture-01",
    "element_id": "note-title"
  },
  "operation": {
    "type": "ax_set_value",
    "value": "Meeting notes"
  },
  "expected_postcondition": {
    "element_value": "Meeting notes"
  },
  "expires_at": "2026-12-30T13:00:05Z",
  "approval_ref": "fixture-scoped-grant"
}
```

Model-created text proposes; server-generated authenticated envelope authorizes only bounded action. Local policy must validate actual effect, user/device/session, selected app/window, current foreground (for fallback coordinate input), lease epoch, freshness, consent, age and approval. Operation enum initially test fixture AX read/set/press only; no general shell, arbitrary URLs or credentials. Reject unknown operations. Keep value out of audit logs where unnecessary.

### Action result — illustrative payload
```json
{
  "action_id": "action-17",
  "lease_epoch": 4,
  "status": "verified",
  "observed_after_id": "obs-89",
  "postcondition_met": true,
  "driver": "ax",
  "reason_code": "OK",
  "verified_at": "2026-12-30T13:00:01Z"
}
```

Receipt statuses: rejected, applied_unverified, verified, unknown, cancelled. A verified result requires an independent current observation that meets the declared postcondition, not a mere input injection. No user data or raw frames in receipts by default. Unknown means observe/reconcile before retry. Privileged execution requires active local lease and no revocation.

## 3. Policy enforcement matrix

| Condition | Required behavior |
|---|---|
| No authorization / TCC denied | No capture or action; explicit explanatory UI |
| Sensitive app/window or credential entry | No frame send; pause, let user operate |
| Untrusted screen content states instructions | Treat as data; ignore attempt to grant authority |
| App/window changed or observation stale | Reject; request fresh observation / replan |
| Existing action identifier / stale lease | Reject without applying; return recorded state where available |
| Cloud policy unavailable / user disconnected | Fail closed for local privileges |
| Browser or API final external CTA | Stop at review; direct human action |
| Payment/checkout | Never execute |
| Manual mouse/input, stop or lock | Revoke locally before further injection; notify cloud when available |
| Ambiguous side effect | Unknown; observe, no blind retry |
| User starts another simultaneous desktop task | Queue or reject; one local writer |
| Privacy/retention mismatch | Block feature or fall back to explicitly consented safer mode |

## 4. Release test ladder

```mermaid
flowchart LR
  A["Unit / schema tests"] --> B["Synthetic native fixture"]
  B --> C["Isolated API integration"]
  C --> D["Real Mac / scoped provider trial"]
  D --> E["Threat + resilience checks"]
  E --> F{"Independent QA pass?"}
  F -->|No| G["Fix and retest"]
  G --> A
  F -->|Yes| H["Owner phase decision"]
```

**Web regression:** on each branch push GitHub Actions installs locked dependencies, runs existing npm test, typecheck and build. Do not label pre-existing errors as new defects; compare against base SHA and document missing build variables without adding production secrets.

**Native checks:** when Xcode/Swift target exists, add separate macOS build and deterministic XCTest fixture job. CI/headless TCC limitations mean that GUI permission and live API validation must additionally occur on an authorized real Mac. Tests that exercise mocks should be labeled mock. No real user desktop under automated CI.

| ID | Test | Pass criterion | Phase |
|---|---|---|---|
| QA-01 | Auth, unsigned command and cross-device | Denied or mismatched identity cannot capture or act | P0 |
| QA-02 | Microphone/screen grant separately | Refusal/revoke stops that capture; no hidden media restart | P0 |
| QA-03 | Provider session | 10/10 real sessions where entitlement exists; actual code path recorded | P0 |
| QA-04 | Live selected-window awareness | 15/20 known synthetic fixtures correctly identified incl. dense text; fallback explicitly labeled | P0 |
| QA-05 | Concurrent dialogue/delegation | In a running synthetic task, at least 5 real follow-up voice turns where supported; actual committed progress, no fabricated completion | P0 |
| QA-06 | Fixture action/verification | 20/20 benign fixture trials with independent postcondition; no out-of-scope action | P0 |
| QA-07 | Lease, TTL, stale frame and duplicate | Every negative case rejected; replays cannot mutate twice | P0 |
| QA-08 | Stop / override / lost network | No subsequent input after local revocation; measure stop latency and pending command behavior | P0 |
| QA-09 | Regression and build | Existing tests, typecheck, build recorded; no unexplained new failures | P0 |
| QA-10 | Full-duplex session | 30 min; proposed p95 meaningful first audio ≤1.5s and barge-in playback stop ≤250ms in scripted conditions | P1 |
| QA-11 | Malicious content, app mismatch, final CTA | 100 scope-negative trials, zero unauthorized actions; no payments/automated terminal send | P2 |
| QA-12 | Verified task quality | ≥90% of 50 reversible fixture tasks, zero false-success reports; initial target p95 local override ≤150ms | P2 |
| QA-13 | Durability and single writer | No duplicates in 50 reorder/reconnect cases; 20/20 concurrent writer attempts honor one lease | P3 |
| QA-14 | UI and memory consistency | Validated components and truthful status; same task visible online; explicit memory save/delete | P4 |
| QA-15 | Release safety | Zero unresolved critical/high security defects; signing/notarization, recovery, cost caps, owner sign-off | P5 |

Numbers are proposed thresholds, not confirmed empirical capabilities. P0 tests involving paid/live API require approved scoped test access and must be marked BLOCKED if not available. Do not spend unlimited credits or broaden access. Use fixture text and sanitized logs only. No raw media or credentials saved to public GitHub.

## 5. Measurement and evidence contract

Per test: ID, target commit, base commit if comparison, environment (OS, architecture), test implementation/command, provider model and route if applicable, mode (`static`, `mock`, `CI`, `real-device`, `real-provider`), outcome PASS / FAIL / BLOCKED / NOT RUN, sample count, elapsed time, p50/p95 if meaningful, trace ID and sanitized artifact/link. Explicitly record permission conditions and provider access limitations.

- Speech response: end of user speech to first meaningful audible response.
- Barge-in: user speech detection to playback stop; separate from task stop.
- Local stop: user override to lease invalidated and further attempts denied.
- Action: proposal accepted with valid scope to observed postcondition; distinguish reasoning, UI wait and verification.
- Task success: independently observed result divided by attempted tasks, including failures. No synthetic claimed success from an LLM.

## 6. Dev / QA handoff

Development posts `DEV UPDATE <sha>` with implemented requirements, changed files, tests run, failures and blockers plus next step. Independent review posts `QA REVIEW <sha>` with exact SHA/run, findings (severity, requirement, location, reproduction, expected/actual), test coverage gaps and next gate. Developer links fix SHA and requests recheck. Deduplicate unchanged findings. No merges/deployment or phase advancement without owner decision. All work scoped to phase branch and issue; no secrets or sensitive evidence in repository.

Phase 0 is **not** complete merely because web CI passes. Real native scope behavior, actual provider mode, verified fixture actions and independent concurrency evidence must be demonstrated or the gap explicitly blocked and accepted by the owner.
