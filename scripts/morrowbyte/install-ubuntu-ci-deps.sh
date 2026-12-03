#!/usr/bin/env bash
# Install CI dependencies on the disposable Ubuntu runner without contacting
# its unrelated package repositories or editing its system APT configuration.
set -euo pipefail

playwright_cli=
if [[ ${1:-} == --playwright-chromium ]]; then
  playwright_cli=${2:?Playwright CLI path required}
  shift 2
fi
if [[ -z "$playwright_cli" && $# == 0 ]]; then
  echo "Usage: $0 [--playwright-chromium PATH] [PACKAGE ...]" >&2
  exit 2
fi

# shellcheck source=/dev/null
. /etc/os-release
if [[ ${ID:-} != ubuntu || ! ${VERSION_CODENAME:-} =~ ^[a-z][a-z0-9]*$ ]]; then
  echo "Ubuntu CI prerequisites need a supported Ubuntu runner." >&2
  exit 1
fi

archive_key=/usr/share/keyrings/ubuntu-archive-keyring.gpg
test -r "$archive_key" || { echo "Missing Ubuntu archive keyring: $archive_key" >&2; exit 1; }

case "$(dpkg --print-architecture)" in
  amd64|i386)
    archive=https://archive.ubuntu.com/ubuntu
    security=https://security.ubuntu.com/ubuntu
    ;;
  *)
    archive=https://ports.ubuntu.com/ubuntu-ports
    security=$archive
    ;;
esac
# Keep the Boat image's faster Ubuntu mirror failover. Its metadata must still
# pass the same Ubuntu archive signature check as the direct URLs.
if [[ -s /etc/apt/boat-mirrors.txt ]]; then
  archive=mirror+file:/etc/apt/boat-mirrors.txt
  security=$archive
fi

# Use a private list directory to avoid using stale third-party indexes or
# deleting the runner's ordinary lists as a side effect of apt-get update.
if (( EUID != 0 )); then
  real_sudo=$(command -v sudo)
  root() { "$real_sudo" -n "$@"; }
else
  root() { "$@"; }
fi
tmp=$(mktemp -d /tmp/crew-ubuntu-apt.XXXXXXXX)
trap 'root rm -rf -- "$tmp"' EXIT
chmod 0755 "$tmp"
cat > "$tmp/ubuntu.sources" <<SOURCES
Types: deb
URIs: $archive
Suites: $VERSION_CODENAME $VERSION_CODENAME-updates $VERSION_CODENAME-backports
Components: main restricted universe multiverse
Signed-By: $archive_key

Types: deb
URIs: $security
Suites: $VERSION_CODENAME-security
Components: main restricted universe multiverse
Signed-By: $archive_key
SOURCES

mkdir "$tmp/lists" "$tmp/empty"
export APT_CONFIG="$tmp/apt.conf"
cat > "$APT_CONFIG" <<APT
Dir::Etc::Parts "$tmp/empty";
Dir::Etc::Main "/dev/null";
Dir::Etc::sourcelist "$tmp/ubuntu.sources";
Dir::Etc::sourceparts "$tmp/empty";
Dir::State::lists "$tmp/lists";
Dir::Cache::pkgcache "";
Dir::Cache::srcpkgcache "";
Acquire::Languages "none";
APT

if [[ -n "$playwright_cli" ]]; then
  if (( EUID != 0 )); then
    # Playwright runs apt-get through sudo, which normally discards APT_CONFIG.
    # Preserve it only for this process; never run the Playwright CLI as root.
    mkdir "$tmp/bin"
    cat > "$tmp/bin/sudo" <<'SUDO'
#!/bin/sh
exec "$CREW_APT_REAL_SUDO" -n --preserve-env=APT_CONFIG "$@"
SUDO
    chmod +x "$tmp/bin/sudo"
    PATH="$tmp/bin:$PATH" CREW_APT_REAL_SUDO="$real_sudo" \
      node "$playwright_cli" install-deps chromium
  else
    node "$playwright_cli" install-deps chromium
  fi
else
  root env "APT_CONFIG=$APT_CONFIG" apt-get update
fi

if (( $# > 0 )); then
  root env "APT_CONFIG=$APT_CONFIG" apt-get install -y --no-install-recommends "$@"
fi
