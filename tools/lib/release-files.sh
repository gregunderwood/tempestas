# Sourced by the release scripts; the names a release folder and the keyring share, and how its sums are written.

SUMS_FILE=SHA256SUMS
SIGNATURE_FILE=SHA256SUMS.asc
PACKAGES_INDEX_FILE=Packages
UNSIGNED_RELEASE_FILE=Release
SIGNED_RELEASE_FILE=InRelease
KEYRING_PACKAGE_NAME=tempestas-archive-keyring
UPGRADE_PACKAGE_NAME=tempestas-upgrade
# The first unit that takes a release request, which the System page sends; libs/system-upgrade names it too.
FIRST_UPGRADE_WITH_RELEASE_REQUESTS=0.5.0~rc.1
# Any build past 0.6.0~rc.1, the last release whose unit would take a single package from the hub.
FIRST_UPGRADE_FOR_THE_HUB=0.6.0~rc.1+
NETWORK_WATCHDOG_PACKAGE_NAME=tempestas-network-watchdog
RELEASE_PUBLIC_KEY_PATH=packaging/keyring/tempestas-release-key.asc
GITHUB_REPOSITORY_NAME=gregunderwood/tempestas

write_release_sums() {
  local release_folder="$1"
  (cd "$release_folder" && sha256sum -- *.deb >"$SUMS_FILE")
}
