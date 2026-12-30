# Apt Mirror

## What it is

The **apt mirror** is one machine on the LAN that fetches each signed [release](Releases.md) from
GitHub, checks every file against the release key, and serves it over HTTP. Every other machine points
apt at it, so it installs and upgrades tempestas with plain `apt`, and only the mirror needs a
route to GitHub.

The mirror signs nothing and holds no key. It copies what the release published, byte for byte,
and each machine checks the signature again with its own keyring. A mirror that serves a changed file,
whether by a fault or an attacker, is refused by apt on the machine.

It is its own package, `tempestas-mirror`, so it does not wait for the leader to run the server
package. The leader is where it will run by default; until then it runs on taldain.

## Key files

- [../../apps/apt-mirror/src/tempestas_mirror/](../../apps/apt-mirror/src/tempestas_mirror/) — the mirror: the sync, the index it reads and writes, the bench builds
- [../../apps/apt-mirror/packaging/](../../apps/apt-mirror/packaging/) — its units, settings and install scripts
- [../../apps/apt-mirror/packaging/write-join-command](../../apps/apt-mirror/packaging/write-join-command) — what root runs before the mirror serves or syncs: reads the leader's name and port, and has the mirror write `/join`
- [../../apps/apt-mirror/src/tempestas_mirror/join-command.sh](../../apps/apt-mirror/src/tempestas_mirror/join-command.sh) — what `/join` does on a new machine
- [../../tools/check-join-command.sh](../../tools/check-join-command.sh) — proves in Docker that the one command joins a clean machine to a leader installed from the packages
- [../../tools/build-mirror-deb.sh](../../tools/build-mirror-deb.sh) — builds `tempestas-mirror_<version>_all.deb`
- [../../tools/check-mirror-deb.sh](../../tools/check-mirror-deb.sh) — proves it in Docker: machines with no route out install, upgrade and go back, and every tampering is refused
- [../../tools/check-lan-mirror.sh](../../tools/check-lan-mirror.sh) — proves a real mirror: machines whose only way out is its port install, upgrade and go back
- [../../packaging/apt-source/apt-source.sh](../../packaging/apt-source/apt-source.sh) — the apt source a machine points at a mirror with, which the server's and the mirror's installs write
- [../../tools/check-apt-source.sh](../../tools/check-apt-source.sh) — proves in Docker that a new system's install points apt at its own mirror, and a machine that joins at the leader's
- [../../tools/write-mirror-source.sh](../../tools/write-mirror-source.sh) — prints the apt source that points a machine at the mirror
- [../../tools/build-apt-index.sh](../../tools/build-apt-index.sh) — the release workflow's step that writes a release's `Packages` and `Release`
- [../../tools/fetch-earlier-releases.sh](../../tools/fetch-earlier-releases.sh) — downloads and checks the earlier releases a new index keeps listing
- [../../tools/mirror-tool.sh](../../tools/mirror-tool.sh) — runs the mirror's command line from the checkout
- [../../apps/apt-mirror/packaging/take-sync-request](../../apps/apt-mirror/packaging/take-sync-request) — what root runs for Sync now: takes the request, checks it, starts the sync

## How it works

### What a release carries for apt

Each release holds a flat apt repository beside its packages: a `Packages` index and an
`InRelease` signed with the release key, which gives the hash of `Packages`. `Packages` lists this
release's packages and those of the two newest earlier releases of the same kind, each under
`pool/<tag>/`, so a machine can go back a release from the mirror with no network. A final release
keeps only final ones; a pre-release keeps pre-releases too.

Builds are not byte for byte reproducible, so a release that rebuilds a package version an earlier
release carries, such as an agent that did not change, takes the earlier release's file in place
of its own before `SHA256SUMS` is written again. Every package in the release is in its index, and
the final releases never give one version two hashes. A final release does not keep its release
candidates, so a mirror serving pre-releases may offer a version from both with different bytes;
apt takes them as the same version.

The `build` job writes the index, after downloading the earlier releases and checking each against
the committed key. It refuses while an earlier tag it would keep is not yet a public release, so an
index never leaves one out. `publish` signs it as `InRelease`, and refuses a `Packages` with no `Release`
beside it. A branch build's index has no earlier releases and no signature.

### What the mirror does

`tempestas-mirror-sync.timer` runs the sync two minutes after boot and every four hours. The sync:

1. reads the GitHub Releases list and picks the newest final release with an apt index, or the
   newest of any kind when pre-releases are turned on;
2. downloads its `InRelease` and `Packages`, checks `InRelease` with `gpgv` against
   `/usr/share/keyrings/tempestas-archive-keyring.gpg`, and checks `Packages` against it;
3. checks the signed index belongs where the unsigned Releases list put it: it must list packages
   from the release it was chosen as, none from a pre-release unless pre-releases are turned on,
   and it must be signed no earlier than the index served now;
