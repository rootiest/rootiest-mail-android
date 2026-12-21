#!/usr/bin/env bash
# lint-shell.sh: run shellcheck at warning level on every tracked shell script in this repo.
#
# A shell script is a tracked .sh or .bash file, or a tracked file whose first line is an sh or bash shebang. Gradle's
# generated wrapper (android/gradlew) is left out. CI's test job runs this with a pinned ShellCheck (0.12.0 added SC2337's
# pipefail races). Run it locally the same way: scripts/lint-shell.sh. Exits 0 when clean, 1 on warnings, 2 when
# ShellCheck is not installed.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
command -v shellcheck >/dev/null 2>&1 || { echo "lint-shell: shellcheck is not installed" >&2; exit 2; }

files=()
while IFS= read -r -d '' f; do
  [ -f "$f" ] || continue
  case "$f" in
    android/gradlew) ;;
    *.sh | *.bash) files+=("$f") ;;
    *) IFS= read -r first < "$f" 2>/dev/null || first=
       if [[ "$first" =~ ^\#!.*[/[:space:]](ba)?sh([[:space:]]|$) ]]; then files+=("$f"); fi ;;
  esac
done < <(git ls-files -z)

echo "lint-shell: $(shellcheck --version | sed -n 's/^version: //p'), ${#files[@]} scripts"
[ "${#files[@]}" -eq 0 ] || shellcheck -S warning "${files[@]}"
