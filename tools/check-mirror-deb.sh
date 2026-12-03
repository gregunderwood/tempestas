#!/usr/bin/env bash
# tools/check-mirror-deb.sh <tempestas-mirror .deb> <tempestas-archive-keyring .deb>
# Installs the mirror on bookworm beside a stand-in for GitHub, then proves bookworm and trixie boxes with no route out
# install, upgrade and go back with apt from it, refuse a mirror serving a tampered file, and that the mirror refuses
# a release the key did not sign; then serves a bench build. Releases are signed with a throwaway key.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/check-mirror-deb.sh <tempestas-mirror .deb> <tempestas-archive-keyring .deb>"
MIRROR_PACKAGE_FILE="$(realpath "${1:?$USAGE}")"
KEYRING_PACKAGE_FILE="$(realpath "${2:?$USAGE}")"
CHECK_NAME="tempestas-mirror-check-$$"
NETWORK="$CHECK_NAME-lan"
MIRROR_CONTAINER="$CHECK_NAME-mirror"
BOX_RELEASES=(bookworm trixie)
MIRROR_PORT=8642
FAKE_GITHUB_PORT=8700
FAKE_GITHUB_URL="http://127.0.0.1:$FAKE_GITHUB_PORT"
CHECK_FOLDER=/srv/check
MIRROR_STATE=/var/lib/tempestas-mirror
PROBE_PACKAGE=tempestas-agent

source "$HERE/tools/lib/console.sh"

fail() {
  echo "FAILED: $1" >&2
  exit 1
}

remove_check_containers() {
  docker ps -aq --filter "name=^$CHECK_NAME-" | xargs -r docker rm -f >/dev/null
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
}

build_probe_package() {
  local output_folder="$1" version="$2" package_root
  package_root="$(mktemp -d)"
  mkdir -p "$package_root/DEBIAN" "$package_root/usr/share/$PROBE_PACKAGE"
  echo "$version" >"$package_root/usr/share/$PROBE_PACKAGE/version"
  cat >"$package_root/DEBIAN/control" <<CONTROL
Package: $PROBE_PACKAGE
Version: $version
Architecture: all
Maintainer: tempestas <packages@tempestas.invalid>
Description: a stand-in agent for the mirror check
 It holds only its own version.
CONTROL
  dpkg-deb --root-owner-group --build "$package_root" "$output_folder/${PROBE_PACKAGE}_${version}_all.deb" >/dev/null
  rm -rf "${package_root:?}"
}

make_signing_key() {
  local gnupg_home="$1" user_id="$2"
  mkdir -m 0700 -p "$gnupg_home"
  GNUPGHOME="$gnupg_home" gpg --batch --quiet --passphrase '' --quick-generate-key "$user_id" ed25519 sign never
}

# As the release workflow does: the index, then InRelease signed in place of Release.
make_release() {
  local tag="$1" version="$2" gnupg_home="$3"
  shift 3
  local release_folder="$WORK/github/$tag"
  mkdir -p "$release_folder"
  build_probe_package "$release_folder" "$version"
  "$HERE/tools/mirror-tool.sh" write-index "$release_folder" "$tag" "$@" >/dev/null
  GNUPGHOME="$gnupg_home" gpg --batch --yes --clearsign \
    --output "$release_folder/InRelease" "$release_folder/Release"
  rm "$release_folder/Release"
  echo "$release_folder"
}

list_releases_like_github() {
  python3 - "$WORK/github" "$FAKE_GITHUB_URL" "$@" >"$WORK/github/releases.json" <<'PYTHON'
import json, pathlib, sys
root, base_url, tags = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3:]
print(json.dumps([
    {"tag_name": tag, "draft": False, "prerelease": False,
     "assets": [{"name": path.name, "browser_download_url": f"{base_url}/{tag}/{path.name}"}
                for path in sorted((root / tag).iterdir())]}
    for tag in tags
]))
PYTHON
}

in_mirror() {
  docker exec "$MIRROR_CONTAINER" bash -euo pipefail -c "$1"
}

wait_for_port() {
  local port="$1"
  in_mirror "for attempt in \$(seq 50); do (exec 3<>/dev/tcp/127.0.0.1/$port) 2>/dev/null && exit 0; sleep 0.1; done; exit 1" ||
    fail "nothing answered on port $port in the mirror container"
}

start_fake_github() {
  docker exec -d "$MIRROR_CONTAINER" python3 -m http.server --bind 127.0.0.1 --directory "$CHECK_FOLDER/github" "$FAKE_GITHUB_PORT"
  wait_for_port "$FAKE_GITHUB_PORT"
}

sync_mirror() {
  in_mirror "runuser -u tempestas-mirror -- env TEMPESTAS_MIRROR_RELEASES_URL=$FAKE_GITHUB_URL/releases.json \
    TEMPESTAS_MIRROR_KEYRING=$CHECK_FOLDER/keyring.gpg tempestas-mirror sync"
}

