# Apt Mirror

## What it is

The **apt mirror** is one box on the LAN that fetches each signed [release](Releases.md) from
GitHub, checks every file against the release key, and serves it over HTTP. Every other box points
apt at it, so it installs and upgrades tempestas with plain `apt`, and only the mirror needs a
route to GitHub.

The mirror signs nothing and holds no key. It copies what the release published, byte for byte,
and each box checks the signature again with its own keyring. A mirror that serves a changed file,
whether by a fault or an attacker, is refused by apt on the box.

It is its own package, `tempestas-mirror`, so it does not wait for the leader to run the server
package. The leader is where it will run by default; until then it runs on taldain.

## Key files

- [../../apps/apt-mirror/src/tempestas_mirror/](../../apps/apt-mirror/src/tempestas_mirror/) — the mirror: the sync, the index it reads and writes, the bench builds
- [../../apps/apt-mirror/packaging/](../../apps/apt-mirror/packaging/) — its units, settings and install scripts
- [../../tools/build-mirror-deb.sh](../../tools/build-mirror-deb.sh) — builds `tempestas-mirror_<version>_all.deb`
- [../../tools/check-mirror-deb.sh](../../tools/check-mirror-deb.sh) — proves it in Docker: boxes with no route out install, upgrade and go back, and every tampering is refused
- [../../tools/check-lan-mirror.sh](../../tools/check-lan-mirror.sh) — proves a real mirror: boxes whose only way out is its port install, upgrade and go back
- [../../tools/write-mirror-source.sh](../../tools/write-mirror-source.sh) — prints the apt source that points a box at the mirror
- [../../tools/build-apt-index.sh](../../tools/build-apt-index.sh) — the release workflow's step that writes a release's `Packages` and `Release`
- [../../tools/fetch-earlier-releases.sh](../../tools/fetch-earlier-releases.sh) — downloads and checks the earlier releases a new index keeps listing
- [../../tools/mirror-tool.sh](../../tools/mirror-tool.sh) — runs the mirror's command line from the checkout

## How it works

### What a release carries for apt

Each release holds a flat apt repository beside its packages: a `Packages` index and an
`InRelease` signed with the release key, which gives the hash of `Packages`. `Packages` lists this
release's packages and those of the two newest earlier releases of the same kind, each under
`pool/<tag>/`, so a box can go back a release from the mirror with no network. A final release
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

`tempestas-mirror-http.service` serves `/var/lib/tempestas-mirror/www` on port 8642, with
Python's own HTTP server: the files are public and every box checks them, so it needs no more. It
can read the mirror's folder but not write to it.

```
/var/lib/tempestas-mirror/www/release/          the release apt reads: InRelease, Packages, pool/<tag>/*.deb
/var/lib/tempestas-mirror/www/bench/            branch builds added by hand, unsigned
/var/lib/tempestas-mirror/store/                every package the served index lists, checked
/var/lib/tempestas-mirror/generations/          the folder the release link points at
```

### Setting it up

On the mirror box, from a release's files:

```bash
sudo apt install ./tempestas-archive-keyring_*_all.deb ./tempestas-mirror_*_all.deb
journalctl -u tempestas-mirror-sync -f       # the first sync starts at once
```

The settings are in `/etc/default/tempestas-mirror`: the port, and
`TEMPESTAS_MIRROR_PRERELEASES=yes` to serve pre-releases, which a bench mirror needs and a box
running the leader should not. Restart `tempestas-mirror-http` after changing the port, and start
`tempestas-mirror-sync` to sync at once.

The package turns the mirror on when it is first installed. A mirror turned off by hand, with
`systemctl disable --now tempestas-mirror-sync.timer tempestas-mirror-http.service`, stays off
through upgrades.

### Pointing a box at it

A box needs the keyring package first, from a release's files, since apt checks the mirror with
it. Then, from this repository, copy the source over and install it in a terminal so sudo can ask
for the password:

```bash
tools/write-mirror-source.sh http://taldain:8642 | ssh <host> 'cat > /tmp/tempestas.sources'
ssh -t <host> 'sudo install -m 0644 /tmp/tempestas.sources /etc/apt/sources.list.d/ && rm /tmp/tempestas.sources && sudo apt update && apt policy tempestas-agent'
```

From then on `apt install`, `apt upgrade` and `apt install tempestas-agent=<version>` work from the
mirror. The source names the installed keyring, so apt takes nothing the release key did not sign.

Upgrade with `apt upgrade`, not `apt-get upgrade`. A release can give a package a new dependency, and
`apt-get upgrade` keeps such a package back rather than install the new one.

A person writes the source for now. The packages' install scripts do not, as they cannot know the
mirror's address; the install modes in #219 will, when a box joins a system and learns its leader.

### Bench builds

A branch build is unsigned, so it is served apart, under `bench/`, and only a box that asks for it
sees it. Run the commands as the mirror's own user, from a folder it can read; they refuse root,
which would be writing into a folder the HTTP server owns:

```bash
cp tempestas-agent_1.5.9~dev+1a2b3c4_all.deb /tmp/
sudo -u tempestas-mirror tempestas-mirror add-bench-builds /tmp/tempestas-agent_1.5.9~dev+1a2b3c4_all.deb
tools/write-mirror-source.sh http://taldain:8642 --bench | ssh <bench box> 'cat > /tmp/tempestas-bench.sources'
ssh -t <bench box> 'sudo install -m 0644 /tmp/tempestas-bench.sources /etc/apt/sources.list.d/ && rm /tmp/tempestas-bench.sources'
sudo -u tempestas-mirror tempestas-mirror clear-bench-builds     # when the bench is done
```

The bench source says `Trusted: yes`: apt checks nothing it serves. Never add it to a box that runs
relays for real.

### Checking it

```bash
npx nx run apt-mirror:test        # the sync, the index and the release order
npx nx run apt-mirror:package     # build it, then the Docker check
```

The Docker check installs the mirror on bookworm under systemd beside a stand-in for GitHub, set
in `/etc/default/tempestas-mirror` with a port other than the default, then puts a bookworm and a
trixie box on a network with no route out. They install, upgrade and go back from the mirror, and
refuse it when it serves a changed `Packages`, an `InRelease` signed by another key, or a changed
package. The mirror refuses a release signed by another key and keeps serving the last good one.
Last, a mirror turned off by hand stays off through a reinstall, a removed one stops and keeps what
it served, and a purged one leaves nothing behind. The gate runs it on every pull request.

## Pitfalls

- **apt reads `Packages` only when `InRelease` changes.** A box that already has the index does not
  fetch `Packages` again, so a changed `Packages` behind an unchanged `InRelease` is only noticed by
  a box new to it. Either way nothing unsigned is installed, as each package is checked against the
  hash in the box's copy.
- **A mirror can hold back a release but not forge one.** It could keep serving an older signed
  release; it cannot serve anything the key did not sign. The Nodes page shows each box's version.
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

When a release's apt files change, when the mirror's sync, folders, settings or port change, or
when how a box points at it changes.
