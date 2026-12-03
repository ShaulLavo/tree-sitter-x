#!/bin/sh
# Builds @shaulavo/tree-sitter-scope-compat and commits it to the tree-sitter-scope-compat branch,
# so projects can install it from git ("@shaulavo/tree-sitter-scope-compat": "github:ShaulLavo/tree-sitter-x#<commit>").
# Pass --push to push the branch.
set -eu
repo_root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$repo_root"
branch=tree-sitter-scope-compat
source_commit=$(git rev-parse --short HEAD)
source_full=$(git rev-parse HEAD)
work=$(mktemp -d)
trap 'git worktree remove --force "$work/branch" 2>/dev/null || true; rm -rf "$work"' EXIT

cargo xtask build-scope-compat

tsc_bin=""
if [ -x "$repo_root/lib/binding_web/node_modules/.bin/tsc" ]; then
  tsc_bin="$repo_root/lib/binding_web/node_modules/.bin/tsc"
elif command -v tsc >/dev/null 2>&1; then
  tsc_bin=$(command -v tsc)
else
  echo "tsc not found; run bun install --frozen-lockfile in lib/binding_web or install TypeScript 5.8+" >&2
  exit 1
fi

rm -rf lib/scope-compat/dist
"$tsc_bin" -p lib/scope-compat/tsconfig.json --noEmit
"$tsc_bin" -p lib/scope-compat/tsconfig.build.json

wasm_sha=$(node -e '
const fs = require("node:fs");
const crypto = require("node:crypto");
const bytes = fs.readFileSync("lib/scope-compat/build/scope-compat.wasm");
process.stdout.write(crypto.createHash("sha256").update(bytes).digest("hex"));
')

mkdir -p "$work/package/build"
cp LICENSE "$work/package/LICENSE"
cp lib/scope-compat/package.json "$work/package/package.json"
cp lib/scope-compat/build/scope-compat.wasm "$work/package/build/scope-compat.wasm"
cp lib/scope-compat/build/scope-compat.manifest.json "$work/package/build/scope-compat.manifest.json"
cp -R lib/scope-compat/dist "$work/package/dist"
cp -R lib/scope-compat/packs "$work/package/packs"

git fetch -q origin "$branch"
git worktree add -q --detach "$work/branch" FETCH_HEAD
find "$work/branch" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
cp -R "$work/package/." "$work/branch/"
git -C "$work/branch" add -A
if git -C "$work/branch" diff --cached --quiet; then
  echo "$branch already matches $source_commit"
  exit 0
fi
git -C "$work/branch" commit -q \
  -m "Build @shaulavo/tree-sitter-scope-compat from $source_commit" \
  -m "Source-Commit: $source_full" \
  -m "Scope-Wasm-SHA256: $wasm_sha"
echo "$branch: $(git -C "$work/branch" rev-parse --short HEAD), built from $source_commit"
if [ "${1:-}" = --push ]; then
  git -C "$work/branch" push -q origin "HEAD:refs/heads/$branch"
fi
