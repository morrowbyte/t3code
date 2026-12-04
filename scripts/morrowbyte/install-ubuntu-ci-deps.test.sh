#!/usr/bin/env bash
# Manual local regression test, not a workflow gate. Run with an Ubuntu-based
# Crew runner image (non-root runner with passwordless sudo), a container-
# compatible Node binary and the installed/pinned Playwright CLI path.
# Usage: bash "$0" IMAGE NODE_BINARY PLAYWRIGHT_CLI
set -euo pipefail

[[ $# == 3 ]] || { echo "Usage: $0 IMAGE NODE_BINARY PLAYWRIGHT_CLI" >&2; exit 2; }
image=$1
node=$(realpath "$2")
playwright=$(realpath "$3")
scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
[[ -x "$node" && -r "$playwright" ]]

docker run --rm -i \
  --mount "type=bind,src=$scripts,dst=/fixture,readonly" \
  --mount "type=bind,src=$node,dst=/usr/local/bin/node,readonly" \
  --mount "type=bind,src=$(dirname "$playwright"),dst=/fixture-playwright,readonly" \
  --entrypoint bash "$image" -s -- "/fixture-playwright/$(basename "$playwright")" <<'CONTAINER'
set -euo pipefail
test "$(id -u)" != 0
bad_source=/etc/apt/sources.list.d/unrelated-crew-ci-test.list
printf '%s\n' 'deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] file:/nonexistent-crew-ci-repository noble main' \
  | sudo tee "$bad_source" >/dev/null
# Match Boat's mirror transport without depending on the exact vendor CDN.
printf '%s\n' 'https://archive.ubuntu.com/ubuntu' \
  | sudo tee /etc/apt/boat-mirrors.txt >/dev/null
snapshot() { sudo find /etc/apt -type f -print0 | sudo xargs -0 sha256sum | sort; }
snapshot > /tmp/apt-config-before
if sudo apt-get -o "Dir::Etc::sourcelist=$bad_source" -o Dir::Etc::sourceparts=- update >/tmp/unrelated.log 2>&1; then
  echo 'Broken repository did not fail the baseline update' >&2
  exit 1
fi
grep -F '/nonexistent-crew-ci-repository' /tmp/unrelated.log

# Exercise the exact prerequisite entry point from morrowbyte-ci.yml, using
# real APT and the actual Playwright CLI under the non-root runner's sudo.
bash /fixture/install-ubuntu-ci-deps.sh \
  --playwright-chromium "$1" libsecret-1-dev pkg-config | tee /tmp/apt-scoped.log
! grep -F 'nonexistent-crew-ci-repository' /tmp/apt-scoped.log
dpkg-query -W libsecret-1-dev pkg-config libgtk-3-0t64 >/dev/null
snapshot > /tmp/apt-config-after
diff -u /tmp/apt-config-before /tmp/apt-config-after

# The packages-only path uses the distribution URLs if no Boat mirror exists.
sudo rm /etc/apt/boat-mirrors.txt
bash /fixture/install-ubuntu-ci-deps.sh pkg-config
echo 'PASS: unrelated broken source excluded from both modes; APT configuration unchanged'
CONTAINER
