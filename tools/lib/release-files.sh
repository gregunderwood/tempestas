# Sourced by the release scripts; the names a release folder and the keyring share, and how its sums are written.

SUMS_FILE=SHA256SUMS
SIGNATURE_FILE=SHA256SUMS.asc
PACKAGES_INDEX_FILE=Packages
UNSIGNED_RELEASE_FILE=Release
SIGNED_RELEASE_FILE=InRelease
KEYRING_PACKAGE_NAME=tempestas-archive-keyring
UPGRADE_PACKAGE_NAME=tempestas-upgrade
NETWORK_WATCHDOG_PACKAGE_NAME=tempestas-network-watchdog
RELEASE_PUBLIC_KEY_PATH=packaging/keyring/tempestas-release-key.asc
GITHUB_REPOSITORY_NAME=gregunderwood/tempestas

write_release_sums() {
  local release_folder="$1"
  (cd "$release_folder" && sha256sum -- *.deb >"$SUMS_FILE")
}
