#!/usr/bin/env bash
# ci-changes.sh <base> <head>: what CI needs to run for the commits in base..head (.github/workflows/ci.yml). Prints one word:
#   none   only documentation changed (*.md, docs/, AGENTS/, LICENSE): nothing to type-check, test or build
#   build  only the rootiestRevision line of android/app/rootiest.gradle changed (a release bump): Gradle must still build,
#          but the type check and the unit tests already passed on these sources
#   full   anything else, or when the range can't be read (a missing or all-zero base): everything runs
# Test it locally: scripts/ci-changes.sh origin/main HEAD
set -euo pipefail

base=${1:-}
head=${2:-HEAD}

if [ -z "$base" ] || [ -z "${base//0/}" ] || ! git rev-parse -q --verify "$base^{commit}" >/dev/null; then
  echo full
  exit 0
fi

files=$(git diff --name-only "$base" "$head")
if [ -z "$files" ]; then
  echo none
  exit 0
fi

docs=1
bump=1
while IFS= read -r f; do
  case "$f" in
    *.md | docs/* | AGENTS/* | LICENSE) bump=0 ;;
    android/app/rootiest.gradle) docs=0 ;;
    *) docs=0; bump=0 ;;
  esac
done <<< "$files"

if [ "$docs" = 1 ]; then
  echo none
  exit 0
fi

# A bump changes the revision line and nothing else in the file.
if [ "$bump" = 1 ]; then
  changed=$(git diff -U0 "$base" "$head" -- android/app/rootiest.gradle | grep -E '^[+-][^+-]' || true)
  if [ -n "$changed" ] && ! grep -qvE '^[+-]def rootiestRevision = [0-9]+$' <<< "$changed"; then
    echo build
    exit 0
  fi
fi

echo full
