#!/usr/bin/env bash
# check-release-dex.sh <dexdump> <apk or aab>...: check that release builds still carry the methods calendar and task
# reminders need. Java serialization finds NotificationContent's private writeObject and readObject by name, so R8 drops
# them unless android/app/proguard-rules.pro keeps them, and no reminder can be saved without them.
# <dexdump> is the one in the Android SDK's build-tools. release.sh runs this on everything it publishes.
# Exits 0 when every file has both methods, 1 otherwise.
set -euo pipefail
[ $# -ge 2 ] || { echo "usage: check-release-dex.sh <dexdump> <apk or aab>..." >&2; exit 1; }
dexdump=$1
shift
class='Lexpo/modules/notifications/notifications/model/NotificationContent;'

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
status=0
for file in "$@"; do
  rm -rf "${tmp:?}/dex"
  unzip -qo "$file" '*.dex' -d "$tmp/dex"
  mapfile -d '' -t dex < <(find "$tmp/dex" -name '*.dex' -print0)
  # dexdump prints each class as a "Class descriptor" line followed by its members' "name" lines
  found=$("$dexdump" "${dex[@]}" | awk -v class="'$class'" '
    /^  Class descriptor / { here = ($NF == class) }
    here && $1 == "name" { print $NF }')
  for method in writeObject readObject; do
    grep -qxF "'$method'" <<< "$found" || { echo "check-release-dex: $file has no NotificationContent.$method" >&2; status=1; }
  done
done
exit $status
