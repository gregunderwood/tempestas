# Inside the agent, so a change to it raises this agent's version and no other's; the deploy and the bundler both read it.

LINUX_AGENT_PATHS=(src tools nodes systemd pyproject.toml uv.lock agent.example.toml)
LINUX_AGENT_VERSION_STAMP=src/tempestas_agent/deployed_version.py
# The venv records the requirements it was built from under this name, and a bundle ships its own under it.
LINUX_AGENT_REQUIREMENTS=requirements.txt

# A node compares these bytes with its venv's record, so the deploy and the bundler both print them here.
print_linux_agent_requirements() {
  local agent_dir="$1" uv requirements
  uv="${UV:-$(command -v uv || echo "$HOME/.local/bin/uv")}"
  # No gpio extra: hosts use the distro's lgpio, which armv6 cannot build.
  requirements="$(cd "$agent_dir" && "$uv" export --frozen --no-dev --no-emit-project --no-hashes --quiet)" || return
  printf '%s\n' "$requirements"
}
