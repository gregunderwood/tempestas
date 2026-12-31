#!/usr/bin/env bash
# Restores a backup into a throwaway Postgres on this machine and writes a site snapshot from it; see docs/Infrastructure/Site Snapshots.md.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
SNAPSHOT_DIR="$ROOT/snapshots"
POSTGRES_IMAGE=postgres:17
POSTGRES_PORT=5432
DATABASE=tempestas
SUPERUSER=postgres
THROWAWAY_PASSWORD=site-snapshot
READINESS_ATTEMPTS=120
READINESS_PAUSE_SECONDS=0.5

usage() {
  cat >&2 <<USAGE
Usage: tools/site-snapshot.sh <backup.dump> <source-controller> [--server-version <version>] [--days <n>]

Restores <backup.dump>, a pg_dump --format=custom file such as tempestas-backup.service writes,
into a throwaway $POSTGRES_IMAGE container, writes $SNAPSHOT_DIR/<source-controller>-<UTC time>.jsonl.gz
from it, and removes the container. It never connects to <source-controller>.
USAGE
  exit 2
}

fail() {
  echo "site-snapshot: $1" >&2
  exit 1
}

is_accepting_connections() {
  docker exec "$1" pg_isready --host 127.0.0.1 --username "$SUPERUSER" >/dev/null 2>&1
}

wait_until_accepting_connections() {
  for _ in $(seq 1 "$READINESS_ATTEMPTS"); do
    is_accepting_connections "$1" && return 0
    sleep "$READINESS_PAUSE_SECONDS"
  done
  fail "the throwaway Postgres was not ready in time"
}

[[ $# -ge 2 ]] || usage
backup_file=$1
source_controller=$2
shift 2
[[ -f "$backup_file" ]] || fail "no backup at $backup_file"

umask 077
mkdir -p "$SNAPSHOT_DIR"
output="$SNAPSHOT_DIR/$source_controller-$(date -u +%Y%m%dT%H%M%SZ).jsonl.gz"

container=$(docker run --detach --rm \
  --publish "127.0.0.1::$POSTGRES_PORT" \
  --env "POSTGRES_PASSWORD=$THROWAWAY_PASSWORD" \
  --env "POSTGRES_DB=$DATABASE" \
  "$POSTGRES_IMAGE")
trap 'docker rm --force "$container" >/dev/null' EXIT

wait_until_accepting_connections "$container"
# --no-owner: the throwaway has no tempestas role, and the superuser owns everything instead.
docker exec -i "$container" pg_restore --username "$SUPERUSER" --dbname "$DATABASE" \
  --no-owner --no-privileges --exit-on-error <"$backup_file"
port=$(docker port "$container" "$POSTGRES_PORT/tcp" | head -n 1 | sed 's/.*://')

cd "$ROOT"
DATABASE_HOST=127.0.0.1 DATABASE_PORT="$port" DATABASE_USER="$SUPERUSER" \
  DATABASE_PASSWORD="$THROWAWAY_PASSWORD" DATABASE_NAME="$DATABASE" \
  npx ts-node --transpile-only -r tsconfig-paths/register \
  --project apps/server/tsconfig.app.json \
  apps/server/src/site-snapshot/site-snapshot-command.ts \
  --source-controller "$source_controller" --output "$output" "$@"
