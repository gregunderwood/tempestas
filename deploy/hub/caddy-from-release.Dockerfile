# Caddy's image, serving hub-web's files taken out of the release's tempestas-hub package, with the repository root as
# its context and the same build arguments as hub-from-release.Dockerfile.
FROM debian:trixie-slim AS package
ARG TEMPESTAS_HUB_VERSION
ARG TEMPESTAS_APT_SOURCE
COPY packaging/keyring/tempestas-release-key.asc /usr/share/keyrings/tempestas-release-key.asc
# Downloaded and unpacked, never installed: Caddy needs only the files, and apt still checks them against the signed index.
RUN test -n "$TEMPESTAS_HUB_VERSION" && test -n "$TEMPESTAS_APT_SOURCE" \
  || { echo "Build from a release: give TEMPESTAS_HUB_VERSION and TEMPESTAS_APT_SOURCE, as tools/build-hub-images.sh does." >&2; exit 1; }; \
  echo "$TEMPESTAS_APT_SOURCE" >/etc/apt/sources.list.d/tempestas.list \
  && apt-get update -qq \
  && install -d -o _apt /download && cd /download \
  && apt-get download -qq "tempestas-hub=$TEMPESTAS_HUB_VERSION" \
  && dpkg-deb --extract tempestas-hub_*.deb /package

FROM caddy:2.11.7-alpine
COPY --from=package /package/usr/lib/tempestas-hub/hub-web /srv
