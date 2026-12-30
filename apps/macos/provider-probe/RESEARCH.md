# Local research tasks

The local research broker tracks one public research task at a time on this Mac. The terminal and Live entry points share a run directory and a single writer. Stop the Live broker before opening the same directory from the CLI. The terminal does not use a microphone, screen capture, a Live key, or a cloud Duo board.

## Try it offline

Run these commands from the repository root with Node 22 or newer.

```sh
node --test apps/macos/provider-probe/research-task.test.mjs
node apps/macos/provider-probe/research-cli.mjs --demo start "Public rail plans"
node apps/macos/provider-probe/research-cli.mjs --demo status
```

The demo generates a clearly labeled fixture in the separate `Demo` subdirectory. It never calls a research provider. The CLI prints the task ID and the full path of the verified Markdown document. To display it again, replace `TASK_ID` with the printed ID.

```sh
node apps/macos/provider-probe/research-cli.mjs --demo show TASK_ID
node apps/macos/provider-probe/research-cli.mjs --demo export-docx TASK_ID
```

## Run a public research task

A real run sends the topic to a metered provider for web research. Use public topics only. The local ledger and shell history may retain the topic. Configure `CUBIQO_RESEARCH_TEST_KEY` privately in the process environment and set `CUBIQO_LIVE_RESEARCH_ENABLED=true`. Never put credentials in the command, goal or document.

```sh
node apps/macos/provider-probe/research-cli.mjs start "How do coastal wetlands reduce flooding?"
```

Each new CLI start creates a new request. An interrupted request can be inspected with `status` before deciding whether to resume it. The start command reports acceptance, search, reference checks, writing and local verification. Percentages describe stages. A 100% result requires the saved document to match its recorded digest on readback. That check establishes file integrity and linked source count. Review the sources yourself to confirm the claims.

When OpenAI supplies consistent [token counts](https://developers.openai.com/api/docs/guides/reasoning#controlling-costs), the CLI reports input, output and total tokens for the current attempt alongside the number of [web search calls](https://developers.openai.com/api/docs/guides/tools-web-search) observed in the response. An incomplete response can still incur charges. Missing counters mean usage is unknown. Check provider billing separately for charges across all attempts and Live audio.

## Stop, restart and inspect

Press Control-C during a CLI run or use Stop in Live to interrupt the active attempt. Future progress and output from that attempt are discarded. Local interruption cannot guarantee cancellation of a provider request already dispatched. To use these commands for demo data, add `--demo` before the command name.

```sh
node apps/macos/provider-probe/research-cli.mjs status
node apps/macos/provider-probe/research-cli.mjs status TASK_ID
node apps/macos/provider-probe/research-cli.mjs resume TASK_ID
node apps/macos/provider-probe/research-cli.mjs cancel TASK_ID
node apps/macos/provider-probe/research-cli.mjs show TASK_ID
node apps/macos/provider-probe/research-cli.mjs export-docx TASK_ID
```

- `status` selects the latest task by default. `show` rechecks the file and outputs the verified Markdown.
- `export-docx` creates a Word copy in the same private directory. It verifies the saved bytes and prints the file path, byte count and SHA-256 digest. Repeating the export reuses an identical copy. If the existing copy differs, preserve your edits by moving or renaming it before exporting again.
- `resume` is available only for interrupted tasks. Each explicit resume starts a fresh provider request for the original topic and may incur another charge. The limit is three attempts per task, including the first one. `cancel` permanently closes an interrupted task.
- On restart, a running task becomes completed only if the file matches a digest recorded before the write. Otherwise the task becomes interrupted. The broker never dispatches work on restart.
- The broker remembers up to 128 tasks per run directory. Duplicate delegation IDs return the original status. Reusing an ID for a different topic is refused. An attempt has a two-minute broker deadline. The canonical Markdown is limited to 64 KiB and 2–12 distinct linked HTTPS sources.

## Publishing to Duo

Local Word export never publishes the document. If Duo publishing is enabled in the Live bridge, review the Markdown before approving publication. The broker compares the preview digest with a fresh disk read, reserves one publication attempt in the ledger, then verifies the exact bytes again. A reservation records permission to dispatch. Only the destination can confirm receipt. If Stop, a crash or a lost reply interrupts this step, check the target project before taking further action. The broker will not automatically resubmit a reserved document.

## Local files and permissions

The default directory is `~/Library/Application Support/Cubiqo/Research`. Set `CUBIQO_RESEARCH_RUN_DIR` to an absolute, dedicated private directory to change it. A new directory is created with permissions `0700`. Existing directories must belong to the user and exclude group and public access. Each file is written with permissions `0600`.

- `tasks.json` records the normalized topic, delegation ID digest, task ID, attempt, stage, outcome, available usage counters per attempt, publication reservation and document integrity metadata.
- `TASK_ID.md` holds the verified original. `TASK_ID.docx` is the optional local copy. `.writer` coordinates exclusive use. Never remove a live writer's lock.
- Local files persist until the owner removes them. Archive completed research and select a fresh private run directory when the ledger is full. Keep any interrupted tasks in the original directory until resolved. Moving to a fresh directory starts a new deduplication history.

These files contain no provider keys, SDP, screen images or audio. Operating system permissions protect the directory. The broker does not encrypt it separately or protect it against another process running as the same user.

In the Live broker, a completed verified Markdown report now also triggers
automatic local Word export (no extra click). Word remains a derivative,
never replaces the canonical Markdown, and is verified by byte readback.
If the Word copy cannot be created or has been edited, the Markdown report
remains verified, and the UI does not claim a verified Word file. The manual
export action can recheck or create a missing copy; it never overwrites edits.
This is a local document operation only. Remote Duo publication still requires
the explicit report-preview confirmation and isolated test scope.
