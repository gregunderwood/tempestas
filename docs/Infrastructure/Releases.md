# Releases

## What it is

A **release** is a GitHub Release made from a version tag. Pushing `vX.Y.Z` runs the gate, builds
every package, lists their checksums in `SHA256SUMS`, signs that list with the **release key**, and
publishes it all. A machine trusts a release only when `SHA256SUMS` is signed by that key and every
package matches it. The key's public half ships in `tempestas-archive-keyring`, which the agent and
server packages both depend on, so every machine that runs tempestas already holds it.

These are not the server releases `tools/deploy.sh` makes on elantris; those are in
[Deploys](Deploys.md).

## Key files

- [../../.github/workflows/release.yml](../../.github/workflows/release.yml) — the tag, branch-build and pull-request runs
- [../../tools/build-release.sh](../../tools/build-release.sh) — builds every package into one folder and writes `SHA256SUMS`
- [../../tools/sign-release.sh](../../tools/sign-release.sh) — signs `SHA256SUMS`, then checks the signature against the committed public key
- [../../tools/verify-release.sh](../../tools/verify-release.sh) — the check a machine runs: the signature, then every file
- [../../tools/check-release-tampering.sh](../../tools/check-release-tampering.sh) — proves the check refuses a changed package, a rewritten `SHA256SUMS`, a package it does not list and a changed `Packages`
- [../../tools/publish-release.sh](../../tools/publish-release.sh) — publishes the signed folder as a draft, verifies the draft as downloaded, then makes it public
- [../../tools/lib/release-files.sh](../../tools/lib/release-files.sh) — the file and key names the release scripts share
- [../../tools/build-apt-index.sh](../../tools/build-apt-index.sh) — writes the release's `Packages` and `Release`, which `sign-release.sh` signs as `InRelease`; a version an earlier release carries keeps that release's file, so it writes `SHA256SUMS` again
- [../../tools/build-keyring-deb.sh](../../tools/build-keyring-deb.sh) — builds `tempestas-archive-keyring_<version>_all.deb`
- [../../tools/create-release-key.sh](../../tools/create-release-key.sh) — makes the release key, once
- [../../tools/protect-releases.sh](../../tools/protect-releases.sh) — keeps the key to `v*` tags: an environment, a tag ruleset
- `packaging/keyring/tempestas-release-key.asc` — the key's public half

## How it works

### What a release holds

```
tempestas-archive-keyring_<product version>_all.deb
tempestas-agent_<agent version>_all.deb
tempestas-mirror_<product version>_all.deb
tempestas-upgrade_<product version>_all.deb
tempestas-server_<product version>_arm64.deb
tempestas-server_<product version>_amd64.deb
SHA256SUMS        # sha256sum of every .deb
SHA256SUMS.asc    # a detached, armoured signature of SHA256SUMS
Packages          # the apt index: these packages and the earlier releases it keeps
InRelease         # the apt Release, giving the hash of Packages, signed inline
```

`Packages` and `InRelease` make the release a flat apt repository, which the
[Apt Mirror](Apt%20Mirror.md) serves to the LAN.

A pre-release's file names have `.` where the package version has `~`, as in
`tempestas-agent_1.5.8.dev+896bde6_all.deb`, because GitHub renames a `~` on upload. The name is
only the file's; dpkg reads the version from inside the package.

The agent package carries the agent's contract version, not the product version, as
[Packages](Packages.md) describes. The notes are GitHub's, from the pull requests merged since the
last final release, so `v0.2.0`'s notes include what its release candidates had. A release that
needs more said, such as how a machine on the last release moves to it, has
`packaging/release-notes/v<version>.md`, which `tools/publish-release.sh` puts ahead of GitHub's
notes for the release and each of its candidates. The mirror keeps the notes, so the System page
shows that text too.

### The jobs

| Job                 | Runs on                   | Holds                                                                                       |
| ------------------- | ------------------------- | ------------------------------------------------------------------------------------------- |
| `gate`              | a tag                     | the gate, as on every pull request                                                          |
| `build`             | a tag, a branch, a PR     | `npm ci`, every build and the apt index; a read-only token, no write                        |
| `dry-run`           | a pull request            | a throwaway key                                                                             |
| `publish`           | a tag, after `build`      | the release key and write access                                                            |
| `hub-images`        | a tag, after `publish`    | ECR push through `hub-production`; builds tempestas.app's images from the published package |
| `hub-stage`         | a tag, after `hub-images` | nuwa's workflow, which stages the version on tempestas.app without releasing it             |
| `hub-staged-marker` | a tag, after `hub-stage`  | adds `hub-staged.txt` to the release, which tells the hub it can offer the version          |

The key is only in `publish`, which runs no npm and uses actions pinned to a commit, so nothing a
dependency's install script does can reach it. `build` hands the packages over as a workflow
artifact.

### Making one

```bash
git switch main && git pull --ff-only
git tag v0.1.0
git push origin v0.1.0
```