# Online only long enough to install what it needs, then on the LAN alone, as a box with no route to GitHub.
start_on_lan_only() {
  local container="$1" debian_release="$2" setup="$3"
  docker run -d --name "$container" --volume "$WORK:$CHECK_FOLDER:ro" "debian:$debian_release" sleep infinity >/dev/null
  docker exec "$container" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $setup"
  docker network disconnect bridge "$container"
  docker network connect --alias "${container#"$CHECK_NAME"-}" "$NETWORK" "$container"
}

start_mirror() {
  say "Installing the mirror on bookworm, beside a stand-in for GitHub"
  start_on_lan_only "$MIRROR_CONTAINER" bookworm "apt-get update -qq
    apt-get install -y -qq procps $CHECK_FOLDER/$(basename "$KEYRING_PACKAGE_FILE") $CHECK_FOLDER/$(basename "$MIRROR_PACKAGE_FILE") >/dev/null"
  in_mirror "getent passwd tempestas-mirror >/dev/null && test -d $MIRROR_STATE/www
    test -f /usr/lib/systemd/system/tempestas-mirror-sync.timer && test -f /etc/default/tempestas-mirror"
  start_fake_github
  docker exec -d --user tempestas-mirror "$MIRROR_CONTAINER" \
    python3 -m http.server --directory "$MIRROR_STATE/www" "$MIRROR_PORT"
  wait_for_port "$MIRROR_PORT"
  echo "  It installs its user, units and settings, and starts serving on port $MIRROR_PORT"
}

start_box() {
  local debian_release="$1" container="$CHECK_NAME-$1"
  start_on_lan_only "$container" "$debian_release" "rm -f /etc/apt/sources.list.d/* /etc/apt/sources.list
    install -m 0644 $CHECK_FOLDER/keyring.gpg /usr/share/keyrings/tempestas-archive-keyring.gpg
    install -m 0644 $CHECK_FOLDER/tempestas.sources /etc/apt/sources.list.d/tempestas.sources"
  if docker exec "$container" timeout 5 bash -c 'exec 3<>/dev/tcp/github.com/443' 2>/dev/null; then
    fail "the $debian_release box can reach GitHub"
  fi
}

on_box() {
  docker exec "$CHECK_NAME-$1" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $2"
}

read_installed_version() {
  on_box "$1" "dpkg-query -W -f '\${Version}' $PROBE_PACKAGE"
}

expect_installed() {
  local debian_release="$1" version="$2" installed
  installed="$(read_installed_version "$debian_release")"
  [ "$installed" = "$version" ] || fail "$debian_release has $PROBE_PACKAGE $installed, not $version"
}

expect_apt_refuses() {
  local debian_release="$1" command="$2" tampering="$3" refusal
  if refusal="$(on_box "$debian_release" "$command" 2>&1)"; then
    fail "$debian_release took a mirror serving $tampering"
  fi
  echo "    $debian_release refused it: $(grep -m 1 -E '^(E|W):' <<<"$refusal" | cut -c 1-140)"
}

check_install_upgrade_and_going_back() {
  local debian_release
  say "Installing, upgrading and going back with apt, with no route to GitHub"
  for debian_release in "${BOX_RELEASES[@]}"; do
    start_box "$debian_release"
  done
  sync_mirror
  for debian_release in "${BOX_RELEASES[@]}"; do
    on_box "$debian_release" "apt-get update -qq && apt-get install -y -qq $PROBE_PACKAGE >/dev/null"
    expect_installed "$debian_release" 9.0.0
  done
  echo "  Both boxes install 9.0.0 from the mirror and cannot reach GitHub"

  list_releases_like_github v9.0.1 v9.0.0
  sync_mirror
  for debian_release in "${BOX_RELEASES[@]}"; do
    on_box "$debian_release" "apt-get update -qq && apt-get upgrade -y -qq >/dev/null"
    expect_installed "$debian_release" 9.0.1
  done
  echo "  Both upgrade to 9.0.1 with apt-get upgrade"

  in_mirror "pkill -f 'http.server --bind 127.0.0.1'"
  for debian_release in "${BOX_RELEASES[@]}"; do
    on_box "$debian_release" "apt-get install -y -qq --allow-downgrades $PROBE_PACKAGE=9.0.0 >/dev/null"
    expect_installed "$debian_release" 9.0.0
    on_box "$debian_release" "apt-get upgrade -y -qq >/dev/null"
  done
  echo "  With GitHub gone, both go back to 9.0.0 and up again, from what the mirror kept"
}

served_release() {
  echo "$MIRROR_STATE/www/release"
}

restore_served_files() {
  in_mirror "cp -a /tmp/served-original/. $(served_release)/ && rm -rf /tmp/served-original"
}

