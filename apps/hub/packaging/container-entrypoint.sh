#!/bin/sh
# The container's entrypoint: its settings come from the environment, and whoever runs it backs up before a release.
set -e

NODE=/usr/lib/tempestas-hub/node/bin/node
HUB=/usr/lib/tempestas-hub/hub/main.js
export NODE_ENV=production

# A release runs its migrations, and the owner the hub's commands, as `node main.js <command>` in place of the server.
if [ "$#" -gt 0 ]; then
  exec "$@"
fi

"$NODE" "$HUB" migrate:run
exec "$NODE" "$HUB"