The workflow refuses a tag that is not the product version its packages would carry: a tag on a
commit behind a higher tag, say. It also refuses a final tag whose agent package would be a dev
build, which is any commit not on `main`. A tag with a `-`, such as `v0.2.0-rc.1`, is published as
a pre-release, and may be on a branch; its agent package is then a dev build, which sorts below
the release it leads to. A release that fails before upload leaves no GitHub Release behind. Any failure once the
draft exists, a partial upload or a download that does not verify, leaves that draft, visible
only to you. Delete it before re-running the job or tagging again: a second draft for the same tag
means gh may publish either one.

Push the next tag only once the previous release is public. A release's index lists the two newest
earlier releases of its kind, so `build` refuses while one of those is tagged but not yet public,
such as two tags pushed together; run the refused job again once the earlier release is out.

### Checking one on a machine

```bash
gh release download v0.1.0 --dir release-v0.1.0     # or copy the files over
tools/verify-release.sh release-v0.1.0              # against /usr/share/keyrings/tempestas-archive-keyring.gpg
tools/verify-release.sh release-v0.1.0 packaging/keyring/tempestas-release-key.asc   # a machine with no tempestas yet
```

It needs `gpgv` and coreutils, not `gpg`: it unwraps an armoured key with `base64`. Trixie's apt
checks signatures with `sqv`, so a minimal trixie machine may lack `gpgv`; the keyring package depends
on it, and the script names it when it is missing. It stops with `REFUSED:` and a non-zero exit
when the signature or a listed file does not match, or a `.deb` in the folder is not listed, since
an install of `./*.deb` would take that too. When the release has an apt index it also checks
`InRelease` against the key, `Packages` against `InRelease`, and that every package is in
`Packages`. The first install on a machine has no key to check
against yet, so it trusts the one in this repository.

### A branch build

**Actions → Release → Run workflow** on any branch builds the same packages, versioned as a dev
build (`0.1.0+4.g1a2b3c4`), and keeps them as the `packages-<commit>` workflow artifact for 14
days. They are unsigned:
only a tag is signed. Install them on a bench machine such as taldain by hand.

### Pull requests

A pull request that changes the release workflow or its scripts runs it with a throwaway key, and
checks that tampering is refused, so a broken release is found before a tag.

### The release key

An ed25519 signing key with no passphrase. Its private half is the `RELEASE_SIGNING_KEY` secret of
the `release` environment, and an offline backup the owner keeps; it is never in the repository.
The owner makes it once:

```bash
tools/create-release-key.sh ~/tempestas-release-key.secret.asc   # the backup; keep it offline
git add packaging/keyring/tempestas-release-key.asc
```

### Who can reach the key

A repository secret reaches a workflow on any branch anyone with write access pushes, so the key is
not one. [tools/protect-releases.sh](../../tools/protect-releases.sh), which the key script runs,
keeps it to tags:

- the `release` environment holds the secret, and only `v*` tags may deploy to it; only `publish`
  names it,
- a tag ruleset lets only repository admins make, move or delete a `v*` tag,
- any repository-wide `RELEASE_SIGNING_KEY` is deleted.

Run it again with the backup to restore all three: it removes any other policy on the
environment and overwrites the ruleset. **Run it before the first tag.** A job that names an
environment still reads repository secrets, and GitHub makes a named environment with no
restrictions on its first use, so until then a `v*` tag from any commit signs with the
repository-wide key.

"Only admins" means anything acting as the owner too: a tool or agent pushing with the owner's
token bypasses the ruleset. A required reviewer on the `release` environment would make every
signing wait for a person's approval in the Actions page.

**A pre-release is signed by the same key**, so a machine that checks signatures trusts it as much as
a final release. Whatever installs releases takes only final ones unless told otherwise: the
[Apt Mirror](Apt%20Mirror.md) serves pre-releases only with `TEMPESTAS_MIRROR_PRERELEASES=yes`.

`sign-release.sh` checks every signature against the committed public half before publishing, so a
secret that does not match the key the machines trust stops the release.

## Pitfalls

- **Replacing the key strands every machine.** A machine trusts only the key its keyring package
  holds, so a release signed by a new key is refused until the machine installs a keyring with both.
  The script refuses to run while the public half exists.
- **gpgv reads only a binary keyring.** The keyring package holds the key dearmoured; the
  verify script dearmours an `.asc` itself. apt's `signed-by=` takes either.
- **Two packages cannot install the same file.** dpkg refuses even an identical one, and elantris
  installs both the agent and the server. That is why the key is a package of its own.
- **GitHub renames some characters in an uploaded file's name**, `~` to `.` among them, and the
  signed `SHA256SUMS` must list the names a machine downloads. `build-release.sh` names the packages
  as GitHub serves them and refuses any other unusual character; the publish step checks the
  draft as downloaded, so a mismatch never goes public.
- **A stale Nx daemon writes the server a lock with only its direct dependencies.** After
  `npm ci` changes Nx, run `npx nx reset` before `tools/build-release.sh`, or the server build's
  own `npm ci` fails with `Missing: … from lock file`.
- **A branch build can be started only once the workflow is on `main`.** GitHub offers
  `workflow_dispatch` only for workflows on the default branch.

## When to update this file

When a release gains or loses a file, when the key or how it is kept changes, or when what a machine
runs to check a release changes.
