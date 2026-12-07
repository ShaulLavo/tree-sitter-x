#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 3 ]; then
  echo "usage: record-gate.sh <gate> <pass-summary> <command> [args...]" >&2
  exit 2
fi

gate=$1
pass_summary=$2
shift 2

start_ms=$(date +%s%3N)
log=$(mktemp "${RUNNER_TEMP:-/tmp}/gate-${gate}-XXXXXX.log")
excerpt=$(mktemp "${RUNNER_TEMP:-/tmp}/gate-${gate}-excerpt-XXXXXX.log")
trap 'rm -f "$log" "$excerpt"' EXIT

set +e
"$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
set -e

duration_ms=$(( $(date +%s%3N) - start_ms ))
if [ "$duration_ms" -lt 0 ]; then
  duration_ms=0
fi

if [ "$status" -eq 0 ]; then
  node_modules/.bin/standards report record \
    --gate "$gate" \
    --status pass \
    --summary "$pass_summary" \
    --duration-ms "$duration_ms" \
    --exit-code 0 || echo "::warning::standards report record failed for $gate"
  exit 0
fi

tail -n 30 "$log" > "$excerpt"
node_modules/.bin/standards report record \
  --gate "$gate" \
  --status failed \
  --summary "exited with status $status" \
  --duration-ms "$duration_ms" \
  --exit-code "$status" \
  --excerpt-file "$excerpt" || echo "::warning::standards report record failed for $gate"
exit "$status"
