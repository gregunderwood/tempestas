# The hub's image, built from the release's tempestas-hub package rather than from source.
# docker build --build-arg TEMPESTAS_HUB_VERSION=<version> --build-arg TEMPESTAS_APT_SOURCE='deb [...] <url> ./' \
#   -f deploy/hub/hub-from-release.Dockerfile deploy/hub
FROM debian:trixie-slim
ARG TEMPESTAS_HUB_VERSION
ARG TEMPESTAS_APT_SOURCE
# No recommends: the database runs in a container of its own, so the image carries no PostgreSQL.
RUN test -n "$TEMPESTAS_HUB_VERSION" && test -n "$TEMPESTAS_APT_SOURCE" \
  && echo "$TEMPESTAS_APT_SOURCE" >/etc/apt/sources.list.d/tempestas.list \
  && apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "tempestas-hub=$TEMPESTAS_HUB_VERSION" \
  && rm -rf /var/lib/apt/lists/* /etc/apt/sources.list.d/tempestas.list
USER tempestas-hub
WORKDIR /var/lib/tempestas-hub
EXPOSE 7100
ENTRYPOINT ["/usr/lib/tempestas-hub/container-entrypoint.sh"]
