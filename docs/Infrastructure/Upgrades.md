# Upgrades

## What it is

An **upgrade** is the app asking a machine to install one version of a tempestas package, or to move
every tempestas package it has to one release. The server restarts partway through its own
upgrade, and installing a package runs as root, so neither the server nor the agent installs
anything itself. They leave a request, and a root unit from the **`tempestas-upgrade`** package
installs exactly that version, or that release's versions, from the machine's apt sources, which on the
LAN is the [Apt Mirror](Apt%20Mirror.md), and writes how it went.

The `tempestas` user, which the server and the agent run as, can leave a request and read the
outcome. So can the hub's own user, `tempestas-hub`, for a whole release only. Neither can start,
stop or restart any unit, or write anything root reads except its own request. apt checks every package against the release key, as for any `apt install`, so the
unit installs nothing the release key did not sign.

`tempestas-agent` and `tempestas-server` depend on the package, so every tempestas machine has it, and
the server at a version that takes release requests. The Nodes-page button is built on the one-package
request; the System pages on a leader and on the hub move a whole machine with a release request, first
upgrading a unit that predates them.

## Key files

- [../../apps/upgrade/packaging/run-upgrade](../../apps/upgrade/packaging/run-upgrade) — what the unit runs: takes the request, checks it, runs apt, writes `status.json`
- [../../apps/upgrade/packaging/](../../apps/upgrade/packaging/) — the unit, the path unit that starts it, and the install scripts
- [../../tools/build-upgrade-deb.sh](../../tools/build-upgrade-deb.sh) — builds `tempestas-upgrade_<version>_all.deb`
- [../../tools/check-upgrade-deb.sh](../../tools/check-upgrade-deb.sh) — proves it on bookworm and trixie under systemd: upgrades, release requests, refusals, tampering, what the `tempestas` user cannot do, removal and purge
- [../../libs/release-source/](../../libs/release-source/) — reads which release a machine's apt source offers, from its signed index; shared by the server and the hub
- [../../libs/machine-upgrade/](../../libs/machine-upgrade/) — what an app on a host needs to follow and ask for an upgrade: its settings, dpkg's and the unit's status, the request files and their refusals, and the names and addresses the host knows itself by, which Add hardware reads too; shared by the server and the hub
- [../../apps/server/src/app/system/](../../apps/server/src/app/system/) — the server's release status, read in the background, Sync now, and the upgrade request
- [../../libs/system-upgrade/](../../libs/system-upgrade/) — the release request line, the lights guard and an upgrade's progress, shared by the server, the web app and the hub
- [../../libs/upgrade-ui/](../../libs/upgrade-ui/) — the progress tracker, the notes and the words both System pages share
- [../../tools/lib/stand-in-upgrade-unit.mjs](../../tools/lib/stand-in-upgrade-unit.mjs) — a stand-in for the unit on the e2e stack, which restarts the stack's server or its hub, and answers as v0.4.0's unit while the stand-in machine has it
- [../../packaging/release-notes/](../../packaging/release-notes/) — what a release's notes say ahead of GitHub's, such as how a v0.4.0 machine moves to v0.5.0

## How it works

### Asking for an upgrade

The request is one line, written as the `tempestas` user to
`/var/lib/tempestas-upgrade/requests/request`:

- **`<request id> <package> <version>`** installs one version of one package, as the Hardware page
  asks for an agent;
- **`<request id> release <release>`** moves every tempestas package already on the machine to the
  versions that release lists, such as `system-7 release 0.4.0`, in one apt run, so the server
  never restarts between two packages of one release.

Write it beside that name and rename it into place, so the unit never reads half a request:

```bash
printf 'nodes-page-42 tempestas-agent 1.6.0\n' >/var/lib/tempestas-upgrade/requests/request.partial
mv /var/lib/tempestas-upgrade/requests/request.partial /var/lib/tempestas-upgrade/requests/request
```

`tempestas-upgrade.path` sees the file and starts `tempestas-upgrade.service`, which first moves
the request out of the `tempestas` user's folder and reads it once into a copy only root can
change. A request written while one is running waits for that run to finish.

### Asking from the System page

