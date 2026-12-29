# The hub's image, built from the release's tempestas-hub package rather than from source, with the repository root as
# its context. tools/build-hub-images.sh builds it for a release, and tools/check-hub-container.sh for a package:
# docker build --build-arg TEMPESTAS_HUB_VERSION=<version> \
#   --build-arg TEMPESTAS_APT_SOURCE='deb [signed-by=/usr/share/keyrings/tempestas-release-key.asc] <url> ./' \
#   -f deploy/hub/hub-from-release.Dockerfile .
FROM debian:trixie-slim
ARG TEMPESTAS_HUB_VERSION
ARG TEMPESTAS_APT_SOURCE
# RELEASE_REQUESTER_UID in nuwa.env: the only user who may write a release request on the host.
ARG TEMPESTAS_HUB_UID=10001
COPY packaging/keyring/tempestas-release-key.asc /usr/share/keyrings/tempestas-release-key.asc
# The user first, so the package's install keeps it and the request folder's owner is the hub.
# gpgv reads only a binary key, and the hub checks each release's index with it before offering the release.
# No recommends: the database runs in a container of its own, so the image carries no PostgreSQL.
RUN test -n "$TEMPESTAS_HUB_VERSION" && test -n "$TEMPESTAS_APT_SOURCE" \
  || { echo "Build from a release: give TEMPESTAS_HUB_VERSION and TEMPESTAS_APT_SOURCE, as tools/build-hub-images.sh does." >&2; exit 1; }; \
  groupadd --system --gid "$TEMPESTAS_HUB_UID" tempestas-hub \
  && useradd --system --uid "$TEMPESTAS_HUB_UID" --gid tempestas-hub --no-create-home --home-dir /nonexistent \
    --shell /usr/sbin/nologin tempestas-hub \
  && echo "$TEMPESTAS_APT_SOURCE" >/etc/apt/sources.list.d/tempestas.list \
  && apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "tempestas-hub=$TEMPESTAS_HUB_VERSION" \
  && sed -e '1,/^$/d' -e '/^=/,$d' /usr/share/keyrings/tempestas-release-key.asc | base64 -d \
    >/usr/share/keyrings/tempestas-archive-keyring.gpg \
  && rm -rf /var/lib/apt/lists/* /etc/apt/sources.list.d/tempestas.list /usr/share/keyrings/tempestas-release-key.asc
# The compose healthcheck and nuwa's MIGRATE_COMMAND run `node main.js`, as they did in the image built from source.
ENV PATH=/usr/lib/tempestas-hub/node/bin:$PATH
USER tempestas-hub
WORKDIR /usr/lib/tempestas-hub/hub
EXPOSE 7100
ENTRYPOINT ["/usr/lib/tempestas-hub/container-entrypoint.sh"]
