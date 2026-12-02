#!/usr/bin/env bash
set -euo pipefail

# Unknown paths run CI so new build inputs cannot silently lose coverage.
native=false
while IFS= read -r -d '' path; do
  case "$path" in
    # Taplo checks every TOML file, including otherwise exempt directories.
    *.toml)
      native=true
      ;;
    test/highlight-compat/*|.github/workflows/highlight-compat.yml)
      ;;
    # Source files scanned by quality gates always run checks, even under docs/.
    *.ts|*.tsx|*.mts|*.cts|*.js|*.jsx|*.mjs|*.cjs|*.es|*.es6|*.rs|*.c|*.h)
      native=true
      ;;
    docs/*|README.md|CONTRIBUTING.md|CHANGELOG.md|LICENSE|FUNDING.json|.github/FUNDING.yml|.github/ISSUE_TEMPLATE/*|.github/pull_request_template.md)
      ;;
    *)
      native=true
      ;;
  esac
  # Consume the entire diff even after a match to avoid SIGPIPE in the producer.
done
printf '%s\n' "$native"
