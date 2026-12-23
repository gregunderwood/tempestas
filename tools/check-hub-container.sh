#!/usr/bin/env bash
# tools/check-hub-container.sh <tempestas-hub amd64 .deb>
# Builds the hub's image from debian:trixie by apt-get install tempestas-hub=<version>, with no systemd and no database,
# then runs it against a PostgreSQL container of its own: its entrypoint must migrate and start a hub that answers health.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
HUB_PACKAGE_FILE="$(realpath "${1:?Usage: tools/check-hub-container.sh <tempestas-hub .deb>}")"
CHECK_NAME="tempestas-hub-container-check-$$"
IMAGE="$CHECK_NAME:latest"
DOCKERFILE="$HERE/deploy/hub/hub-from-release.Dockerfile"
POSTGRES_IMAGE=postgres:17
REPOSITORY_TAG=check
REPOSITORY_PORT="${HUB_CONTAINER_CHECK_PORT:-8655}"
DATABASE_PASSWORD=container-check-password
HUB_URL=http://127.0.0.1:7100
WAIT_SECONDS=60

fail() {
  echo "FAILED: $1" >&2
  docker logs --tail 30 "$CHECK_NAME-hub" >&2 2>/dev/null || true
  exit 1
}

announce() {
  echo "  $1" >&2
}

clean_up() {
  docker ps -aq --filter "name=^$CHECK_NAME-" | xargs -r docker rm -f >/dev/null
  docker network rm "$CHECK_NAME" >/dev/null 2>&1 || true
  docker image rm "$IMAGE" >/dev/null 2>&1 || true
  if [ -n "${REPOSITORY_SERVER:-}" ]; then
    kill "$REPOSITORY_SERVER" 2>/dev/null || true
  fi
  rm -rf "${WORK:-}"
}

# A flat repository on this machine stands in for the release's apt source, so the image installs by name and version.
serve_package_as_repository() {
  local repository="$WORK/repository"
  mkdir -p "$repository/pool/$REPOSITORY_TAG"
  cp "$HUB_PACKAGE_FILE" "$repository/"
  "$HERE/tools/mirror-tool.sh" write-index "$repository" "$REPOSITORY_TAG" >/dev/null
  mv "$repository"/*.deb "$repository/pool/$REPOSITORY_TAG/"
  python3 -m http.server --bind 127.0.0.1 --directory "$repository" "$REPOSITORY_PORT" >/dev/null 2>&1 &
  REPOSITORY_SERVER=$!
}

build_image() {
  local version="$1"
  announce "Building the image from debian:trixie with apt-get install tempestas-hub=$version"
  mkdir -p "$WORK/context"
  docker build --quiet --network host --tag "$IMAGE" --file "$DOCKERFILE" \
    --build-arg "TEMPESTAS_HUB_VERSION=$version" \
    --build-arg "TEMPESTAS_APT_SOURCE=deb [trusted=yes] http://127.0.0.1:$REPOSITORY_PORT ./" \
    "$WORK/context" >/dev/null || fail "the image did not build"
  docker run --rm --entrypoint sh "$IMAGE" -c '! command -v psql && ! command -v systemctl' >/dev/null ||
    fail "the image carries PostgreSQL or systemd, which a container's hub must do without"
}

start_database() {
  docker network create "$CHECK_NAME" >/dev/null
  docker run -d --name "$CHECK_NAME-postgres" --network "$CHECK_NAME" \
    -e POSTGRES_USER=tempestas_hub -e POSTGRES_DB=tempestas_hub -e "POSTGRES_PASSWORD=$DATABASE_PASSWORD" \
    "$POSTGRES_IMAGE" >/dev/null
  for _attempt in $(seq "$WAIT_SECONDS"); do
    if docker exec "$CHECK_NAME-postgres" pg_isready -q -U tempestas_hub -d tempestas_hub 2>/dev/null; then
      return
    fi
    sleep 1
  done
  fail "PostgreSQL did not start"
}

start_hub() {
  announce "Running the image, whose entrypoint migrates and starts the hub against a separate PostgreSQL"
  docker run -d --name "$CHECK_NAME-hub" --network "$CHECK_NAME" \
    -e "DATABASE_HOST=$CHECK_NAME-postgres" -e DATABASE_PORT=5432 -e DATABASE_NAME=tempestas_hub \
    -e DATABASE_USER=tempestas_hub -e "DATABASE_PASSWORD=$DATABASE_PASSWORD" \
    -e HUB_PUBLIC_ORIGIN=http://localhost:7100 -e HUB_OWNER_EMAIL=owner@example.com \
    -e HUB_SESSION_KEY=container-check-session-key-0123456789abcdef \
    -e OIDC_ISSUER_URL=https://accounts.google.com -e OIDC_CLIENT_ID=check-client -e OIDC_CLIENT_SECRET=check-secret \
    "$IMAGE" >/dev/null
}

require_healthy_hub() {
  docker exec "$CHECK_NAME-hub" /usr/lib/tempestas-hub/node/bin/node -e "
    const deadline = Date.now() + $WAIT_SECONDS * 1000;
    (async () => {
      while (Date.now() < deadline) {
        try {
          const health = await (await fetch('$HUB_URL/api/health')).json();
          const page = await (await fetch('$HUB_URL/')).text();
          if (health.isDatabaseReachable === true && page.includes('<hub-root')) process.exit(0);
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      process.exit(1);
    })();
  " || fail "the hub did not answer health with a reachable database and serve its page"
  docker exec "$CHECK_NAME-hub" /usr/lib/tempestas-hub/node/bin/node /usr/lib/tempestas-hub/hub/main.js migrate:show >/dev/null ||
    fail "the entrypoint left migrations pending"
}

trap clean_up EXIT
WORK="$(mktemp -d)"
VERSION="$(dpkg-deb --field "$HUB_PACKAGE_FILE" Version)"
echo "Checking the hub's image built from $(basename "$HUB_PACKAGE_FILE")" >&2
serve_package_as_repository
build_image "$VERSION"
start_database
start_hub
require_healthy_hub
echo "The image installs tempestas-hub=$VERSION with no systemd or database, then migrates and serves" >&2