`POST /api/system/upgrade` with `{ "release": "0.5.0" }` is the System page's
[Upgrade button](../Web%20App.md#the-system-screen). The server leaves one release request,
`system-<uuid> release <release>`, in `/var/lib/tempestas-upgrade/requests/request`, written beside
it and renamed into place, and answers:

- **202** with the request id, the release and `requestedAt`. The request shows in the release
  status as `pendingUpgrade` until the unit takes it.
- **400** for anything but a release version, checked against the unit's own pattern, so nothing
  the unit would refuse for its form, and nothing with a space or a path, is ever written.
- **409** `UPGRADE_BLOCKED_BY_LIGHTS` while any `lights` device is on, naming each one: an HPS
  lamp that drops out during the restart needs about 15 minutes to restrike. It is checked on the
  server when the request comes, not only in the page. It reads this controller's own devices, so on a
  follower it misses a light added on the leader since
  ([Safety](../Safety.md#commands-come-from-the-leader-only)).
- **409** `UPGRADE_ALREADY_REQUESTED` while a request waits in the folder, whoever left it, or while
  `status.json` says `installing`. An `installing` older than 35 minutes, a little past the unit's
  30-minute limit, was left by a power cut, and does not hold up a new request. The server judges
  that by its own clock and says so in the release status's `isUpgradeRunning`, so a browser whose
  clock differs from the controller's never decides it.
- **503** `UPGRADE_UNAVAILABLE` when the folder is missing or the server cannot write to it.

On a machine whose unit predates release requests the first line it leaves is the unit step instead,
as the next section says, and it answers 202 with that step's id in `unitRequest`, or:

- **409** `UPGRADE_UNIT_TOO_OLD` for a release other than the one the source offers, the only one
  whose `tempestas-upgrade` the server knows; a newer unit would refuse an older release as going
  back.
- **503** `UPGRADE_UNAVAILABLE` when the source's index lists no `tempestas-upgrade`.

The server checks only the request's form and its own guards. Whether the source lists the release,
whether it would take a package back, and every other check below is the unit's, so a release the
mirror does not hold is accepted here and refused in `status.json`. The server's unit may write to
this folder and the Sync now folder and nowhere else outside its state, with `ReadWritePaths=-`, and
`tools/check-server-deb.sh` checks both that and the answers above from inside the sandbox. The
`tempestas` user still cannot start, stop or restart a unit, or name a package in a release request.

While the unit runs, apt restarts the server and the agent. Each claimed line on this controller's
agent falls to its fail-safe level while the agent restarts, and a node elsewhere holds its lines until
its dead-man, as for any server restart ([Safety](../Safety.md#layer-2--node-side-dead-man)).

### Asking from the hub

A hub on the machine asks in the same folder, as its own `tempestas-hub` user, from
[its System page](Hub.md#the-system-page). Where that user exists, beside a unit that holds the hub
to releases, the folder is `1770 tempestas:tempestas-hub`, and elsewhere `0700 tempestas`: whichever
of the two packages is installed second opens it. It is sticky, so neither user can replace or
remove the other's request, and the hub's user never joins the server's group. When the upgrade unit
comes after the hub, its install restarts the hub once, since a sandbox sees a folder made after it
started as read-only. The hub takes its own request back when the unit has not taken it within 90
seconds, and leaves the server's alone.

The unit takes only `<request id> release <release>` from the hub's user and refuses one that names
a package, judging by who owns the file. Its package says so, as `X-Tempestas-Hub-Requests:
release-only`. The units up to 0.6.0-rc.1's have no such rule, and would take the hub's request for
a single package, so the hub's install leaves their folder `0700 tempestas`. The hub's page then
says to upgrade the unit by hand, as it does for one that predates release requests, rather than
taking that step itself, and installing the newer unit opens the folder.

### A machine whose unit predates release requests

v0.4.0's unit, and every one before it, reads `system-7 release 0.5.0` as a request for a package
named `release`, and refuses it with "Only a tempestas package can be upgraded." before apt runs,
so nothing changes. The first unit that takes a release request is `0.5.0~rc.1`, and
`tempestas-server` depends on at least that one, so installing it brings the unit up in the same
apt run. The agent's dependency stays unversioned: v0.5.0 ships the same agent, 1.6.1, as v0.4.0,
and a machine running only an agent is moved by the Hardware page's one-package requests, which every
unit takes.

The server reads the machine's `tempestas-upgrade` from dpkg's status, `/var/lib/dpkg/status`, which
it only reads, again only once dpkg has rewritten it, and reports it in the release status as
`upgradeUnit`: its version and whether it `predatesReleaseRequests`. A version it cannot read
counts as new. For a unit older than `0.5.0~rc.1`, `POST /api/system/upgrade`:

1. checks the request's form, the lights and that no upgrade is under way, as for any request;
2. leaves **`<id>-unit tempestas-upgrade <version>`**, with the version the machine's signed index
   lists for the release, which every unit takes. The unit upgrades itself and restarts no
   tempestas service, so relays never pass through their fail-safe levels for this step;
3. keeps the release to ask for in memory, shown as `unitFirstUpgrade` in the release status, and
   every five seconds reads `status.json`. Once it says the unit step is `installed`, the server
   checks the lights again and that the folder is empty, then leaves **`<id> release <release>`**,
   and the upgrade goes on as any release request. `unitFirstUpgrade.isReleaseRequested` is then
   true, and the server keeps it until `status.json` names the release request, so no status shows
   the unit step installed with the release neither waiting nor asked for;
4. sends nothing more after a unit step that is `refused` or `failed`, whose reason `status.json`
   keeps. When lights came on, or another request was left meanwhile, it holds: the release is not
   asked for, and `unitFirstUpgrade.heldReason` says why, until the next press.

A server restarted between the steps forgets the second one. The machine is then left with the new
unit and the release it ran, and the next press asks for the release at once. The `body`'s
`shouldUpgradeUnitFirst: true` asks for the unit step when the server could not read the unit's
version, which is what the System page sends after a unit refused a release request with v0.4.0's
reason. A version it can read decides instead, so a unit upgraded by hand since then gets the
release request at once.

By hand, on a controller whose server has no System page, the same two requests move it, one after the
other, each written as the `tempestas` user and renamed into place as above:

```bash
leave_request() {
  sudo -u tempestas sh -c "printf '%s\n' '$1' >/var/lib/tempestas-upgrade/requests/request.partial &&
    mv /var/lib/tempestas-upgrade/requests/request.partial /var/lib/tempestas-upgrade/requests/request"
}
leave_request 'move-unit tempestas-upgrade 0.5.0'
cat /var/lib/tempestas-upgrade/status.json   # wait for "state": "installed"
leave_request 'move-machine release 0.5.0'
```

`v0.5.0`'s release notes open with these, from
[../../packaging/release-notes/v0.5.0.md](../../packaging/release-notes/v0.5.0.md).

### What it refuses

The unit refuses, before apt runs:

- anything but one line of printable text, at most 256 bytes, in a plain file: not a link, a
  folder or a second name for another file;
- a request id other than letters, digits and dashes;
- a package other than `tempestas-agent`, `tempestas-server`, `tempestas-mirror`, `tempestas-hub`,
  `tempestas-network-watchdog`, `tempestas-upgrade` and `tempestas-archive-keyring`, or one not
  installed on the machine: an upgrade installs nothing new, and a package removed but not purged
  counts as not installed. One apt left part-way, half-configured or unpacked, still counts as
  installed, so a failed install can be replaced or gone back from;
- a version that is not a tempestas version, which `dpkg --validate-version` must also accept: no
  epoch, no revision, no spaces, no path, and no trailing `+` or `-`, which apt would read as
  "install" or "remove" and then install another version than the one checked;
- any package but `tempestas-agent` going back to an older version. A node returns to the agent it
  had, but a server needs its migrations reverted with the newer package still installed
  ([Packages](Packages.md#updating-it) says how), and the unit and the keyring must not return to
  a version with a fault or a key since fixed.

A release request is refused, too, for:

- a release that is not a release version (one looks like `0.4.0` or `0.4.0-rc.1`);
- a release the machine's tempestas source does not list;
- a release with no version of a package the machine has, or of a tempestas package its versions need;
- a release that would take any package but `tempestas-agent` back to an older version. An older
  release is refused this way, by the first package it would take back, the server first.

### Which versions a release means

The mirror serves only the newest release's index, which also lists the releases kept before it.
Each package's file sits under `pool/v<release>/` of the release that first carried that version: a
release that leaves a package unchanged lists the earlier release's file, as v0.4.0 lists
`tempestas-agent` 1.6.1 only under `pool/v0.3.0/`. So a release's version of a package is its
newest version under that release's folder or an earlier one's, where a final release counts only
final ones, as the mirror keeps them. The unit reads these from the tempestas source's `Packages`
only after `apt-get update` has checked it against `InRelease`. A package installed on the machine but
not in the tempestas packages above is left alone. A tempestas package not on the machine is added
only when one of the release's versions depends on it, and then at the release's version, not the
source's newest: the unit asks apt with `--simulate` what it would install, pins each such package
to the release, and lists it in `status.json` with an empty `previousVersion`.

### What it runs

It refreshes only `/etc/apt/sources.list.d/tempestas.sources`, so a machine whose only way out is the
mirror does not fail on Debian's sources, and stops on any error there. Another apt, such as
`apt-daily` or unattended-upgrades, may hold apt's locks; the unit waits up to ten minutes in all
for them. Then it runs `apt-get install --no-remove --allow-downgrades <package>=<version>`, with
every package of a release in one run, keeping existing settings files. A changed `Packages`, an
`InRelease` not signed by the release key, or a package whose hash does not match stops apt, and
the installed version stays.

### Reading the outcome

`/var/lib/tempestas-upgrade/status.json` is root's and readable by everyone:

```json
{
  "request": "nodes-page-42",
  "package": "tempestas-agent",
  "version": "1.6.0",
  "state": "installed",
  "reason": "",
  "previousVersion": "1.5.9",
  "installedVersion": "1.6.0",
  "updatedAt": "2026-12-07T06:45:26Z"
}
```

A release request's status names the release and, per package, the version it had, the release's
version and the one installed now:

```json
{
  "request": "system-7",
  "release": "0.4.0",
  "state": "installed",
  "reason": "",
  "packages": [
    { "package": "tempestas-server", "previousVersion": "0.3.0", "version": "0.4.0", "installedVersion": "0.4.0" },
    { "package": "tempestas-agent", "previousVersion": "1.6.1", "version": "1.6.1", "installedVersion": "1.6.1" }
  ],
  "updatedAt": "2026-12-22T06:45:26Z"
}
```

A package's `version` is empty until the release's versions are read, and its `installedVersion`
is empty while apt has it only part-way.

`state` is `installing` while apt runs, then `installed`, `failed` (apt stopped; `reason` is its
first error, or the run was stopped, timed out after 30 minutes or was killed) or `refused`
(`reason` says why). A refused request's fields stay empty from the first one that did not pass, so
the file never repeats what was refused. `journalctl -u tempestas-upgrade` shows apt's full
output. Only a power cut mid-run leaves `installing` behind, until the next request.

### What a machine can upgrade to

A release on GitHub that the machine's mirror has not synced yet cannot be installed, so the server
learns what is available from the source apt installs from, never from GitHub. Every five minutes
it reads its tempestas apt source, `/etc/apt/sources.list.d/tempestas.sources`:

1. `InRelease` from the source's URI, checked with `gpgv` against
   `/usr/share/keyrings/tempestas-archive-keyring.gpg`, as apt checks it;
2. `Packages`, checked against the hash the signed `InRelease` gives;
3. the newest release tag under `pool/`, and for each package the highest version for this machine's
   architecture, which is what apt would install;
4. beside a mirror's `release/`, its `release-notes.json` and `sync-status.json`, described in
   [Apt Mirror](Apt%20Mirror.md#what-a-machine-reads-beside-the-release).

With the version it runs and the last outcome in `status.json`, that is the machine's **release
status**, in `GET /api/health` as `release` and pushed over the socket in `system:status` (see
[Realtime](Realtime.md)). `isNewerAvailable` is true only when both versions are known and the
source's is newer by semantic version order; a build from a checkout, such as `0.4.0+3.gec887cd`,
counts as `0.4.0`.

**A problem is read again before it is reported.** `InRelease` and `Packages` are two requests, so
a mirror that finishes a sync between them gives a pair that does not match, though both are good.
When a problem follows a good reading, the status keeps that whole earlier reading and the source is
read again on each of the next three refreshes. Those come every five seconds, or sooner when an
upgrade request, or on the hub a change in a site's health, refreshes the status between ticks. A
problem that outlasts them is reported, and reads go back to every five minutes. With no good
reading to keep, as just after a start, the problem is reported at once and still read again. Every
read makes the same checks. The hub does the same.

Reading installs and upgrades nothing. A source that cannot be read, a signature that does not
check out or a mirror whose sync failed is reported, with the reason in `sourceProblem` or
`mirrorSync`, and logged once until it clears. It never holds up the server's start or the rules
loop, which do not wait on it, and never makes the health verdict `degraded`: a mirror that cannot
reach GitHub is not a greenhouse in trouble. A mirror that keeps serving an older release because
its syncs fail shows its last good sync time beside `failed`, never as up to date.

The server reads these from its settings, which a stand-in can move: `TEMPESTAS_APT_SOURCE_FILE`,
`TEMPESTAS_ARCHIVE_KEYRING`, `TEMPESTAS_UPGRADE_STATUS_FILE`, `TEMPESTAS_UPGRADE_REQUESTS`,
`TEMPESTAS_MIRROR_SYNC_REQUESTS`, `TEMPESTAS_SYSTEMD_UNIT_LINKS`, `TEMPESTAS_DPKG_STATUS_FILE`
and `TEMPESTAS_PACKAGE_ARCHITECTURE`. A server run from a checkout has no `product-version` file, so it
takes the version it runs from `TEMPESTAS_STAND_IN_RUNNING_RELEASE`, which a packaged server never
reads. The showcase app and `tools/e2e-stack.sh` point them at
[../../tools/lib/stand-in-release-source.mjs](../../tools/lib/stand-in-release-source.mjs), which
signs an index with a throwaway key, moves to its next release on `POST /stand-in/next-release`,
serves a listed one on `POST /stand-in/serve/<release>`, and writes a dpkg status that lists only
`tempestas-upgrade`, at `STAND_IN_UPGRADE_UNIT_VERSION` or the newest release's version, which
`POST /stand-in/old-upgrade-unit` puts back to `0.4.0`.
The e2e stack runs its server under
[../../tools/lib/stand-in-upgrade-unit.mjs](../../tools/lib/stand-in-upgrade-unit.mjs), which takes a
release request, writes `installing`, restarts the server, or on the hub's stack the hub, onto a release the source serves and
writes `installed`, or refuses one it does not serve. While that dpkg status lists v0.4.0's unit it
answers as that unit did: it refuses a release request with v0.4.0's reason, and takes
`<id> tempestas-upgrade <version>`, after which it takes release requests. The showcase app has no
stand-in unit, so a request it accepts stays waiting; its `web-old-unit` app starts with v0.4.0's
unit in the dpkg status.

### Sync now

`POST /api/system/sync-now` asks this host's mirror to sync at once rather than at its next timer,
so a release tagged a minute ago can be offered now. Like an upgrade, the server only leaves a
request, `/var/lib/tempestas-mirror-sync/requests/request`, and a root unit from the mirror package
takes it, as described in [Apt Mirror](Apt%20Mirror.md#sync-now). It answers:

- **202** with `requestedAt` once the request is left. The server then reads its source every five
  seconds until the mirror records a sync that started after it, for up to three minutes.
- **409** `SYNC_ALREADY_REQUESTED` while an earlier request still waits to be taken.
- **503** `SYNC_NOW_UNAVAILABLE` on a host with no mirror, or whose apt source reads another machine's
  mirror, such as a follower, rather than leaving a request nothing will read. Also while the
  mirror's timer or its Sync now watcher is turned off by hand, which the server reads from their
  links in `/etc/systemd/system`, so turning them back on with `systemctl enable --now` is enough;
  and when the server cannot write the folder. The server's unit may
  write there and nowhere else outside its state, with `ReadWritePaths=-`, so a mirror installed
  after the server started needs `systemctl restart tempestas-server` once before Sync now works,
  as the mirror's install says.

### Installing it

The agent and server packages depend on it, so it comes with them, from the mirror or beside them
from a release's files. The package turns the path unit on when first installed. Removing it stops
the path unit and keeps its state; purging it deletes `/var/lib/tempestas-upgrade`.

### Checking it

```bash
npx nx run upgrade:package
```

It builds the package and runs `tools/check-upgrade-deb.sh` on bookworm and trixie under systemd,
with no route out but a repository on the machine signed by a throwaway key. To check a request left
during a run, it holds the first run's install open with a file on the machine until the second
request is in place, so the check does not depend on how long an install takes.

## Pitfalls

- **The state folder is root's on purpose.** `/var/lib/tempestas` belongs to the `tempestas` user,
  who could swap a folder in it for a link that root would then write through. Only
  `/var/lib/tempestas-upgrade/requests/` is the `tempestas` user's.
- **A refused request is not a failed unit.** The unit records it in `status.json` and exits
  cleanly, so the path unit keeps watching. The unit has no start limit, for the same reason: five
  quick refusals would otherwise leave the path unit failed until someone restarted it.
- **apt keeps an index it has verified.** A mirror serving a changed `Packages` under an unchanged
  `InRelease` is not refused, it is never fetched: apt installs from the index it already checked.
- **A machine with the bench source can be upgraded to a bench build.** The unit installs from every
  source the machine has, and the [bench source](Apt%20Mirror.md#bench-builds) is unsigned. Only bench
  machines have it.
- **It upgrades itself.** A request for `tempestas-upgrade`, or a release that moves it, runs from
  the old copy to the end; the new copy answers the next request.
- **A release that fails partway leaves apt's usual state.** apt unpacks every package before it
  configures them, so a failed release can leave some packages on the new release and one
  half-configured; `status.json` shows each. Asking for the release again finishes it once the
  fault is fixed.
- **A refused release request still refreshes the index.** The unit can only read the release's
  versions from an index apt has checked, so it runs `apt-get update` on the tempestas source first;
  no package changes.

## When to update this file

When the request's format, the packages it may name, which unit first takes release requests, how a release's versions are read, the state
folder, `status.json`, or what the unit runs change; and when how the server reads what its source
offers, its release status, Sync now or the upgrade request change.
