# Packages

## What it is

tempestas is installed with apt. Every machine installs the same `.deb`s and gets new versions the same
way. There are seven packages: **`tempestas-agent`**, the Linux node agent, **`tempestas-server`**,
the server and the web app with the Node runtime they need, **`tempestas-hub`**, the
[Hub](Hub.md) and its pages, which a machine installs only when asked, **`tempestas-mirror`**, the LAN apt
mirror, **`tempestas-upgrade`**, the root unit that installs the version the app asks for, which
the agent and the server depend on ([Upgrades](Upgrades.md)), **`tempestas-network-watchdog`**,
which brings a machine's WiFi back after an outage and which the agent and the server recommend
([Network Watchdog](Network%20Watchdog.md)), and **`tempestas-archive-keyring`**,
the release key's public half, which the others depend on; [Releases](Releases.md) builds and signs them. A machine installs them from a release's files, or
with plain apt from the [Apt Mirror](Apt%20Mirror.md). Still to come: Linux nodes updating through
apt from the Hardware page.

Until that last one, a packaged node cannot be updated from the Hardware page. It refuses a bundle with
`failed`: "this agent was installed from a package, so it updates through apt, not a bundle".
elantris and patji still run the hand-deployed agent from
[Linux Agent, Deployment](Linux%20Agent.md#deployment) until they move onto the package.

## Key files

- [../../tools/build-agent-deb.sh](../../tools/build-agent-deb.sh) — builds `tempestas-agent_<version>_all.deb` from the checkout
- [../../tools/check-agent-deb.sh](../../tools/check-agent-deb.sh) — installs it in clean bookworm and trixie containers, then removes it
- [../../tools/build-server-deb.sh](../../tools/build-server-deb.sh) — builds `tempestas-server_<version>_<arm64|amd64>.deb`
- [../../tools/check-server-deb.sh](../../tools/check-server-deb.sh) — boots trixie with systemd in Docker and takes the amd64 build through install, reconfigure, update, refusals and removal
- [../../tools/check-join-command.sh](../../tools/check-join-command.sh) — installs a leader from the packages and joins clean machines to it with nothing but the command Add hardware shows; its `earlier-` parts do that across the release that renamed the join address
- [../../tools/check-settings-survive-upgrade.sh](../../tools/check-settings-survive-upgrade.sh) — installs a controller from the newest release and upgrades it to this checkout, which must keep every setting, and fails on an install message that says box. The Gate workflow runs only its `fresh-install`; run its `upgrade` by hand for a packaging change that should keep every setting, as it also fails on one changed on purpose
- [../../tools/check-apt-source.sh](../../tools/check-apt-source.sh) — installs a new system with its mirror, and a machine that joins it, and checks where apt reads releases from
- [../../tools/build-hub-deb.sh](../../tools/build-hub-deb.sh) — builds `tempestas-hub_<version>_<arm64|amd64>.deb`, stamped with the hub–site contract range it serves
- [../../tools/check-hub-deb.sh](../../tools/check-hub-deb.sh) — boots bookworm and trixie with systemd and takes the amd64 build through install, start, update across a migration, revert, an upgrade its owner presses for, removal and purge, beside a running server on trixie
- [../../tools/check-hub-container.sh](../../tools/check-hub-container.sh) — builds tempestas.app's hub and Caddy images from the package, with no systemd or database, and checks a release's signature inside the hub's, and runs them against a PostgreSQL container under the production Caddyfile
- [../../deploy/hub/hub-from-release.Dockerfile](../../deploy/hub/hub-from-release.Dockerfile) and [../../deploy/hub/caddy-from-release.Dockerfile](../../deploy/hub/caddy-from-release.Dockerfile) — the images installed from a release's apt source by name and version; [Hub](Hub.md#releasing-and-rolling-back) says how a tag builds them
- [../../tools/lib/node-runtime.sh](../../tools/lib/node-runtime.sh) — the pinned Node release the server and the hub carry, and their production modules
- [../../tools/build-keyring-deb.sh](../../tools/build-keyring-deb.sh) — builds `tempestas-archive-keyring_<version>_all.deb`, which every check installs first
- [../../tools/build-mirror-deb.sh](../../tools/build-mirror-deb.sh) — builds `tempestas-mirror_<version>_all.deb`; [Apt Mirror](Apt%20Mirror.md) covers it
- [../../tools/build-upgrade-deb.sh](../../tools/build-upgrade-deb.sh) — builds `tempestas-upgrade_<version>_all.deb`, which the agent and server checks install beside them; [Upgrades](Upgrades.md) covers it
- [../../tools/build-network-watchdog-deb.sh](../../tools/build-network-watchdog-deb.sh) — builds `tempestas-network-watchdog_<version>_all.deb`; [Network Watchdog](Network%20Watchdog.md) covers it
- [../../tools/lib/debian-version.sh](../../tools/lib/debian-version.sh) — an agent or product version as a Debian version
- [../../apps/agent-linux/packaging/](../../apps/agent-linux/packaging/) — the agent's packaged unit and install scripts
- [../../apps/server/packaging/](../../apps/server/packaging/) — the server's units, install scripts and debconf questions
- [../../apps/hub/packaging/](../../apps/hub/packaging/) — the hub's units, install scripts, shell command and container entrypoint
- [../../.github/workflows/gate.yml](../../.github/workflows/gate.yml) — builds and checks every package on every PR

## How it works

### The agent

#### Building it

```bash
tools/build-agent-deb.sh                 # dist/packages/tempestas-agent_<version>_all.deb
npx nx run agent-linux:package           # build, then install it on bookworm and trixie in Docker
```

It needs `uv` and `dpkg-deb`, which the laptop and the GitHub runners both have, so no packaging
tool is downloaded.

#### What it installs

```
/usr/lib/tempestas/agent/tempestas_agent/          the agent, stamped with its version
/usr/lib/tempestas/agent/tools/                    scd4x_check.py and scd4x_frc.py
/usr/lib/tempestas/agent/vendor/                   paho-mqtt and smbus2
/usr/lib/systemd/system/tempestas-agent.service    the unit
/usr/lib/systemd/system/tempestas-agent-update-rollback.service  asks for the previous version when an apt update cannot start
/usr/lib/systemd/system/tempestas-board-settings.path     watches for a boot setting or a reboot the agent asks for
/usr/lib/systemd/system/tempestas-board-settings.service  the root helper that carries it out
/usr/lib/modules-load.d/tempestas-agent.conf       loads i2c-dev, without which I2C has no /dev/i2c-1
/usr/share/doc/tempestas-agent/agent.example.toml  the config to start from
```

The install script creates the `tempestas` system user and adds it to `gpio` and `i2c` where the
board has them. It creates `/etc/tempestas` (`0750 root:tempestas`) only if it is missing, because
a leader's already holds `server.env` with its own owner and mode. It then enables and restarts the
unit, and still succeeds when the agent will not start, so a broken version installed by an apt
update can be rolled back ([Linux Agent](Linux%20Agent.md#through-apt)). Only an update ordered from
the Hardware page rolls back: a broken version installed by hand stays installed and stopped, and the
install says so.

- **The package never writes `agent.toml`, and the agent starts bare without one.** Its name and
  broker login come from `agent.env`; it announces no sensor and claims no relay line until the
  leader sends its configuration, which it saves in `/var/lib/tempestas/agent/node-config.json`
  (the unit's state directory) and boots from after that. See
  [Who may claim a pin](../Safety.md#who-may-claim-a-pin). An `agent.toml` wins over it, and one
  the agent cannot read stops it rather than starting it bare. A purge removes the saved
  configuration; a remove keeps it. The unit has `ConditionPathExists` on `agent.env` only, so until
  the machine has a login it is skipped, not failed, and the install still succeeds.
- **It never writes the boot file.** Installing or upgrading leaves `/boot/firmware/config.txt` as it
  is; only a configuration a person confirmed on the node's page changes it, through
  [the board helper](Linux%20Agent.md#the-board-helper). The install creates
  `/var/lib/tempestas-board` for it, root's, with a `requests` folder only the `tempestas` user may
  write. A remove stops the helper and a purge deletes that folder, but both leave the boot file's
  block, since the relays still need their boot levels until somebody unwires them.
- **One package for every Pi.** It is `Architecture: all`, because paho-mqtt and smbus2 are pure
  Python and ride inside it, and the build fails if a vendored file is compiled. Bundling them is
  deliberate: bookworm's `python3-paho-mqtt` is 1.6, too old for the agent's 2.1, and trixie's
  smbus2 is below its floor. The pins come from `uv.lock`, as everywhere else.
- **`lgpio` comes from Raspberry Pi OS's apt archive**; Debian itself has none. It is compiled, so
  the package recommends `python3-lgpio`, and the unit runs the system `/usr/bin/python3` so it can
  import it. Importing it makes a pipe, `.lgd-nfy*`, in the working directory, so that must be
  writable: it is `/run/tempestas`, which systemd makes afresh for each start. Python imports nothing
  from there (`PYTHONSAFEPATH`).
- **Its version is the agent's own**, from
  [tools/describe-agent-version.sh](../../tools/describe-agent-version.sh), because that is what
  `hello` reports and what the server compares. The product version names the server and the
  release. A `-` becomes `~`, so a pre-release sorts below its release: `1.2.3~dev+96a677e` <
  `1.2.3`. A version dpkg would refuse fails the build.

#### Installing it on a machine

```bash
scp dist/packages/tempestas-agent_*_all.deb dist/packages/tempestas-archive-keyring_*_all.deb dist/packages/tempestas-upgrade_*_all.deb <host>:
ssh <host> sudo apt install ./tempestas-agent_*_all.deb ./tempestas-archive-keyring_*_all.deb ./tempestas-upgrade_*_all.deb
```

Then, on the machine, write its name and broker login, and start it. It runs bare:

```bash
sudoedit /etc/tempestas/agent.env         # TEMPESTAS_NODE_ID, MQTT_URL, MQTT_USERNAME, MQTT_PASSWORD; mode 0600 root
sudo systemctl restart tempestas-agent
```

To configure a machine by hand instead, write `agent.toml` from the example and restart it again. It
then refuses every configuration from the leader:

```bash
sudo install -m 0640 -o root -g tempestas /usr/share/doc/tempestas-agent/agent.example.toml /etc/tempestas/agent.toml
sudoedit /etc/tempestas/agent.toml        # [sensor]: name this machine's kind, or drop the table; no lines until a human claims them
sudo systemctl restart tempestas-agent
```

On a broker set up by hand, the broker account and its ACL are made on the leader, as
[Provisioning](Provisioning.md) describes. A new system's broker reads no password or ACL file. On
it, [join the machine with one command](#joining-with-one-command); for a machine that cannot, make the
node's login on the leader with its own role, granting what the install grants this machine's agent:

```bash
admin='-o /etc/tempestas/broker-admin.options dynsec'
node=<node>
sudo mosquitto_ctrl $admin createClient $node
sudo mosquitto_ctrl $admin createRole tempestas-node-$node
for topic in hello status 'sensor/+/sample' gpio/result 'gpio/state/+' alarm update/status config/result; do
  sudo mosquitto_ctrl $admin addRoleACL tempestas-node-$node publishClientSend "tempestas/v1/node/$node/$topic" allow
done
for topic in node/$node/gpio/set node/$node/control/heartbeat node/$node/update node/$node/config node/$node/reboot server/status server/hello-request; do
  sudo mosquitto_ctrl $admin addRoleACL tempestas-node-$node subscribeLiteral "tempestas/v1/$topic" allow
done
sudo mosquitto_ctrl $admin addClientRole $node tempestas-node-$node
```

On a controller started as a new system, `agent.env` already holds the agent's login, made by the
server's install, so the agent runs bare with no further step. Its `TEMPESTAS_NODE_ID` wins over
`agent.toml`'s `node_id`: write `agent.toml` there only to name the sensor or claim lines.

#### Joining with one command

[Add hardware](../Web%20App.md#adding-a-machine) on the leader makes one line to paste on a new machine that runs
Raspberry Pi OS Lite or Debian and is on the leader's LAN:

```bash
curl -fsS http://<leader>.local:8642/join | sudo sh -s -- <code>
```

The machine needs a route to Debian's own archive for the packages the agent depends on. The script, in
this order:

1. checks it runs as root and that the code could be one, and refuses a machine that leads a system,
   has an `agent.toml`, or already runs with a leader's configuration;
2. fetches the release key from the leader's mirror and checks its SHA-256 against the one the
   script names, then puts it in `/usr/share/keyrings/`; a different key already there stops it;
3. writes `/etc/apt/sources.list.d/tempestas.sources` for the leader's mirror, unless the machine has a
   tempestas source, which stays as it is;
4. reads the leader's signed package list, then installs `tempestas-agent`, and stops if the version
   it got is too old to join with a code;
5. runs `tempestas_agent join`, which exchanges the code, writes `agent.env` and starts the agent.

The shell reads the whole script before it runs any of it, so a download cut short does nothing.
**Every failure says what happened, what state the machine is in, and whether to paste the same command
again or make a new code.** The code is spent only at step 5, so anything before that is put right
and the same line pasted again. After it, the machine has 15 minutes to say hello before the leader
[removes its login](../Safety.md#join-codes).

#### Start a machine over

The command refuses a machine that already has a place in a system. On a machine that is **only a
node**, stop it and take its settings away, then paste the command again. Its relays go to their
failsafe levels when the agent stops:

```bash
sudo apt-get purge tempestas-agent
sudo rm -f /etc/tempestas/agent.env /etc/tempestas/agent.toml
```

If the leader still has a node of that name, Add hardware asks to confirm that this machine
[replaces it](Nodes.md#replacing-a-machine).

**A leader** holds the whole system's database and history, so give it up only on purpose. Reflashing
its card is the surest way; on a dev machine,
[../../tools/demo-machine/purge-machine.sh](../../tools/demo-machine/purge-machine.sh) lists what it would take away
and purges it with `--yes`.

### The server

#### Building it

```bash
tools/build-server-deb.sh                # dist/packages/tempestas-server_<version>_arm64.deb
tools/build-server-deb.sh amd64          # the same for x86, which the bench check runs
npx nx run server:package                # build both, and check the amd64 one under systemd in Docker
```

It builds the server and the web app with Nx, installs the server's production modules with npm,
and downloads Node from nodejs.org once, into `~/.cache/tempestas/node`. The archive is checked
against a checksum pinned in the build script, and a mismatch fails the build.

#### What it installs

```
/usr/lib/tempestas/node/bin/node                  Node 22, so the machine needs no nvm and Debian's Node 20 is never used
/usr/lib/tempestas/server/                        the server bundle and its production node_modules
/usr/lib/tempestas/web/                           the web app, which the server serves from ../web
/usr/lib/tempestas/product-version, release-id    what /api/health reports
/usr/lib/tempestas/backup-database.sh             run as postgres by tempestas-backup.service
/usr/lib/tempestas/broker-logins/                 the broker-login helper, its bench, and the roles it shares with the install
/usr/lib/systemd/system/tempestas-server.service, tempestas-migrate@.service, tempestas-backup.service
/usr/lib/systemd/system/tempestas-broker-login.path, tempestas-broker-login.service
```

It depends on `postgresql (>= 17)` and `mosquitto`, so apt installs Postgres and the broker with it.
The broker is on every controller, ready for a promotion, but runs only on the leader. The units run as the
`tempestas` user, in `/var/lib/tempestas`, which holds the agent bundles the leader serves and the
record of applied migrations. Backups go to `/var/backups/tempestas`, as they do on elantris.
The broker-login helper keeps its requests, its answers and the passwords it hands over in
`/var/lib/tempestas-broker-logins`; [Making a machine's login while the leader runs](#making-a-machines-login-while-the-leader-runs)
covers it.

- **One build of the modules serves every architecture.** npm leaves out optional and peer
  dependencies. Those would bring ts-node and a compiled swc, through typeorm, and the server runs
  neither. The build then fails if any `.node` or `.so` file is left, so a dependency that starts
  shipping compiled code is caught before it reaches a Pi. Only Node differs between arm64 and
  amd64.
- **Node is inside the package.** trixie's apt has Node 20, the server needs 22, and the copy of the
  timezone rules inside Node has already caused a DST bug once. The bundled Node moves only when
  `NODE_VERSION` and its two checksums in [tools/lib/node-runtime.sh](../../tools/lib/node-runtime.sh)
  do, for the server and the hub together.

#### Installing it

```bash
scp dist/packages/tempestas-server_*_arm64.deb dist/packages/tempestas-archive-keyring_*_all.deb dist/packages/tempestas-upgrade_*_all.deb <host>:
ssh -t <host> sudo apt install ./tempestas-server_*_arm64.deb ./tempestas-archive-keyring_*_all.deb ./tempestas-upgrade_*_all.deb
```

The install asks one question first, through debconf: **start a new system, or join an existing
one?** The default is to join, so an install with nobody to answer never makes a leader.

**Start a new system** on the first machine only. It asks nothing more, and:

1. configures Mosquitto in `/etc/mosquitto/conf.d/tempestas.conf`: `allow_anonymous false`, a
   listener on port 1883 on every interface, and the dynamic security plugin, which keeps the
   broker's logins in `/var/lib/mosquitto/dynamic-security.json` as salted hashes,
2. makes the broker's admin login once, kept only in `/etc/tempestas/broker-admin.options` as
   `0600 root`, which `mosquitto_ctrl -o` reads so the password never shows in a process list,
3. makes a login for the leader server, `tempestas-server`, and one for the agent on this machine,
   each with a role that allows what
   [Safety](../Safety.md#authentication-is-an-interlock-not-security) says it may do. The leader
   server's also reads every node topic, commands included, so it sees one sent by anyone else.
   The agent's login is its node name: `TEMPESTAS_NODE_ID` from `agent.env`, else `node_id` from
   `agent.toml`, else the host name. It must be lower-case letters, digits and `-`, and not
   `tempestas-server` or `tempestas-admin`, or the install stops and says so,
4. writes `server.env` as the leader on `mqtt://127.0.0.1:1883`, and `/etc/tempestas/agent.env`
   with the agent's node name and login, both `0600 root`, and restarts the agent if it is
   installed and its login changed,
5. points apt at this machine's own mirror in `/etc/apt/sources.list.d/tempestas.sources`, when the
   machine has no tempestas source yet and runs `tempestas-mirror`, as
   [Apt Mirror](Apt%20Mirror.md#pointing-a-machine-at-it) describes. An update does the same on a
   leader that never had one.

Every configure of a leader checks the broker's settings, roles and logins again, before it
restarts the server, so a retry or an update finishes what an earlier run left undone. It restarts
the broker only when its settings changed or the running broker does not accept the admin login,
and sets a password only when it changed, because setting one disconnects whoever holds it. An
`agent.env` that points at another broker was set up by hand, and is left alone. Roles are only
ever added to: Mosquitto 2.0's roles do not expand `%u`, so each node has its own, named
`tempestas-node-<node>`.

The broker runs only beside a running leader. A server left off by hand, or removed, has its
broker stopped and disabled too, unless a masked server is still running on it, and a configure
that fails and puts back a follower's `server.env` stops the broker it started. A join stops the
broker only once the server has restarted as a follower, so a demotion that fails leaves the
leader with its broker.

A broker set up by hand is never touched: by the install, the removal or the purge. It counts as
set up by hand when `tempestas.conf` lacks the install's first line, as elantris's does, or, with
no `tempestas.conf`, when another file is in `/etc/mosquitto/conf.d` or `mosquitto.conf` differs
from the package's. Starting a new system beside one changes nothing, asks again next time, and
says to join or move the settings aside. A controller that already leads on one
keeps its server's login there, and its agent as it is.

The agent's broker is the one it would use: `MQTT_URL` from `agent.env`, else `url` from
`agent.toml`'s `[mqtt]`, else `mqtt://127.0.0.1:1883`. An agent pointed anywhere else is left as
it is.

**Join an existing system** on every later machine. It is always a follower, and asks for the
system's broker URL and this server's broker username and password. It stops and disables this
machine's broker once the server follows. A join to this machine's own broker, `mqtt://127.0.0.1:1883`,
changes nothing and asks for the URL again, since that broker runs only while the controller leads.
It points apt at the leader's mirror, on the broker URL's host, when the machine has no tempestas
source yet and that mirror answers; otherwise it prints the source to write. Add hardware cannot add a follower yet
([#428](https://github.com/gregunderwood/tempestas/issues/428)), so make its login on the leader.
The role is made once per system, by these lines or by the leader's
[broker-login helper](#making-a-machines-login-while-the-leader-runs), so for a later follower skip
the `createRole` and `addRoleACL` lines:

```bash
sudo mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec createClient <host>-server
sudo mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec createRole tempestas-follower-server
sudo mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec addRoleACL tempestas-follower-server subscribePattern 'tempestas/v1/#' allow
sudo mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec addRoleACL tempestas-follower-server publishClientSend tempestas/v1/server/hello-request allow
sudo mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec addClientRole <host>-server tempestas-follower-server
```

Then, with no more input, both:

1. create the `tempestas` database and its role, with a generated password,
2. write `/etc/tempestas/server.env` as `0600 root`, and clear the broker password from debconf's
   database, so it is kept in one place,
3. back up and migrate, start the server, and wait for `/api/health` to report `"db":true`.

The broker URL, username and password may not contain spaces, quotes, backslashes or `$`, because
systemd's `EnvironmentFile` would not pass them on as typed. debconf asks again when one does, up
to three times, and the install then refuses it.

To change an answer later, run `sudo dpkg-reconfigure tempestas-server`. It offers what
`server.env` holds now, because that is what the controller runs, and an empty password keeps the
current one. It rewrites the settings it manages: `CONTROLLER_ROLE`, the `MQTT_*` ones,
`HARDWARE_DRIVER=mqtt` and the `DATABASE_*` ones. Every other line, such as `PORT`,
`AGENT_RELEASES_URL` or one added by hand, is kept as it is. It reads the file as systemd does,
enclosing quotes included, so a managed name with spaces around it or the `=` is still replaced,
never left behind to win. If the migration check or the restart then fails, or the run is
interrupted, the reconfigure fails and puts the previous `server.env` back, so no new role waits
for the server's next start. The server is restarted before it is enabled, so a failed restart
leaves it enabled or not as it was, though it may now be stopped. A first install that fails after
writing `server.env` keeps it, and the next configure, normally `dpkg --configure -a`, starts and
enables the server unless it is masked; `apt remove` abandons that retry. A new system needs
systemd running, to start its broker; without it the install writes nothing and says to reconfigure.

An install with nobody to answer, such as `DEBIAN_FRONTEND=noninteractive`, still succeeds. It
joins with no login, so it leaves the server unstarted and says to run `dpkg-reconfigure`. To
install unattended, give the answers first. They apply only to a machine with no `server.env` yet; on
a configured machine, `server.env` wins.

```bash
sudo debconf-set-selections <<'ANSWERS'
tempestas-server tempestas-server/system select new
ANSWERS
```

or, to join:

```bash
sudo debconf-set-selections <<'ANSWERS'
tempestas-server tempestas-server/system select join
tempestas-server tempestas-server/broker-url string mqtt://192.168.10.50:1883
tempestas-server tempestas-server/broker-username string <host>-server
tempestas-server tempestas-server/broker-password password <password>
ANSWERS
```

#### Making a machine's login while the leader runs

Only root can make a broker login, because only root can read the admin login in
`/etc/tempestas/broker-admin.options`. So the package ships a narrow root helper, shaped like
the [upgrade unit](Upgrades.md), that the running leader asks. [Add hardware](../Web%20App.md#adding-a-machine) calls it, through the
server's `BrokerLoginRequestService`, when a new machine exchanges its one-time code; see
[Join codes](../Safety.md#join-codes).

The new machine is told to reach the leader and its broker at `<host name>.local`. Set
`TEMPESTAS_LAN_HOST_NAME` in `server.env` when machines on the LAN find the leader by another name.
Nothing checks that the name resolves: a Pi on Raspberry Pi OS answers to it through `avahi-daemon`,
which `tempestas-server` does not install.
⚠ The code and the broker password cross the LAN in clear when the machine exchanges one for the other.

1. The server writes one line, `<request id> <make|replace|remove> <node|follower> <machine>`, to
   `/var/lib/tempestas-broker-logins/requests/request`. That folder and `passwords/` beside it
   are the `tempestas` user's, `0700`, inside a folder that is root's. The server's sandbox lets
   it write those two folders and nothing else outside its state.
2. `tempestas-broker-login.path` sees the file and starts `tempestas-broker-login.service`,
   which runs `/usr/lib/tempestas/broker-logins/run-broker-login` as root. The `tempestas` user
   cannot start, stop or restart either unit itself.
3. The helper moves the request out of the `tempestas` user's folder before reading it, so a run
   cannot loop or be swapped underneath. It makes, replaces or removes one login, and writes
   `status.json`, root's and `0644`, with the request, the login, the state (`made`,
   `replaced`, `removed`, `refused` or `failed`) and the reason.
4. For a login it made or replaced, it writes the new password to `passwords/<request id>`,
   `0600 tempestas`, before the status. The server reads it once and deletes it at once, and
   deletes any password left there by a request it stopped waiting for.

A node's login is the machine's name, the request's `<machine>`, with the role `tempestas-node-<name>`.
A follower server's is `<name>-server`, with the shared role `tempestas-follower-server`. The helper
makes either role when it is missing, with the permissions the install would give it, from
`/usr/lib/tempestas/broker-logins/broker-roles.sh`, which the install reads too. Removing a node's
login deletes its client and its role; removing a follower's keeps the shared role. Deleting a
client disconnects it, and replacing a password disconnects whoever holds the old one.

What it refuses, changing nothing, is in [Safety](../Safety.md#the-broker-login-helper). The
watcher is turned on by the first install that has it, and stays off if turned off by hand. A
removal stops it, and a purge forgets it and its folder.

On a leader, `sudo /usr/lib/tempestas/broker-logins/bench <mode> [machine]` leaves requests as the
`tempestas` user, in the same folder and form the server uses, and prints only login names and
outcomes. Its machine is `bench-test-machine` unless one is named, and it removes every login it made. It
refuses a machine whose name does not begin `bench-`, as it first removes any login it finds for its
machine, so it never disconnects a real machine.

- `make-replace-remove` makes the machine's node login, shows its client and role appear and that its
  password connects, replaces it so only the new password connects, and removes it. It then makes
  and removes the machine's follower login.
- `refusals` asks for each refused request and checks the broker's clients and roles are the
  same afterwards.
- `leak-check` shows the `tempestas` user cannot read the admin login or start the helper, makes
  and replaces logins, then looks for every password it was handed in the journal, `/var/log` and
  the helper's folder. It checks this controller's own server and agent logins are unchanged, and that
  the server is healthy.

#### Updating it

`apt install` of a newer package asks nothing: once `server.env` exists, the answers are in it.
It runs `tempestas-migrate@show`, as a deploy does. If migrations are pending it backs up and runs
them, then restarts the server. Only a run that writes `server.env` (the first configure or a
`dpkg-reconfigure`), or the retry of a first install that failed after that write, enables the
server. A masked unit outranks the retry, which counts for the next configure only: one that
leaves the server off, or runs without systemd, uses it up. So a server someone disabled and
stopped, or masked, stays that way through an update; it is migrated but not restarted, even if a
masked one is still running. Reconfiguring a disabled server turns it back on, and reconfiguring a
masked one fails.

A pending migration that cannot be reverted stops the update before it migrates or restarts
anything. The server process keeps running the old code it loaded, but the files on disk are
already the new version's, so its next restart, crash or reboot starts the new code on the old
schema. Decide soon: start `tempestas-migrate@run.service` deliberately, then finish with
`sudo dpkg --configure -a`, or run `dpkg-reconfigure` again if that was what stopped.

Each update records the migrations it applied in `/var/lib/tempestas/applied-migrations.json`. A
change of version first moves the previous record aside, as `applied-migrations-<old version>.json`,
and never over one already there, so a retried update keeps both. A reinstall or a reconfigure
moves nothing.

To go back a version, revert with the **newer** package still installed, because only its code
knows how to undo its own migrations:

```bash
sudo systemctl stop tempestas-server
sudo systemctl start tempestas-migrate@revert-applied.service
sudo apt install --allow-downgrades ./tempestas-server_<older version>_arm64.deb
```

Installing the older package without that revert starts old code on the newer schema, and nothing
checks for it.

`apt remove` stops and disables the server and keeps `server.env`. Installing again leaves it off,
whatever its role, because another controller may have been promoted meanwhile and two leaders would
both command; the install says to start it with `sudo systemctl enable --now tempestas-server`, after a
`dpkg-reconfigure` if it should no longer lead. **`apt remove` is not a demotion**: to take a
leader out of service, demote it first or purge it. `apt purge` deletes `server.env`, the debconf
answers and the admin login. When the broker is the install's, it also deletes its settings and
logins and an `agent.env` that pointed at it, and stops and disables Mosquitto rather than leave
it running on its anonymous defaults. Neither touches the database
or its backups, which hold the only copy of the history, nor `/var/lib/tempestas`, with its
migration records and agent bundles, nor the `tempestas` user, which the agent package shares.

### The hub

#### Building it

```bash
tools/build-hub-deb.sh                   # dist/packages/tempestas-hub_<version>_arm64.deb
tools/build-hub-deb.sh amd64             # the same for x86, which the checks run
npx nx run hub:package                   # build both, check the amd64 one under systemd and as an image
```

It builds the hub and hub-web with Nx and carries the same Node as the server, from the same cache.
Every release carries it for arm64 and amd64, at the product version.

The control file names the range of the [hub–site contract](Hub.md#the-hubsite-contract) it
serves, read from the built hub's `contract-range` command, so a machine can tell before installing
whether a hub will serve its sites. The field is in the release's signed `Packages`, and in the
mirror's:

```bash
apt-cache show tempestas-hub | grep X-Tempestas-Hub-Contract   # X-Tempestas-Hub-Contract: 1.0-1.1
```

#### What it installs

```
/usr/lib/tempestas-hub/node/bin/node              Node 22, its own copy, so it never depends on the server's
/usr/lib/tempestas-hub/hub/                       the hub bundle and its production node_modules
/usr/lib/tempestas-hub/hub-web/                   hub-web's pages, which the hub serves itself
/usr/lib/tempestas-hub/backup-database.sh         run as postgres by tempestas-hub-backup.service
/usr/lib/tempestas-hub/container-entrypoint.sh    migrates and starts the hub in a container, or runs the command given
/usr/sbin/tempestas-hub                           the owner's shell commands: invite, add-site, remove-site, grant-viewer
/usr/lib/systemd/system/tempestas-hub.service, tempestas-hub-migrate@.service, tempestas-hub-backup.service
```

It runs as its own `tempestas-hub` user, in `/var/lib/tempestas-hub`, which holds its record of
applied migrations. Backups go to `/var/backups/tempestas-hub`. It depends on nothing of the
server's, and nothing depends on it: it is on a machine only where someone installed it.

- **It recommends PostgreSQL, rather than depending on it**, so a container image installs it with
  `--no-install-recommends` and no database. On a machine, apt installs Debian's PostgreSQL with it, or
  uses the one the server brought. Bookworm's PostgreSQL 15 serves it.
- **It recommends `tempestas-upgrade`**, which installs the releases its
  [System page](Hub.md#the-system-page) asks for, and depends on `gpgv`, which checks them.
- **Its own database and role, `tempestas_hub`**, so the hub can never read or change the
  controller's. Its own user, so it cannot read `/var/lib/tempestas` either. Its OOM score is above
  the server's, so on a machine short of memory it is stopped before anything that switches a relay.

#### Installing it on a machine

```bash
scp dist/packages/tempestas-hub_*_arm64.deb <host>:
ssh <host> sudo apt install ./tempestas-hub_*_arm64.deb
```

It asks nothing. The install creates the user, the database and its role with a generated
password, and writes `/etc/tempestas/hub.env` as `0600 root`, with a generated `HUB_SESSION_KEY`,
`PORT=7100`, `HUB_PUBLIC_ORIGIN=http://localhost:7100` and Google as the issuer. It backs up and migrates the database. The hub refuses to boot without its owner and
sign-in client, so until those are set it is installed but not started, and the install says
which are missing:

```bash
sudoedit /etc/tempestas/hub.env          # add HUB_OWNER_EMAIL, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET
sudo systemctl enable --now tempestas-hub
sudo tempestas-hub invite <email>
sudo tempestas-hub add-site <slug> <leader address> <display name>
sudo tempestas-hub grant-viewer <slug> <email>
```

`sudo tempestas-hub remove-site <slug>` takes a site away again, as
[Removing a site](Hub.md#removing-a-site) describes.

A `hub.env` written before the install is kept, and only what it lacks is added, so an
unattended install can give the settings first, and the hub then starts and is enabled at once.
Every configure rewrites only the `DATABASE_*` lines, from the password already there, and leaves
the file as it is when nothing changed.

It serves the LAN and the tailnet on port 7100, with no web server in front of it: `/api` is the
hub's, and every other path is hub-web's. **Signing in works only at `http://localhost:7100`**,
on the machine or through `ssh -L 7100:127.0.0.1:7100 <host>`, as
[Hub](Hub.md#on-a-machine-of-your-own) explains. Public access stays with tempestas.app. With nothing in front, the hub trusts an
`X-Forwarded-For` only from this machine, so no LAN client can pick its own throttle bucket. A
proxy elsewhere goes in `HUB_TRUSTED_PROXIES`, in Express's `trust proxy` form, as the compose
file's `loopback, uniquelocal` for Caddy.

**Without systemd or without PostgreSQL**, as in a container image's build, the install creates the
user and its folder and stops there: nothing is migrated, enabled or started, and no `hub.env` is
written. In a container, its settings come from the environment, and
`/usr/lib/tempestas-hub/container-entrypoint.sh` migrates and then runs the hub; given a command,
such as `node main.js migrate:run`, it runs that instead. Whoever runs the container backs up
before each release, as nuwa does. Build the image from a release's apt source, with the
repository root as the context, which the Dockerfile's `.dockerignore` cuts down to the release
key:

```bash
docker build --build-arg TEMPESTAS_HUB_VERSION=<version> \
  --build-arg TEMPESTAS_APT_SOURCE='deb [signed-by=/usr/share/keyrings/tempestas-release-key.asc] <apt source> ./' \
  -f deploy/hub/hub-from-release.Dockerfile .
```

#### Updating it

`apt install` of a newer package asks nothing. As the server's does, it runs
`tempestas-hub-migrate@show`, and when migrations are pending it backs up and runs them, then
restarts the hub and waits for `/api/health` to report `"isDatabaseReachable":true`. A hub
disabled and stopped, or masked, by hand stays that way through an update; it is migrated but not
restarted. A change of version first moves the previous record of applied migrations aside, as
`applied-migrations-<old version>.json`, never over one already there.

To go back a version, revert with the **newer** package still installed:

```bash
sudo systemctl stop tempestas-hub
sudo systemctl start tempestas-hub-migrate@revert-applied.service
sudo apt install --allow-downgrades ./tempestas-hub_<older version>_arm64.deb
```

`apt remove` stops and disables the hub and keeps `hub.env`; installing again leaves it off until
`sudo systemctl enable --now tempestas-hub`. `apt purge` also deletes `hub.env`. Neither touches the
database or its backups, which hold every invitation and grant, nor the user.

## Pitfalls

- **A hand-installed unit in `/etc/systemd/system` overrides the package's.** elantris and patji
  have one for the agent, and elantris has the server's, migrate and backup units too. The server
  package refuses to configure while systemd loads any of its units from elsewhere, and names the
  file. The agent package does not check yet, so moving a node onto it must remove that unit
  first.
- **The install's own restarts would count against the server's start limit.** Five starts in
  five minutes is the crash-loop guard, and a few reconfigures reach it, so the install resets
  the count before each deliberate restart.
- **typeorm loads its driver by name, so Nx cannot see it.** The server passes `pg` to typeorm
  itself, which is what puts it in the generated `package.json`. Without that, the package's modules
  have no Postgres driver at all.
- **debconf talks to the install script over its stdout.** A `db_get` inside `$(...)` captures the
  protocol instead of the answer, so the script calls it directly and reads `$RET`. It calls
  `db_stop` before starting any service, or the install waits on the service holding that pipe.
- **The server check boots systemd in its container**, privileged and in a cgroup namespace of
  its own, because the install's real work happens in units. In the host's namespace, systemd
  never finishes booting on GitHub's runners. It mounts the package under `/srv`: systemd
  mounts a fresh `/tmp` at boot and hides anything mounted there.
- **Ubuntu confines `/usr/sbin/mosquitto` with an AppArmor profile, and Debian does not.** The
  profile, from Ubuntu's `apparmor` package, lets the broker read its config and `mosquitto.db`
  only, so it denies the dynamic security file and the admin login is refused. It reaches into the
  privileged bench container too, so the server check runs a copy of the binary from
  `/usr/local/sbin`. Raspberry Pi OS runs no AppArmor (taldain's kernel has only `capability`),
  and trixie's `apparmor` ships no such profile. A new system on an Ubuntu host would need
  `/var/lib/mosquitto/dynamic-security.json rw,` and the same for `.new` in
  `/etc/apparmor.d/local/mosquitto`.
- **The agent's bench check runs the unit under systemd on trixie only.** Its plain bookworm and
  trixie containers prove the install, the user, the imports, the settings round trip and the
  removal without systemd; the trixie systemd container proves the unit's state directory and its
  restart into new settings. No container has a GPIO chip, so claiming real lines is for a machine.
- **The packaged unit names no `SupplementaryGroups`.** Naming a group the board lacks fails the
  start with status 216/GROUP, so the install adds the user to whichever of `gpio` and `i2c`
  exist, and systemd applies the user's own groups. The hand-deployed unit still names both,
  since Raspberry Pi OS has them.
- **Bookworm's systemd names a package's units by `/lib/systemd/system`**, a link to `/usr/lib`, so
  the hub's check that its units come from the package resolves the path first. The server's check
  does not, which matters only once the server installs on bookworm; today it needs PostgreSQL 17,
  which bookworm's own archive lacks, so its check and the hub's server-beside steps run on trixie.
- **Running Python as root leaves `__pycache__` beside the code.** The `prerm` removes it, so a
  removal leaves no directory behind.

## When to update this file

When a package is added, when what a package installs or where it installs it changes, or when the
way a machine gets packages changes.
