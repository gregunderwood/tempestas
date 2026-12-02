# Releases

## What it is

A **release** is a GitHub Release made from a version tag. Pushing `vX.Y.Z` runs the gate, builds
every package, lists their checksums in `SHA256SUMS`, signs that list with the **release key**, and
publishes it all. A box trusts a release only when `SHA256SUMS` is signed by that key and every
package matches it. The key's public half ships in `tempestas-archive-keyring`, which the agent and
server packages both depend on, so every box that runs tempestas already holds it.

These are not the server releases `tools/deploy.sh` makes on elantris; those are in
[Deploys](Deploys.md).

## Key files

- [../../.github/workflows/release.yml](../../.github/workflows/release.yml) — the tag, branch-build and pull-request runs
- [../../tools/build-release.sh](../../tools/build-release.sh) — builds every package into one folder and writes `SHA256SUMS`
- [../../tools/sign-release.sh](../../tools/sign-release.sh) — signs `SHA256SUMS`, then checks the signature against the committed public key
- [../../tools/verify-release.sh](../../tools/verify-release.sh) — the check a box runs: the signature, then every file
- [../../tools/check-release-tampering.sh](../../tools/check-release-tampering.sh) — proves the check refuses a changed package and a rewritten `SHA256SUMS`
- [../../tools/build-keyring-deb.sh](../../tools/build-keyring-deb.sh) — builds `tempestas-archive-keyring_<version>_all.deb`
- [../../tools/create-release-key.sh](../../tools/create-release-key.sh) — makes the release key, once
- `packaging/keyring/tempestas-release-key.asc` — the key's public half

## How it works

### What a release holds

```
tempestas-archive-keyring_<product version>_all.deb
tempestas-agent_<agent version>_all.deb
tempestas-server_<product version>_arm64.deb
tempestas-server_<product version>_amd64.deb
SHA256SUMS        # sha256sum of every .deb
SHA256SUMS.asc    # a detached, armoured signature of SHA256SUMS
```

The agent package carries the agent's contract version, not the product version, as
[Packages](Packages.md) describes. The notes are GitHub's, from the pull requests merged since the
last release.

### Making one

```bash
git switch main && git pull --ff-only
git tag v0.1.0
git push origin v0.1.0
```

The workflow refuses a tag that is not the product version its packages would carry: a tag on a
commit behind a higher tag, say. A tag with a `-`, such as `v0.2.0-rc.1`, is published as a
pre-release. A failed release leaves no GitHub Release behind; delete the tag, fix, and tag again.

### Checking one on a box

```bash
gh release download v0.1.0 --dir release-v0.1.0     # or copy the files over
tools/verify-release.sh release-v0.1.0              # against /usr/share/keyrings/tempestas-archive-keyring.gpg
tools/verify-release.sh release-v0.1.0 packaging/keyring/tempestas-release-key.asc   # a box with no tempestas yet
```

It needs only `gpgv` and `sha256sum`, which every Debian box has. It stops with `REFUSED:` and a
non-zero exit when the signature or a file does not match. The first install on a box has no key
to check against yet, so it trusts the one in this repository.

### A branch build

**Actions → Release → Run workflow** on any branch builds the same packages, versioned as a dev
build (`0.1.0+4.g1a2b3c4`), and keeps them as a workflow artifact for 14 days. They are unsigned:
only a tag is signed. Install them on a bench box such as taldain by hand.

### Pull requests

A pull request that changes the release workflow or its scripts runs it with a throwaway key, and
checks that tampering is refused, so a broken release is found before a tag.

### The release key

An ed25519 signing key with no passphrase. Its private half is the `RELEASE_SIGNING_KEY` repository
secret and an offline backup the owner keeps; it is never in the repository. The owner makes it
once:

```bash
tools/create-release-key.sh ~/tempestas-release-key.secret.asc   # the backup; keep it offline
git add packaging/keyring/tempestas-release-key.asc
```

`sign-release.sh` checks every signature against the committed public half before publishing, so a
secret that does not match the key the boxes trust stops the release.

## Pitfalls

- **Replacing the key strands every box.** A box trusts only the key its keyring package holds, so
  a release signed by a new key is refused until the box installs a keyring with both. The script
  refuses to run while the public half exists.
- **gpgv reads only a binary keyring.** The keyring package holds the key dearmoured; the
  verify script dearmours an `.asc` itself. apt's `signed-by=` takes either.
- **Two packages cannot install the same file.** dpkg refuses even an identical one, and elantris
  installs both the agent and the server. That is why the key is a package of its own.
- **A stale Nx daemon writes the server a lock with only its direct dependencies.** After
  `npm ci` changes Nx, run `npx nx reset` before `tools/build-release.sh`, or the server build's
  own `npm ci` fails with `Missing: … from lock file`.
- **A branch build can be started only once the workflow is on `main`.** GitHub offers
  `workflow_dispatch` only for workflows on the default branch.

## When to update this file

When a release gains or loses a file, when the key or how it is kept changes, or when what a box
runs to check a release changes.