check_tampered_mirror_is_refused() {
  local release
  say "Refusing a mirror that serves a tampered file"
  in_mirror "cp -a $(served_release)/. /tmp/served-original/
    sed -i '0,/^Version: 9.0.1/s//Version: 9.0.2/' $(served_release)/Packages"
  for release in "${BOX_RELEASES[@]}"; do
    expect_apt_refuses "$release" "rm -rf /var/lib/apt/lists/* && apt-get update -qq" "a changed Packages"
  done
  restore_served_files

  in_mirror "cp -a $(served_release)/. /tmp/served-original/
    rm $(served_release)/InRelease && cp $CHECK_FOLDER/InRelease-other-key $(served_release)/InRelease"
  for release in "${BOX_RELEASES[@]}"; do
    expect_apt_refuses "$release" "apt-get update -qq" "an InRelease signed by another key"
  done
  restore_served_files

  in_mirror "cp -a $(served_release)/. /tmp/served-original/
    package=\$(find $(served_release)/pool -name '*_9.0.0_all.deb')
    cp \$package /tmp/changed.deb && rm \$package
    python3 -c 'import sys; path = sys.argv[1]; changed = bytearray(open(path, \"rb\").read()); changed[-1] ^= 1; open(path, \"wb\").write(changed)' /tmp/changed.deb
    install -m 0644 -o tempestas-mirror -g tempestas-mirror /tmp/changed.deb \$package"
  for release in "${BOX_RELEASES[@]}"; do
    on_box "$release" "apt-get update -qq && apt-get clean"
    expect_apt_refuses "$release" "apt-get install -y -qq --allow-downgrades $PROBE_PACKAGE=9.0.0" "a changed package"
    expect_installed "$release" 9.0.1
  done
  restore_served_files
}

check_mirror_refuses_unsigned_release() {
  local refusal
  say "Refusing a release the key did not sign, and serving the last good one"
  make_release v9.0.2 9.0.2 "$KEYS/other" >/dev/null
  list_releases_like_github v9.0.2 v9.0.1 v9.0.0
  start_fake_github
  if refusal="$(sync_mirror 2>&1)"; then
    fail "the mirror served a release signed by another key"
  fi
  grep -q "REFUSED: InRelease is not signed by the release key" <<<"$refusal" || fail "the mirror refused it for another reason: $refusal"
  in_mirror "grep -q 'Version: 9.0.1' $(served_release)/Packages && ! grep -q 'Version: 9.0.2' $(served_release)/Packages"
  echo "  REFUSED: InRelease is not signed by the release key; it still serves v9.0.1"
}

check_bench_builds() {
  say "Serving a branch build to a bench box"
  in_mirror "tempestas-mirror add-bench-builds $CHECK_FOLDER/bench/${PROBE_PACKAGE}_9.0.2~dev_all.deb >/dev/null
    test \"\$(stat -c %U $MIRROR_STATE/www/bench/Packages)\" = tempestas-mirror"
  on_box trixie "install -m 0644 $CHECK_FOLDER/tempestas-bench.sources /etc/apt/sources.list.d/
    apt-get update -qq && apt-get install -y -qq $PROBE_PACKAGE=9.0.2~dev >/dev/null"
  expect_installed trixie 9.0.2~dev
  echo "  A bench box with the bench source installs 9.0.2~dev; boxes without it never see it"
}

# Keys apart from the shared folder, which the containers read and gpg would call unsafe.
WORK="$(mktemp -d)"
KEYS="$(mktemp -d)"
trap 'remove_check_containers; rm -rf "${WORK:?}" "${KEYS:?}"' EXIT
cp "$MIRROR_PACKAGE_FILE" "$KEYRING_PACKAGE_FILE" "$WORK/"
make_signing_key "$KEYS/release" "check release <release@tempestas.invalid>"
make_signing_key "$KEYS/other" "someone else <other@tempestas.invalid>"
GNUPGHOME="$KEYS/release" gpg --batch --yes --output "$WORK/keyring.gpg" --export
"$HERE/tools/write-mirror-source.sh" "http://mirror:$MIRROR_PORT" >"$WORK/tempestas.sources"
"$HERE/tools/write-mirror-source.sh" "http://mirror:$MIRROR_PORT" --bench >"$WORK/tempestas-bench.sources"
FIRST_RELEASE="$(make_release v9.0.0 9.0.0 "$KEYS/release")"
SECOND_RELEASE="$(make_release v9.0.1 9.0.1 "$KEYS/release" "$FIRST_RELEASE")"
gpgv --keyring "$WORK/keyring.gpg" --output "$KEYS/release-text" "$SECOND_RELEASE/InRelease" 2>/dev/null
GNUPGHOME="$KEYS/other" gpg --batch --yes --clearsign --output "$WORK/InRelease-other-key" "$KEYS/release-text"
list_releases_like_github v9.0.0
mkdir -p "$WORK/bench"
build_probe_package "$WORK/bench" 9.0.2~dev
chmod -R a+rX "$WORK"

docker network create --internal "$NETWORK" >/dev/null
start_mirror
check_install_upgrade_and_going_back
check_tampered_mirror_is_refused
check_mirror_refuses_unsigned_release
check_bench_builds
echo "$(basename "$MIRROR_PACKAGE_FILE") mirrors signed releases to boxes with no route to GitHub, and every tampering is refused"
