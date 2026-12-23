# Sourced by the package checks that stand in for GitHub: releases signed with a throwaway key, listed as GitHub lists them.

make_signing_key() {
  local gnupg_home="$1" user_id="$2"
  mkdir -m 0700 -p "$gnupg_home"
  GNUPGHOME="$gnupg_home" gpg --batch --quiet --passphrase '' --quick-generate-key "$user_id" ed25519 sign never
}

# As the release workflow does: the index, then InRelease signed in place of Release.
write_signed_index() {
  local release_folder="$1" tag="$2" gnupg_home="$3"
  shift 3
  "$HERE/tools/mirror-tool.sh" write-index "$release_folder" "$tag" "$@" >/dev/null
  GNUPGHOME="$gnupg_home" gpg --batch --yes --clearsign \
    --output "$release_folder/InRelease" "$release_folder/Release"
  rm "$release_folder/Release"
}

list_releases_like_github() {
  local github_folder="$1" base_url="$2"
  shift 2
  python3 - "$github_folder" "$base_url" "$@" >"$github_folder/releases.json" <<'PYTHON'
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