4. downloads every package `Packages` lists that it does not already hold, from the release its
   path names, and checks each against its hash. It downloads only from GitHub's release
   downloads, and stops any file larger than its signed size;
5. builds a new folder of exactly those files and switches the served `release` link to it in one
   rename, so apt never sees half a release;
6. deletes every file the new index does not list.

Anything that does not check out stops the sync with `REFUSED:` and a non-zero exit, and the mirror
keeps serving what it had. A sync that cannot reach GitHub stops with `FAILED:` and the URL, and
tries again on the next timer. `journalctl -u tempestas-mirror-sync` shows each run.

Each run records how it went in `sync-status.json`, and a run that serves a release, or finds it
already served, writes that release's notes from GitHub as `release-notes.json`; see below.

`tempestas-mirror-http.service` serves `/var/lib/tempestas-mirror/www` on port 8642, with
Python's own HTTP server: the files are public and every machine checks them, so it needs no more. It
can read the mirror's folder but not write to it.

```
/var/lib/tempestas-mirror/www/release/              the release apt reads: InRelease, Packages, pool/<tag>/*.deb
/var/lib/tempestas-mirror/www/sync-status.json      how the last sync went
/var/lib/tempestas-mirror/www/release-notes.json    the served release's notes, unsigned
/var/lib/tempestas-mirror/www/bench/                branch builds added by hand, unsigned
/var/lib/tempestas-mirror/store/                    every package the served index lists, checked
/var/lib/tempestas-mirror/generations/              the folder the release link points at
/var/lib/tempestas-mirror-sync/requests/            where the tempestas user, and a hub's, leaves a Sync now
```

### What a machine reads beside the release

