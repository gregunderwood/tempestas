#!/bin/sh
# The container's entrypoint: its settings come from the environment, and whoever runs it backs up before a release.
set -e

NODE=/usr/lib/tempestas-hub/node/bin/node
HUB=/usr/lib/tempestas-hub/hub/main.js
export NODE_ENV=production

"$NODE" "$HUB" migrate:run
exec "$NODE" "$HUB"
