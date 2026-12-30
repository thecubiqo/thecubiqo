#!/bin/bash
# Run in the user's own interactive terminal, never through a transcript or automated shell.
set +x
set -euo pipefail
umask 077

if [[ $# -ne 1 || ( "$1" != research && "$1" != duo-research ) ]]; then
  printf 'Usage: bash launch-private.sh research|duo-research\n' >&2
  exit 2
fi
mode=$1
if [[ ! -t 0 || ! -t 1 ]]; then
  printf 'Use an interactive private Terminal window. Do not pipe credentials.\n' >&2
  exit 2
fi
if [[ "$(node -p 'Number(process.versions.node.split(".")[0]) >= 22')" != true ]]; then
  printf 'Node 22 or later is required.\n' >&2
  exit 2
fi
if [[ "${NODE_ENV:-}" == production ]]; then
  printf 'Production environment refused.\n' >&2
  exit 2
fi
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
# Refuse to inherit credentials or enables from an unrelated shell.
unset CUBIQO_LIVE_TEST_KEY CUBIQO_RESEARCH_TEST_KEY CUBIQO_DUO_TEST_ACCESS_TOKEN
unset CUBIQO_DUO_TEST_PROJECT_ID CUBIQO_DUO_TEST_TASK_ID
unset CUBIQO_NATIVE_DUO_TEST_ENABLED CUBIQO_NATIVE_DUO_EXEC_TEST_ENABLED CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED CUBIQO_NATIVE_DUO_RESEARCH_LIFECYCLE_TEST_ENABLED CUBIQO_NATIVE_DUO_PLAN_TEST_ENABLED
printf 'One metered development test. No keys are written to disk or included in command arguments.\n'
printf 'Use scoped, non-production credentials and a public research topic only.\n'
read -r -s -p 'OpenAI Live test key: ' CUBIQO_LIVE_TEST_KEY
printf '\n'
read -r -s -p 'OpenAI research test key: ' CUBIQO_RESEARCH_TEST_KEY
printf '\n'
export CUBIQO_LIVE_TEST_KEY CUBIQO_RESEARCH_TEST_KEY CUBIQO_LIVE_RESEARCH_ENABLED=true
if [[ "$mode" == duo-research ]]; then
  printf 'The local isolated Next test server must already be running on port 3000.\n'
  read -r -p 'Disposable Duo project UUID: ' CUBIQO_DUO_TEST_PROJECT_ID
  read -r -p 'Disposable Duo task UUID: ' CUBIQO_DUO_TEST_TASK_ID
  read -r -s -p 'Test user access token: ' CUBIQO_DUO_TEST_ACCESS_TOKEN
  printf '\n'
  export CUBIQO_DUO_TEST_PROJECT_ID CUBIQO_DUO_TEST_TASK_ID CUBIQO_DUO_TEST_ACCESS_TOKEN
  export CUBIQO_NATIVE_DUO_TEST_ENABLED=true CUBIQO_NATIVE_DUO_RESEARCH_TEST_ENABLED=true
fi
node preflight.mjs
printf 'Open Cubiqo development app and select Open local Live test.\n'
printf 'Start manually, then use STOP and Control-C to close this process after your test.\n'
exec node server.mjs
