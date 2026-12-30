# Cubiqo Runtime — End-to-End Architecture

**Status:** Proposed reference architecture; Phase 0 validation pending.  
**Scope:** macOS-native surface, full-duplex conversational intelligence, existing Duo agentic operator; [Phase 0 issue #232](https://github.com/thecubiqo/thecubiqo/issues/232).  
**Architecture principle:** one identity, two independent intelligence loops, one authoritative task history, one local action writer.

## 1. System context

```mermaid
flowchart LR
  U["User"] <-->|"voice / text / control"| M["Native Mac runtime"]
  M <-->|"selected screen + audio / captions"| L["Live conversational model"]
  M <-->|"authorized delegation / progress"| D["Cubiqo Duo operator"]
  D <-->|"reasoning / structured proposals"| R["Reasoning models"]
  D <--> S[("Account / memory / task state")]
  D --> P["Policy and permission gateway"]
  P --> C["API / connector / browser"]
  P -->|scoped command| M
  M -->|verified receipt| D
  U -->|local emergency stop| M
```

The live conversation model keeps listening and responding while the task backend works. A structured delegation travels through Cubiqo's authenticated application, not an unguarded model-to-model connection. The reasoning model receives only selected images / structured context, not the live media track. The native runtime returns audio/captions through the UI, not through Duo.

## 2. Deployment and trust boundaries

```mermaid
flowchart TB
  subgraph DEVICE["MAC · USER CONTROLLED"]
    UI["SwiftUI / AppKit overlay<br/>Text, voice, permission, stop"]
    CAP["ScreenCaptureKit / audio<br/>Selected source + ephemeral frames"]
    MEDIA["Native WebRTC client"]
    BR["Scoped control client<br/>Device identity / session"]
    POLICY["Local policy + lease check"]
    X["AXUIElement / CGEvent<br/>One serialized local writer"]
    OBS["Fresh observation and verified receipt"]
    UI --> CAP --> MEDIA
    UI --> BR
    UI -->|stop offline| POLICY
    BR --> POLICY --> X --> OBS
    OBS --> BR
    OBS --> CAP
    MEDIA --> UI
  end
  subgraph CONTROL["CUBIQO · CLOUD CONTROL PLANE"]
    API["Next.js bootstrap / Auth / session"]
    G["Authenticated control / event gateway"]
    DUO["Duo entry, task graph, route, worker"]
    GUARD["Cloud policy / approvals / budget"]
    STATE[("Supabase Auth + persisted tasks<br/>events / memory / audit")]
    TOOLS["Registered connector / Stagehand tools"]
    API --> STATE
    G <--> DUO
    DUO <--> STATE
    DUO --> GUARD
    GUARD --> TOOLS
  end
  subgraph MODELS["PROVIDER BOUNDARY"]
    L["GPT-Live 1.2 candidate"]
    R["Terra Responses / existing reasoning"]
  end
  MEDIA <-->|WebRTC media| L
  MEDIA -->|client delegation event| BR
  BR <-->|short-lived auth / SDP| API
  BR <-->|typed commands / acknowledgements| G
  DUO <-->|bounded context / tool proposals| R
  GUARD --> G
```

### Responsibilities and boundaries

| Layer | Reuse or build | What it owns |
|---|---|---|
| Native UI | Build | Window selection, mic toggle, visible actual state, captions, annotations, stop. Optional approved existing React/R3F visual via narrow UI-only bridge. |
| Perception | Build | Media source scope, frame freshness, crop/diff, AX observation, sensitive-surface exclusion. No ambient capture by default. |
| Conversational | Build adapter | Full-duplex realtime stream, interrupt playback, receive client delegation, report confirmed progress. |
| Session and identity | Extend | Existing account identity; device pairing, scoped session ticket, WebRTC bootstrap server-side, revoke. No provider master key in renderer/device. |
| Orchestration | Reuse/extend | Duo goal and entry gate, plan approval, tasks and edges, route selection, execution and verification, audit. |
| Reasoning | Reuse/extend | Provider adapter for text/image inference and typed tool proposals. Never grants its own permission. |
| Security | Extend and build | Strict cloud policy, independent local enforcement, scope, expiry, consent, action lease, human override. |
| Desktop I/O | Build | Scoped semantic AX action, guarded CGEvent fallback, one writer, fresh evidence. Fixture first. |
| Persistence | Reuse/extend | Existing Supabase identity, memory, project/task/approval events; add missing device/session/action metadata only after schema review. |
| API/browser | Reuse | Authorized connector, Stagehand or existing approved tools; prefer API route over desktop when possible. |

## 3. Media and control are different planes

- **Media:** selected screen video and microphone audio to live model over negotiated WebRTC. Voice/captions return to the native UI. Keep media buffers bounded and ephemeral; no raw frame transport through database.
- **Control:** client delegation, progress, typed proposals, policy results, issued commands, receipts and cancellation via authenticated application channel.
- **Durable state:** existing task state, authorization, event IDs, trace IDs and minimal audit in Supabase. Model output and ephemeral UI streaming do not become task truth until the operator commits a verified status.
- **Fallback:** use a documented realtime speech + image flow or existing text/voice path if live model/video unsupported. Show mode and never silently broaden sensor scope.

## 4. Runtime lifecycle

```mermaid
sequenceDiagram
  actor U as User
  participant M as Mac
  participant B as Cubiqo Bootstrap
  participant L as Live Model
  participant D as Duo Operator
  U->>M: Open Cubiqo
  M->>B: Sign-in + paired device
  B-->>M: Short-lived authorized session
  U->>M: Choose microphone and window separately
  M->>M: Verify OS and session scope
  M->>B: SDP with permitted tracks
  B->>L: Negotiate provider session
  L-->>M: Media session answer
  M->>L: Allowed mic and selected video
  L-->>M: Speech / captions
  U->>M: Ask question or request task
  opt Task intent
    L-->>M: Client delegation event
    M->>D: Authenticated bounded goal + delegation ID
    D-->>M: Project/task state
    M-->>L: Verified progress / missing input
  end
  U->>M: End or revoke sharing
  M->>M: Stop tracks, erase buffers, revoke local lease
  M->>D: End local execution session
```

A task may be durable when live session ends; only previously authorized safe cloud tasks may continue. Local tasks pause on disconnect/lock/revocation and require fresh grant and observation before resuming.

## 5. Conversation while executing

```mermaid
sequenceDiagram
  actor U as User
  participant M as Mac + Live Session
  participant D as Duo
  participant P as Local Policy
  participant X as Fixture Driver
  U->>M: Prepare note in test editor
  M->>D: Delegate bounded objective
  D-->>M: Confirm accepted or needs approval
  par Conversation loop
    U->>M: What are you doing?
    M->>D: Read authoritative task progress
    D-->>M: Committed status
    M-->>U: Speak actual status
  and Agent loop
    D->>P: Scoped action proposal
    P->>P: Verify ownership, consent, lease, scope, observation
    P->>X: Apply one allowed operation
    X-->>P: Fresh observation / receipt
    P-->>D: Verified or unknown result
    D->>D: Commit verified state
    D-->>M: Result or blocker
  end
  U->>M: Stop
  M->>P: Revoke lease immediately
  M->>D: Pause/cancel task
```

Cloud tasks with disjoint resources may coexist; desktop action channel has one exclusive writer. A normal voice interruption stops playback independently; explicit stop, manual input override, lock or revoked permission invalidates action lease and queued commands.

## 6. Agent route decision and control

```mermaid
flowchart TD
  A["Explicit objective or approved capsule"] --> B["Duo entry / plan"]
  B --> C{"Authorized plan?"}
  C -->|No| Q["Request approval / clarification"]
  C -->|Yes| R["Select available route"]
  R --> P{"API/connector suitable?"}
  P -->|Yes| K["Use existing approved connector"]
  P -->|No| W{"Is isolated browser suitable?"}
  W -->|Yes| V["Approved browser route"]
  W -->|No| O{"Scoped Mac surface + lease?"}
  O -->|No| H["Manual handoff / BLOCKED"]
  O -->|Yes| AX["Mac action proposal"]
  K --> Z["Check outcome"]
  V --> Z
  AX --> F["Cloud + local policy"]
  F -->|Allowed| E["Perform and observe"]
  F -->|Denied / final action| H
  E --> Z
  Z --> D{"Verified outcome?"}
  D -->|Yes| Y["Commit result / update conversation"]
  D -->|No or uncertain| T["Observe or replan / manual review"]
  T --> R
```

The existing `computer_use` route label is not evidence of a Mac execution implementation. Add an explicit adapter with availability check and typed receipt; no generic generated artifact may substitute for action completion. Goal and approval gates remain authoritative.

## 7. State model and failure recovery

| Machine | States and actions |
|---|---|
| Conversation | disconnected → connecting → listening / speaking ↔ interrupted → ended. Playback stops without automatically cancelling the task. |
| Observation | off → requested → selected → active → paused / revoked. Never auto-resume sensitive capture. |
| Task | proposed → plan review → ready → running → waiting user / verifying → succeeded, failed, cancelled or unknown. |
| Local action | no lease → authorized lease → validate → apply → verify → receipt. Revoke immediately on human stop, lost scope or disconnect. |
| Recovery | Re-pair or re-authenticate as needed; resume only from durable task checkpoint, never replay stale click/type. |

```mermaid
stateDiagram-v2
  [*] --> ReadOnly
  ReadOnly --> LeaseActive: scoped authorization
  LeaseActive --> Applying: valid fresh command
  Applying --> Verifying: driver receipt
  Verifying --> LeaseActive: postcondition verified
  LeaseActive --> ReadOnly: stop / expiry
  Applying --> ReadOnly: revoke / override
  Verifying --> ReadOnly: stale / uncertain / revoke
  ReadOnly --> [*]: end session
```

A command timeout after injection is **unknown**, not failed/successful by assumption. Observe effects first and reconcile before any retry. Every command has trace, observation, lease generation and unique action ID; the local engine rejects expired/replayed/out-of-scope proposals even if the server sent them.

## 8. API and data seams

Proposed interfaces, not existing API claims:

| Interface | Direction | Responsibilities |
|---|---|---|
| Session bootstrap | device → Next.js | Validate auth/device/consent/budget; negotiate provider SDP and bounded ticket. |
| Delegation | device/Live events → Duo | Deduplicate delegation ID; validate intent and current scope; bind existing project/task IDs. |
| Action envelope | Duo → native | Authenticated session/task/action IDs, lease epoch, target and observation ID, operation, TTL, expected postcondition. |
| Action receipt | native → Duo | Executed/rejected/unknown, sanitized result and fresh observation identity, verification and timestamps. |
| Progress | Duo → device | Committed task state, blocker, evidence/result, user-required step; sequence and replay checkpoint. |
| Stop/revoke | user/device → local then cloud | Local invalidation first; cloud cancellation/pause afterward. |

See [Runtime contracts and QA gates](./macos-runtime-contracts-and-qa.md) for concrete field constraints, test coverage and acceptance criteria.

## 9. Implementation map

| Existing source family | Direction |
|---|---|
| `src/lib/agent/entry-gate.ts`, `task-graph-builder.ts`, `decision-router.ts` | Reuse goal/approval/graph and add explicit native route availability. |
| `src/lib/agent/worker.ts`, `executor.ts` | Reuse durable task lifecycle; add real adapter and verification. |
| `src/lib/agent/permission-guard.ts` | New privileged calls fail closed; verify grants independently of legacy defaults. |
| `src/lib/surfaces/` | Extend for paired native capability manifests and liveness. Presence is not an execution lease. |
| `src/lib/memory/`, existing memory and Duo APIs | Reuse authorized context and summaries; never persist raw media by default. |
| `src/app/api/converse/`, `agent/stream/`, `voice/`, `camera/` | Preserve existing behavior and fallback; add native realtime adapter separately. |
| `src/hooks/useDuoStream.ts`, `useDuoBoardRealtime.ts` | Reuse UI state projection and progress conventions, add resync. |

Proposed implementation folders: `apps/macos/`, `packages/runtime-contracts/`, `src/lib/runtime/`, `src/app/api/runtime/`. Avoid restructuring existing product in P0. Feature gates default off in existing web app.

## 10. Technology and capability boundaries

Primary candidate: GPT-Live 1.2 WebRTC conversation, client-delegation adapter, existing Duo operator, optional GPT-6.1 Terra visual reasoning through Responses; SwiftUI/AppKit + ScreenCaptureKit / AXUIElement. Public GPT-Live docs demonstrate live camera/video; **selected macOS screen track compatibility, actual account entitlement, frame legibility, latency and costs require a live P0 spike**. Terra public model is text/image in and text out; do not configure raw video/audio as Terra inputs. Live model delegation does not automatically share the full video track with the backend. Native media, fallback and provider changes remain adapters. Do not claim parity with a proprietary product.

Official references: [GPT-Live](https://developers.openai.com/api/docs/guides/live), [client delegation](https://developers.openai.com/api/docs/guides/live-delegation?delegation-mode=client), [Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra), [computer use](https://developers.openai.com/api/docs/guides/tools-computer-use), [ScreenCaptureKit](https://developer.apple.com/documentation/ScreenCaptureKit), [AXUIElement](https://developer.apple.com/documentation/applicationservices/axuielement_h), [API data controls](https://developers.openai.com/api/docs/guides/your-data).

## 11. Phase gates

P0 feasibility (read-only media, synthetic editor driver, real vs simulated evidence) → P1 conversational companion → P2 controlled native execution → P3 durable concurrency → P4 intelligent UI/memory → P5 production hardening. Phase progression needs owner decision. No deployments, main changes, production credentials, arbitrary shell, payments or final external CTA by Cubiqo in this phase. This architecture is a proposed contract, not a verified implementation.