A machine's server reads which release its source offers from the signed index, as
[Upgrades](Upgrades.md#what-a-machine-can-upgrade-to) describes, and two records the mirror serves
beside `release/`:

```json
{
  "outcome": "failed",
  "message": "Could not download https://api.github.com/repos/gregunderwood/tempestas/releases?per_page=100: <urlopen error [Errno -3] Temporary failure in name resolution>",
  "attemptedAt": "2026-12-22T20:00:00Z",
  "lastSyncedAt": "2026-12-22T16:00:00Z"
}
```

`sync-status.json` is written by every run: `outcome` is `synced`, `failed` (GitHub could not be
reached, or the run stopped for another reason) or `refused` (a release that did not check out),
with the run's own words in `message`. `lastSyncedAt` is the last run that worked, kept through
failures, and null until one has, so a mirror stuck on an old release never looks up to date.

`release-notes.json` holds the served release's `tag`, its `notes` as GitHub gives them, cut at
64 KiB, and `publishedAt`. They are not signed: a server or a hub shows them as text, only when their
tag is the release its signed index offers, and installs nothing on their word.

### The join command

`http://<leader>.local:8642/join` is the script behind the one line
[Add hardware](../Web%20App.md#adding-a-machine) shows. It names this leader's web address, this mirror and
the SHA-256 of the release key this mirror trusts, which is served beside it as
`tempestas-archive-keyring.gpg`. [Joining with one command](Packages.md#joining-with-one-command)
says what it does on the new machine.

It is written before the HTTP unit starts and before every sync, so it is there from the first
install and after an upgrade. The leader's name is `TEMPESTAS_LAN_HOST_NAME` from `server.env`, else
`<host name>.local`, as Add hardware works it out, and its port is `PORT`. A change to either is picked up
by the next sync, or at once with `sudo systemctl restart tempestas-mirror-http`.

Only root can read `server.env`, so
[write-join-command](../../apps/apt-mirror/packaging/write-join-command) runs as root, takes those
two settings from it and nothing else, and has the mirror's own user write the file. A mirror that
cannot write it still serves releases, and Add hardware then says that `/join` is not served.

### Sync now

The app can ask the mirror to sync at once, with **Sync now**, the way it asks for an upgrade. The
`tempestas` user, which the server runs as, writes one line, a request id of letters, digits and
dashes, to `/var/lib/tempestas-mirror-sync/requests/request`. That folder is the `tempestas`
user's, and on a machine with a hub also its `tempestas-hub` user's ([Upgrades](Upgrades.md#asking-from-the-hub)
says how), inside root's `/var/lib/tempestas-mirror-sync`. `tempestas-mirror-sync-request.path`
starts `tempestas-mirror-sync-request.service`, which runs `take-sync-request` as root:

1. it moves the request out of the `tempestas` user's folder before reading it, so it cannot be
   swapped underneath, and refuses anything but a plain file with one name;
2. it copies at most 256 bytes once into root's own copy, and refuses one longer, not one line of
   printable text, or not one request id;
3. it refuses when the mirror is turned off by hand, since Sync now never turns it back on;
4. it starts `tempestas-mirror-sync.service`, and nothing else.

Each refusal is a line starting `REFUSED:` in `journalctl -u tempestas-mirror-sync-request`, and
starts nothing. The `tempestas` user still cannot start, stop or restart any unit itself. The sync
it starts is the same one the timer starts, so what it serves is checked just the same, and it
installs nothing on any machine. The package makes the `tempestas` user if the machine has none, and
makes `requests/` and turns the watcher on the first time it is configured, even over a mirror
turned off by hand. After that it leaves the watcher as a person left it, and keeps `requests/`.

The server leaves no request on a mirror that would not take it: it answers 503 while the mirror's
timer or the watcher is turned off, which it reads from the links `systemctl enable` leaves in
`/etc/systemd/system`. Turning the mirror back on with `systemctl enable --now` is all Sync now
needs; nothing has to be reconfigured or restarted.

The server leaves a request only when its apt source reads this controller's own mirror. A follower
may run a mirror too, but apt there reads the leader's, which only the leader's Sync now syncs, so
the follower's server answers 503.

A Sync now made while a sync is already running, such as one the timer started, joins that run
rather than starting another after it. The server waits its three minutes for a sync that started
after the request and then goes back to its five-minute reads, so a release tagged in the middle
of that run arrives with the next sync, or a Sync now pressed again once it ends.

### Setting it up

On the mirror machine, from a release's files:

```bash
sudo apt install ./tempestas-archive-keyring_*_all.deb ./tempestas-mirror_*_all.deb
journalctl -u tempestas-mirror-sync -f       # the first sync starts at once
```

The settings are in `/etc/default/tempestas-mirror`: the port, and
`TEMPESTAS_MIRROR_PRERELEASES=yes` to serve pre-releases, which a bench mirror needs and a machine
running the leader should not. Restart `tempestas-mirror-http` after changing the port, and start
`tempestas-mirror-sync` to sync at once.

The package turns the mirror on when it is first installed. A mirror turned off by hand, with
`systemctl disable --now tempestas-mirror-sync.timer tempestas-mirror-http.service`, stays off
through upgrades, and refuses Sync now.

### Pointing a machine at it

The install writes the source, `/etc/apt/sources.list.d/tempestas.sources`, once, when the machine
has no tempestas source yet:

- **A machine that starts a new system** points apt at its own mirror,
  `http://127.0.0.1:<port>/release/`, with the port from `/etc/default/tempestas-mirror`.
  Whichever of the server and the mirror is configured last writes it, so it does not matter
  which apt sets up first, and an update writes it on a leader that never had one, as taldain
  installed from v0.3.0. A mirror turned off by hand gets no source, and a leader without the
  mirror package is told to install it.
- **A machine that joins** points apt at the leader's mirror, at the host of the broker URL it was
  given and the default port, 8642, never at its own. The install first asks the leader's mirror
  for its `InRelease`; when it does not answer within five seconds, the install writes nothing
  and prints the source to write by hand once it does.

The source names the installed keyring, `Signed-By:
/usr/share/keyrings/tempestas-archive-keyring.gpg`, so apt takes nothing the release key did not
sign. Writing it installs and upgrades nothing: apt only sees the mirror's releases, and a person
or the [upgrade unit](Upgrades.md) still picks what to install. It changes nothing in
`server.env`, `agent.env` or the broker's logins.

A source already there is never rewritten or doubled: the install's own, one written by hand, or
any file in `/etc/apt/sources.list.d` that names the release keyring under another name. A
reinstall, an update or a `dpkg-reconfigure` leaves it as it is, so a machine moved to another mirror
by hand stays there. So does a leader moved to following with `dpkg-reconfigure`, which keeps
reading its own mirror rather than the leader's: remove `/etc/apt/sources.list.d/tempestas.sources`
and run `sudo dpkg-reconfigure tempestas-server` again to point it at the leader's. Removing the
mirror takes away the source the install wrote for this machine's own mirror, which would otherwise
fail every `apt update`, and leaves one written by hand.

To point a machine at a mirror by hand, such as a machine with no server, from this repository, in a
terminal so sudo can ask for the password. It needs the keyring package first, from a release's
files, since apt checks the mirror with it:

```bash
tools/write-mirror-source.sh http://taldain:8642 | ssh <host> 'cat > /tmp/tempestas.sources'
ssh -t <host> 'sudo install -m 0644 /tmp/tempestas.sources /etc/apt/sources.list.d/ && rm /tmp/tempestas.sources && sudo apt update && apt policy tempestas-agent'
```

From then on `apt install`, `apt upgrade` and `apt install tempestas-agent=<version>` work from the
mirror.

Upgrade with `apt upgrade`, not `apt-get upgrade`. A release can give a package a new dependency, and
`apt-get upgrade` keeps such a package back rather than install the new one.

### Bench builds

A branch build is unsigned, so it is served apart, under `bench/`, and only a machine that asks for it
sees it. Run the commands as the mirror's own user, from a folder it can read; they refuse root,
which would be writing into a folder the HTTP server owns:

```bash
cp tempestas-agent_1.5.9~dev+1a2b3c4_all.deb /tmp/
sudo -u tempestas-mirror tempestas-mirror add-bench-builds /tmp/tempestas-agent_1.5.9~dev+1a2b3c4_all.deb
tools/write-mirror-source.sh http://taldain:8642 --bench | ssh <bench machine> 'cat > /tmp/tempestas-bench.sources'
ssh -t <bench machine> 'sudo install -m 0644 /tmp/tempestas-bench.sources /etc/apt/sources.list.d/ && rm /tmp/tempestas-bench.sources'
sudo -u tempestas-mirror tempestas-mirror clear-bench-builds     # when the bench is done
```

The bench source says `Trusted: yes`: apt checks nothing it serves. Never add it to a machine that runs
relays for real.

### Checking it

```bash
npx nx run apt-mirror:test        # the sync, the index and the release order
npx nx run apt-mirror:package     # build it, then the Docker check
npx nx run server:package         # the server's checks, the apt source's among them
```

The Docker check installs the mirror on bookworm under systemd beside a stand-in for GitHub, set
in `/etc/default/tempestas-mirror` with a port other than the default, then puts a bookworm and a
trixie machine on a network with no route out. They install, upgrade and go back from the mirror, and
refuse it when it serves a changed `Packages`, an `InRelease` signed by another key, or a changed
package. The mirror refuses a release signed by another key and keeps serving the last good one,
and its `sync-status.json` says `refused` and keeps when it last synced. Sync now starts the sync
from a request the `tempestas` user leaves, and root refuses, starting nothing, a request that is a
link, a second name of a file, a folder, too long, more than one line, not printable or not an id,
and any request on a mirror turned off; the `tempestas` user cannot start, stop or restart any of
the mirror's units. `/join` answers from the first install, is written again by an upgrade, and
follows a leader's changed name and port at the next sync.
Last, a mirror turned off by hand stays off through a reinstall, keeping the watcher and
`requests/`, and takes Sync now again once turned back on with `systemctl` alone, as does one
turned off before the watcher came. A watcher turned off by hand stays off through a reinstall. A
removed mirror stops and keeps what it served, and a purged one leaves nothing behind. The gate
runs it on every pull request.

`tools/check-apt-source.sh` installs the server and the mirror on trixie under systemd, on a LAN
with no route out, as a new system whose mirror syncs a next release from a stand-in for GitHub.
`apt-cache policy` there offers that release from `http://127.0.0.1:8642/release/`, and apt
upgrades the server to it. An update writes the source on a leader with none, and a reinstall, a
reconfigure and the upgrade keep the one source there is, a hand-written one included, and leave
`server.env`, `agent.env` and the broker's logins as they were. A second machine joins, with its own
mirror installed too, and is pointed at the leader's; joining while the leader's mirror is
stopped writes nothing and prints the source. Last, a release tagged on the stand-in for GitHub
reaches the server's `GET /api/health` within one read after Sync now, with the mirror's sync time
moved forward; with GitHub unreachable, and then serving a release signed by another key, the
server reports the sync `failed`, then `refused`, with when it last synced, still offers the
release before, and no installed package changes. The gate runs it beside the server check.

## Pitfalls

- **apt reads `Packages` only when `InRelease` changes.** A machine that already has the index does not
  fetch `Packages` again, so a changed `Packages` behind an unchanged `InRelease` is only noticed by
  a machine new to it. Either way nothing unsigned is installed, as each package is checked against the
  hash in the machine's copy.
- **A mirror can hold back a release but not forge one.** It could keep serving an older signed
  release; it cannot serve anything the key did not sign. The Hardware page shows each agent's version.
- **The mirror never goes back by itself.** When the newest release is withdrawn, it refuses the
  one before, as its index was signed earlier. To serve it on purpose, remove
  `/var/lib/tempestas-mirror/www/release` and start `tempestas-mirror-sync`. The same holds when
  pre-releases are turned off while it serves one newer than every final release: it keeps serving
  the pre-release until a newer final release is published, or the link is removed.
- **The repository is public, so the sync needs no token.** A private one would need a read-only
  token for the Releases list and the downloads.
- **Pre-releases are signed by the same key**, so a mirror serving them is trusted as much as one
  serving final releases. Leave `TEMPESTAS_MIRROR_PRERELEASES` off outside the bench.

## When to update this file

When a release's apt files change, when the mirror's sync, folders, settings or port change, when
what it serves beside the release or Sync now change, or when how a machine points at it changes.
