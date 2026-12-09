# Sourced by tempestas's tools that run on ptah: finds the ptah this machine installed, since ptah is never a dependency of the repo.

readonly PTAH_INSTALL_HINT="ptah is not installed on this machine. Install it once with: npm install -g github:gregunderwood/ptah#v0.2.0"

# The package folder, two up from the real path of its ptah command.
find_ptah_install() {
  local command_path
  command_path="$(command -v ptah)" || {
    echo "$PTAH_INSTALL_HINT" >&2
    return 1
  }
  dirname "$(dirname "$(readlink -f "$command_path")")"
}
