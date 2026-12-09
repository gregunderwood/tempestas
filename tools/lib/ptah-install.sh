# Sourced by tempestas's tools that run on ptah: finds the ptah this machine installed, since ptah is never a dependency of the repo.

# The release .claude/settings.json pins the plugin to, which the tools are installed at too.
read_ptah_pin() {
  jq -r '.extraKnownMarketplaces.ptah.source.ref' "$REPO_ROOT/.claude/settings.json"
}

is_ptah_installed() {
  command -v ptah >/dev/null
}

# The package folder, two up from the real path of its ptah command.
find_ptah_install() {
  is_ptah_installed || {
    echo "ptah is not installed on this machine. Install it once with: npm install -g github:gregunderwood/ptah#$(read_ptah_pin)" >&2
    return 1
  }
  dirname "$(dirname "$(readlink -f "$(command -v ptah)")")"
}
