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
```

## Run a public research task

A real run sends the topic to a metered provider for web research. Use public topics only. The local ledger and shell history may retain the topic. Configure `CUBIQO_RESEARCH_TEST_KEY` privately in the process environment and set `CUBIQO_LIVE_RESEARCH_ENABLED=true`. Never put credentials in the command, goal or document.

```sh
node apps/macos/provider-probe/research-cli.mjs start "How do coastal wetlands reduce flooding?"
```

Each new CLI start creates a new request. An interrupted request can be inspected with `status` before deciding whether to resume it. The start command reports acceptance, search, reference checks, writing and local verification. Percentages describe stages. A 100% result requires the saved document to match its recorded digest on readback. That check establishes file integrity and linked source count. Review the sources yourself to confirm the claims.

## Stop, restart and inspect

Press Control-C during a CLI run or use Stop in Live to interrupt the active attempt. Future progress and output from that attempt are discarded. Local interruption cannot guarantee cancellation of a provider request already dispatched. To use these commands for demo data, add `--demo` before the command name.

```sh
node apps/macos/provider-probe/research-cli.mjs status
node apps/macos/provider-probe/research-cli.mjs status TASK_ID
node apps/macos/provider-probe/research-cli.mjs resume TASK_ID
node apps/macos/provider-probe/research-cli.mjs cancel TASK_ID
node apps/macos/provider-probe/research-cli.mjs show TASK_ID
```

- `status` selects the latest task by default. `show` rechecks the file and outputs the verified Markdown.
- `resume` is available only for interrupted tasks. Each explicit resume starts a fresh provider request for the original topic and may incur another charge. The limit is three attempts per task, including the first one. `cancel` permanently closes an interrupted task.
- On restart, a running task becomes completed only if the file matches a digest recorded before the write. Otherwise the task becomes interrupted. The broker never dispatches work on restart.
- The broker remembers up to 128 tasks per run directory. Duplicate delegation IDs return the original status. Reusing an ID for a different topic is refused. An attempt has a two-minute broker deadline. Each document is limited to 64 KiB and 2–12 distinct linked HTTPS sources.

## Local files and permissions

The default directory is `~/Library/Application Support/Cubiqo/Research`. Set `CUBIQO_RESEARCH_RUN_DIR` to an absolute, dedicated private directory to change it. A new directory is created with permissions `0700`. Existing directories must belong to the user and exclude group and public access. Each file is written with permissions `0600`.

- `tasks.json` records the normalized topic, delegation ID digest, task ID, attempt, stage, outcome and document integrity metadata.
- `TASK_ID.md` holds the verified document. `.writer` coordinates exclusive use. Never remove a live writer's lock.
- Local files persist until the owner removes them. Archive completed research and select a fresh private run directory when the ledger is full. Keep any interrupted tasks in the original directory until resolved. Moving to a fresh directory starts a new deduplication history.

These files contain no provider keys, SDP, screen images or audio. Operating system permissions protect the directory. The broker does not encrypt it separately or protect it against another process running as the same user.
