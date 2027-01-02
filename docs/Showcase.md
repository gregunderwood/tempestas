# Showcase

## What it is

A PR's showcase is the evidence that tells its story to developers and product owners: what hurt
before, what changes, and why it can be trusted. It is decided when the issue starts, not when the
PR opens, so the implementation can build what the evidence needs, such as a stubbed
state the fake driver cannot reach.

The cycle and its tools are not kept here. They come from
[ptah](https://github.com/gregunderwood/ptah), shared by every project, so a change to the process
is made once, in ptah, and reaches tempestas with its next pin. These skills from the ptah plugin
run it:

1. **Plan**, when the issue starts: `ptah:plan-showcase` posts one plan comment on the issue.
2. **Capture**, before review: `ptah:open-pr` runs the tool for each planned item, which posts it
   on the PR. A planned item that was not captured is named in the PR body with the reason.
3. **Review**: `ptah:review-round` checks the evidence against the plan, in rated rounds.
4. **Present**, after review: `ptah:present` builds one page, a short spoken lesson with the
   reviewer's proof below it, and puts its link in the PR's description. A new plan says what its
   lesson teaches, or why there is none.

The evidence kinds, the plan format, the manifest, every `ptah` command and the presentation are
described in the plugin's showcase reference, `plugins/ptah/reference/showcase.md` in ptah. This
file covers only what is tempestas's own: the adapter, the app the tools start, the walkthroughs'
page parts, the demos, and the scenario comparison.

## Setting it up

- **The plugin** is declared in [../.claude/settings.json](../.claude/settings.json), so a session
  in any checkout or worktree is offered it once the folder is trusted. Install it once per
  machine with `claude plugin install ptah@ptah --scope project`; the marketplace is the
  `gregunderwood/ptah` repo.
- **The tools** are installed once per machine, never as a dependency of this repo:
  `npm install -g github:gregunderwood/ptah#v0.11.0`, which puts `ptah` on your `PATH`. ptah
  stays out of CI, so no workflow installs or runs it. Run it as `ptah`, not `npx ptah`: without
  the global install, `npx` fetches an unrelated package of that name.
- **Both are pinned to the same ptah release**, `v0.11.0`: the tools by the tag you install, and the
  marketplace by its `ref`, so the skills a session loads and the tools they run always agree. When
  the pin moves, move both in a PR of their own. On that PR's branch, `ptah upgrade <tag>` lists
  what would move, and `--apply` moves it: the tools, your own plugin and its pin in
  `~/.claude/settings.json`, the project's pin, which is the `ref` in `.claude/settings.json`, and
  the tag where AGENTS.md, this file and
  [Development setup](Getting%20Started/Development%20setup.md) write it. `ptah doctor` fails while
  the tools, the plugin and the pins are on different releases; it does not read the docs.
- **tempestas's own code that uses ptah finds it through the global install.**
  [../tools/lib/ptah-install.sh](../tools/lib/ptah-install.sh) finds it for the stack tools, and
  [../tools/with-ptah.sh](../tools/with-ptah.sh) runs a walkthrough's or demo's Playwright with
  ptah linked into `dist/`, so ptah's recorder uses this repo's `@playwright/test`. CI's
  `typecheck` skips the scripts that import ptah;
  [../tools/typecheck-ptah-scripts.sh](../tools/typecheck-ptah-scripts.sh) checks them in the
  local gate.
- **Narration is spoken by a free voice.** `narration.provider` in `ptah.config.json` is `auto`,
  which uses a voice the machine can run itself and never a paid one. `ptah voice setup` installs
  that voice, Chatterbox, once per machine, and `ptah voice check` says whether it can run. With
  `--host <ssh host>` it is installed on a machine with an NVIDIA card instead, which voices far
  faster; that setting belongs to your machine, never to this repo. Where
  it cannot, walkthrough and terminal videos and `--local` renders are silent and say so, but
  publishing a lesson, reel or demo fails. `auto` also refuses more than 20 minutes of voicing, about
  4 minutes of speech, which the full-install demo is likely to pass. Put
  `PTAH_NARRATION_PROVIDER=chatterbox` before the command to voice it with no limit.
- **Change the process in ptah, never here.** A fix to a skill or a capture tool is a ptah issue and
  PR, then a pin bump here. `ptah doctor`, in the local gate, fails on any copy of a ptah skill or
  tool, and on settings that do not enable the plugin.

## Key files

- [../ptah.config.json](../ptah.config.json) — the adapter: what tempestas is, for the plugin and
  the tools. `ptah config check` says whether it is valid, `ptah config show` prints it with
  the defaults filled in
- [../tools/showcase-app.sh](../tools/showcase-app.sh) — the app `ptah screenshots` and
  `ptah api-examples` start on each side: the fake-driver stack from
  [../tools/lib/fake-stack.sh](../tools/lib/fake-stack.sh)
- [../tools/e2e-stack.sh](../tools/e2e-stack.sh) — the e2e stack `ptah walkthrough` and
  `ptah video` record on
- [../tools/hub-showcase-app.sh](../tools/hub-showcase-app.sh) and
  [../tools/hub-e2e-stack.sh](../tools/hub-e2e-stack.sh) — the same two for the hub app: a
  throwaway hub with made-up people and the fake sign-in, from
  [../tools/lib/hub-stack.sh](../tools/lib/hub-stack.sh)
- [../tools/lib/ptah-install.sh](../tools/lib/ptah-install.sh),
  [../tools/with-ptah.sh](../tools/with-ptah.sh) and
  [../tools/typecheck-ptah-scripts.sh](../tools/typecheck-ptah-scripts.sh) — find this machine's
  ptah, run Playwright against it, and typecheck the scripts that import it
- [../tools/lib/ptah-libraries.sh](../tools/lib/ptah-libraries.sh) — lets tempestas's stack tools
  share ptah's stack locks, so a tool nested under a ptah capture runs inside its turn
- [../tools/lib/ptah-stack-lock.sh](../tools/lib/ptah-stack-lock.sh) — the same for
  `tools/e2e-stack.sh`, which also runs with no ptah installed, then without the locks: anyone can
  run the stack specs
- [../apps/web-e2e/src/support/walkthrough.ts](../apps/web-e2e/src/support/walkthrough.ts) —
  `walkthrough()` on the e2e stack's fixtures, and the Angular Material page parts the recorder
  needs
- [../apps/web-e2e/src/support/demo.ts](../apps/web-e2e/src/support/demo.ts) and
  [../apps/web-e2e/playwright.demo.config.ts](../apps/web-e2e/playwright.demo.config.ts) — demos
  on the dev machine, and the check, with ptah's rule, of which machine they may record on
- [../tools/scenario-comparison/compare.sh](../tools/scenario-comparison/compare.sh) — plays the
  plan's sandbox scenarios at the merge-base and at head, and posts the comparison

## The adapter

[../ptah.config.json](../ptah.config.json) tells ptah:

- **The gate**: the `run-many` line, both coverage runs, the ptah scripts' typecheck, the demo
  config's machine check, [../tools/check-dev-machine-rule.sh](../tools/check-dev-machine-rule.sh), the demo
  names' check, [../tools/check-demo-names.sh](../tools/check-demo-names.sh), and `ptah doctor`,
  and the `gate` check `present` waits for. The names' check also runs in the Gate workflow.
- **The safety doc and its triggers**: [Safety.md](Safety.md), read first by the planner and the
  reviewer, and a safety item made mandatory, when a change touches anything Safety.md governs:
  the hardware seam, devices, rules, node admission, readings, the server's `postinst`, either
  agent, the broker, the MQTT contract in `libs/domain`, the sandbox, and the bench and fake-stack
  tools. Add a path here when Safety.md takes on a new one.
- **What tempestas asks of two evidence kinds**: an `event-timeline` names the MQTT topics with their
  retain flag and QoS, before and after; `api-examples` cover the happy path and each
  `ApiErrorCode` the endpoint can answer.
- **Three apps**, under `apps`: `web`, the controller's server and web app, `hub`, the hub and
  hub-web, and `site`, the product site. The rest are `web` with one setting changed. `web` comes
  first, so it is the default: a plan item that names no `app` shows the controller. A hub item
  says `"app": "hub"`.
- **What exists**: for `web`, pages read from `app.routes.ts` and the report tabs and API routes
  from the server's controllers; for `hub`, pages from hub-web's `app.routes.ts` and API routes
  from the hub's controllers; scenarios from `tools/sandbox/scenarios`.
- **How to start each app**: `web` through `tools/showcase-app.sh`, on ports 7020 and 4220 for
  screenshots and 7050 and 4250 for API examples, with curl lines shown against `localhost:7000`;
  `hub` through `tools/hub-showcase-app.sh`, on 7320 and 4320 for screenshots and 7350 and 4350 for
  API examples, with curl lines against `localhost:7100`; `site` through
  `tools/site-showcase-app.sh`, on 7420 and 4420 for screenshots.
- **How to record**: the controller's walkthroughs and video through `tools/e2e-stack.sh` on 7030
  and 4230, the hub's walkthroughs through `tools/hub-e2e-stack.sh` on 7330 and 4330; red-green
  specs by the Nx project holding them, found by its `project.json`.
- **How to play one scenario**: `tools/sandbox/scenario.sh <name>`, as `scenarios.runCommand`. A
  safety item in a plan counts a scenario as its proof only when it names it by that command.
- **Which hosts a terminal recording may never name**: elantris, patji and braize.
- **The dev machine**: taldain, which only a recording under `--local` may reach.
- **Where media goes**: the `tempestas-pr-media` stack in `ca-central-1`, through the `wayfinder`
  profile, under `pr/tempestas/<pr>/`. PRs captured before ptah keep their media under `pr/<pr>/`.
- **What makes evidence stale**: for screenshots, walkthroughs and API examples, each app's own
  sources and what sets each up, so a hub change leaves the controller's captures fresh; for a
  scenario comparison, the server, `apps/sim`, both agents, the broker, `libs`, the sandbox and
  the comparison tool; any other kind counts the whole checkout.
- **Copies kept on purpose**: `tools/lib/console.sh` and `tools/lib/failure.sh`, under
  `doctor.allowedCopies`, since the deploy and release scripts source them on machines with no
  `node_modules`.

Change the adapter, not ptah, when tempestas changes one of these.

## The app the tools start

`ptah screenshots` and `ptah api-examples` run `tools/showcase-app.sh start` in each side's
checkout, with the head checkout's copy of the script, so a base that predates it is still shot.
It creates a database for the side, builds and migrates the server, copies zones from the dev
database, starts the server with the fake hardware driver, admits the two simulated nodes, puts a
device on each simulated relay pin, waits for the first readings and rules cycle, and seeds 30
days of history when the screenshots asked for `--history` or a plan item has `history`. All of
that runs on a setup port, 100 above the one ptah gave, so nothing answers on ptah's ports until
the app is set up. The server is then restarted on ptah's port and the web app started. ptah waits
for the web app, and for API examples the server too. No relay is real: the fake driver only records what it is
told. A side gets a second app when the plan has screenshots items both with and without history.
ptah stops each app as soon as it is done with it, and `tools/showcase-app.sh stop` drops that
app's database.

It needs the dev database up, `docker compose up -d`, with at least one zone.

The server is told it runs release 0.4.0, and a stand-in apt source offers 0.5.0, so the System
page has a release to offer. On a side that has rule templates, the `pumphouse` zone has Frost
protection applied once during setup, so the zones page shows a template applied and logged. The
spare relay on `sim-pi` is a `lights` device named `lights`, in the greenhouse, with its rules off.
Each of its devices is off while cut off, and the serving server sends it that configuration, so its
lines are claimed. A stand-in
[broker-login helper](../tools/lib/stand-in-broker-login-helper.mjs) and a stand-in `/join` on the
mirror let Add hardware make a code. The server takes `sim-pi` for its own host name, so the Hardware page
shows a controller beside an agent, `sim-esp32`, and no picture carries the name of the machine it was
made on. `bench-pi` is left waiting to join and, for the screenshots, another
machine to take `sim-esp32`'s place. Seven more apps in the adapter start the same script with one
setting changed, for a state an item names with `app`: `web-without-mirror`
(`SHOWCASE_WITHOUT_MIRROR=1`, no mirror for Sync now and no `/join`), `web-lights-on` (`SHOWCASE_LIGHTS_ON=1`, the
lights switched on once the serving server's nodes are up), `web-up-to-date`
(`SHOWCASE_RUNNING_RELEASE=0.5.0`, the release the source serves), `web-old-unit`
(`STAND_IN_UPGRADE_UNIT_VERSION=0.4.0`, an upgrade unit that predates release requests),
`web-old-unit-refused` (`SHOWCASE_OLD_UNIT_REFUSED=1`, v0.4.0's unit's refusal of a release request
left in `status.json`, on a machine whose dpkg status names no unit), `web-pumphouse-no-sensor`
(`SHOWCASE_PUMPHOUSE_NO_SENSOR=1`, the pumphouse's relays driven with no sensor left in the zone)
and `web-follower` (`SHOWCASE_FOLLOWER=1`).

`web-follower` is set up as a leader, since a follower admits and creates nothing, then serves as a
follower of a made-up `north-leader`, with no lines claimed and no machine left waiting to join. Its walkthroughs are apart, in
`apps/web-e2e/src/follower-walkthroughs`, recorded by `tools/e2e-stack.sh` with
`E2E_STACK_FOLLOWER=1`, so no walkthrough that changes the system runs on a follower. A base from
before the fake driver knew its role leads there all the same.

A `hub` item runs `tools/hub-showcase-app.sh start` the same way. It starts the side's fake leaders
65 above the hub's port, creates a hub database for the side, builds and migrates the hub, seeds it
with the side's own `tools/seed-hub-development.sh` when it has one and otherwise invites the
visitor, then starts the fake sign-in 50 above the hub's port, the hub, and hub-web. Every account
is made up, from the fake issuer's list, so nothing in a capture names a real person or host.
`tools/hub-showcase-app.sh stop` drops the database. It needs only the dev database container, no
zone.

## Paced walkthroughs

Walkthroughs are `apps/web-e2e/src/walkthroughs/*.walk.ts`, written with the verbs from
`ptah/walkthrough` and recorded by ptah's recorder, which sets every pause, glide and hold. They
call `walkthrough()` from [../apps/web-e2e/src/support/walkthrough.ts](../apps/web-e2e/src/support/walkthrough.ts)
rather than ptah's, so `prepare` and `cleanUp` get the e2e stack's API, and the recorder is given
tempestas's page parts: the 80-pixel header that stays over the page, and Material's dialogs,
selects and options. How to write one is in [the walkthroughs README](../apps/web-e2e/src/walkthroughs/README.md).

```bash
ptah walkthrough <pr> [name...]                 # the plan's walkthroughs, or the named ones, posted on the PR
ptah walkthrough --plan <file> <pr> [name...]   # the same, for a Part of #N PR
ptah walkthrough --local [name...]              # every walkthrough, with the player page, posted nowhere
ptah walkthrough --local --plan <file>          # the plan's walkthroughs, posted nowhere
```

The hub's walkthroughs, in `apps/web-e2e/src/hub-walkthroughs/`, belong to the `hub` app, so a
plan item with `"app": "hub"` records on `tools/hub-e2e-stack.sh` instead of the controller's
stack. By hand, `ptah walkthrough --local --app hub [name...]` records them with the player page,
and `npx nx record-hub-walkthroughs web-e2e` runs them with no player.

## A demo on the dev machine

A walkthrough runs on the e2e stack's simulated nodes and puts them back. The install demo needs
the opposite: a real machine set up the way its viewer will set up theirs, and left that way. A demo
does that, against the dev machine's own web app:

```bash
ptah walkthrough --local --box http://taldain:7000 admit-the-controllers-agent
```

- **The scripts are `apps/web-e2e/src/demos/*.demo.ts`**, written with the same verbs and recorded
  by the same recorder as the walkthroughs. A demo has no `prepare` or `cleanUp`: its steps are
  what the viewer is meant to do, and they stay done. The machine's name comes from its address, so a
  script never spells one out.
- **Only a dev machine.** [../apps/web-e2e/playwright.demo.config.ts](../apps/web-e2e/playwright.demo.config.ts)
  checks the machine before a browser opens, however the demo is started; `ptah walkthrough --box`
  has checked it once already. Any machine the adapter's `demos.devBoxes` does not list is refused,
  with ptah's rule. elantris, patji and braize are production machines, and an address by number
  could be any of them.
- **It starts no stack and takes no lock**, and uploads and posts nothing. The mp4 and a GIF go
  to `dist/showcase/local/demos/<name>/`, which is where a demo file reads its clips from. ptah
  records a machine only under `--local`, so a demo never reaches a PR.
- **A demo file names a timelapsed demo's mp4 itself**, as `demos/<name>/<name>.mp4`. A demo
  that waits with `timelapse: true`, as admit-the-controllers-agent does, also leaves `<name>.realtime.mp4`
  beside it, and `ptah demo` refuses a bare `demos/<name>` folder that holds two videos.
- **A demo never shares its name with a walkthrough**, of any app. A stack walkthrough clears data a
  real machine must keep, so ptah refuses its name with `--box`, even when a demo has that name too.
  Name the stack's rehearsal of a demo after it, as `claim-the-relay-lines-on-the-stack` is.
  [../tools/check-demo-names.sh](../tools/check-demo-names.sh) fails the gate on a shared name.
- **Most demos run once.** Admitting a node or claiming its pins cannot be undone from the app, so
  a demo that failed part-way is rerun on a machine purged and reinstalled.
- **Purge the machine with one command.**
  [../tools/demo-machine/purge-machine.sh](../tools/demo-machine/purge-machine.sh) takes a bare machine name, such as
  `taldain`, and refuses any machine ptah's rule for dev machines refuses before it connects; on the
  machine it refuses again unless the machine's own hostname is that name. Without `--yes` it lists
  what it would take away and changes nothing; with `--yes` it stops the tempestas units, purges the
  tempestas packages, Mosquitto and PostgreSQL with their data, deletes what `apt purge` keeps (the
  database, `/var/lib/tempestas`, the service users and groups), the apt source and the install's
  download folders, then checks that none of it is left. It refuses to purge when apt would take a
  package its lists do not name. The OS, the network, SSH and sudo stay, and so does any other
  package. It is safe to run again on a blank or half-purged machine. What it clears is listed at
  the top of [../tools/demo-machine/purge-on-machine.sh](../tools/demo-machine/purge-on-machine.sh). A stopped agent
  leaves each relay at its last level until the board restarts, and its pin's power-on level can
  switch the relay on, so disconnect every load first.

```bash
tools/demo-machine/purge-machine.sh taldain         # what it would take away
tools/demo-machine/purge-machine.sh --yes taldain   # purge, then check it is blank
```

### Purging a hand-deployed controller

elantris was set up by hand and its card can't be reached, so it is cleared in place. It is not a
dev machine, and the plain purge refuses it. `--hand-deployed` is for the controllers `purge-machine.sh`
names in `HAND_DEPLOYED_CONTROLLERS` and no other: today elantris and the rehearsal container.

```bash
tools/demo-machine/purge-machine.sh --hand-deployed elantris    # what it would take away, and what it keeps
tools/demo-machine/purge-machine.sh --hand-deployed --yes \
  --dump <file> --dump-in-s3 s3://<bucket>/<key> elantris
```

- **It takes the hand deploy too**, listed at the top of
  [../tools/demo-machine/purge-hand-deployed-on-controller.sh](../tools/demo-machine/purge-hand-deployed-on-controller.sh):
  `~/tempestas`, the hand-installed units and their drop-ins, `/usr/local/lib/tempestas`, the
  deploy's sudo rule, the `node` and `npm` links, and the leftovers in the login's home, by name.
- **It asks for the login's password**, on the terminal, since the controller has no passwordless sudo.
- **It refuses without the database dump.** The dump must be a whole one on this machine, which it
  reads to its end with Docker's `postgres:17`, and the same bytes in S3; and it must be the
  controller's newest backup, under a day old. Once the database is gone from a purge cut short, a
  rerun says it can no longer compare the dump with the controller, and still needs both copies.
- **It refuses while a relay is on**, reading each line in the agent's `agent.toml` with `pinctrl`,
  again after the server stops, and again after the agent stops. If a relay came on in between, or
  the purge ends there for any other reason, it starts again whichever of the two was running, says
  whether each started, and deletes nothing. A high pin counts as off, so a controller may be added
  to the list only if its relay board is active-low.
- **It refuses if PostgreSQL holds any other database**, or if apt would take any other package.
- **Then it asks for the controller's name**, typed, and checks at the end that the controller is
  blank.

The owner's steps for elantris, in order, are in
[Rebuilding the greenhouse](Rebuilding%20the%20greenhouse.md#purging-elantris-in-place).

**Rehearse it on a container, never on a real controller.**
[../tools/check-hand-deployed-purge.sh](../tools/check-hand-deployed-purge.sh) runs every rehearsal
in [../tools/demo-machine/rehearse-hand-deployed-purge.sh](../tools/demo-machine/rehearse-hand-deployed-purge.sh)
on throwaway containers laid out like elantris, and the Gate workflow runs it. To record the clip:

```bash
tools/demo-machine/rehearse-hand-deployed-purge.sh up
ptah terminal <pr> purge-in-place -- tools/demo-machine/rehearse-hand-deployed-purge.sh with-machine \
  ptah typed-session tools/demo-machine/purge-hand-deployed-controller.steps
tools/demo-machine/rehearse-hand-deployed-purge.sh down
```

Export the same made-up `REHEARSAL_PASSWORD` for each. ptah refuses to record elantris itself, so how
its own clip is made is left to [#431](https://github.com/gregunderwood/tempestas/issues/431).

### A hub demo through a tunnel

A hub on a machine of your own signs people in only at `http://localhost:7100`
([Hub](Infrastructure/Hub.md#on-a-machine-of-your-own)), so its demos record through an SSH tunnel:

```bash
tools/demo-machine/record-through-hub-tunnel.sh taldain hub-on-taldain
```

When other sessions share the machine, run it under the lock they take for that machine:
`flock <the machine's lock file> tools/demo-machine/record-through-hub-tunnel.sh taldain hub-on-taldain`.

- **localhost is a dev machine only at the near end of a checked tunnel.** It is in `demos.devBoxes`,
  but a tunnel could lead to any machine, so the demo config refuses `localhost` unless
  `TEMPESTAS_DEMO_TUNNEL_MACHINE` names a dev machine, and the purge refuses this machine outright.
- **The script checks the far end before it opens the tunnel.** It refuses any machine the purge
  would, and refuses unless the far end answers by that hostname, port 7100 on its loopback is held by
  the `tempestas-hub` unit's own process, and the hub answers healthy. It refuses, too, when
  something on this machine already listens on 7100. Then it opens the tunnel, records with
  `ptah walkthrough --local --box http://localhost:7100`, and closes the tunnel.
- **The sign-in is the owner's own.** Google refuses a browser under automation, so once the
  tunnel is up the script opens a plain Chrome window with a fresh profile at the hub's sign-in
  page. The owner signs in with Google there himself, then closes the window, or presses Enter if
  Chrome stays open after its window closes; after ten minutes the script gives up. It keeps
  only the hub's own `localhost` session cookies, in a mode-600 file in a private temporary
  folder, deletes the profile with Google's cookies in it, and records with that session. The
  demo starts on the signed-in sites page and its caption says the owner signed in just before.
  The folder is deleted when the script exits, so each recording needs a fresh sign-in. Nothing
  stands in for Google, and the cookies are never printed.
- **No hub session outlives the recording.** Deleting a file does not wipe it, so on every exit,
  failed or interrupted ones too, the script first signs the kept session out on the hub
  (`POST /api/auth/sign-out`) while the tunnel still reaches it, then closes the tunnel. Sign-out
  finds the session even from a refresh token the walkthrough has since rotated away. If the hub
  does not sign it out, the script says so, and the owner ends it with `DELETE /api/sessions/<id>`.
- The owner sees and opens a site only with a viewer grant of his own:
  `sudo tempestas-hub grant-viewer <slug> <the owner's email>` on the hub's machine, once.

The install chapter is a typed session on the dev machine, recorded only under `--local`:

```bash
ptah terminal --local install-first-controller -- \
  ptah typed-session tools/demo-machine/install-first-controller.steps
```

Its step script,
[../tools/demo-machine/install-first-controller.steps](../tools/demo-machine/install-first-controller.steps),
installs for real, so run it on a machine purged for the purpose.

The chapters are joined into one narrated video by the demo file
[../apps/web-e2e/src/demos/install.demo.json](../apps/web-e2e/src/demos/install.demo.json), which
names each chapter's card, narration and clips:

```bash
ptah demo --local install   # join it into dist/showcase/demos/install/ and upload nothing
ptah demo install           # join it and publish its player in the demos' own folder
```

The published copy stays until `ptah demo --remove install` takes it down. Publishing needs the media
stack deployed with ptah v0.11.0 or later; until then `ptah demo` stops and says so.

The whole install, from the first controller to the last machine joined, is the demo file
[../apps/web-e2e/src/demos/full-install.demo.json](../apps/web-e2e/src/demos/full-install.demo.json).
Each step's issue adds its clip there as a chapter, recorded on the machine from where the chapter
before left it. Chapter 3, `claim-the-relay-lines`, claims the dev machine's relay lines, so it takes
the cut-off level the owner chose for the HPS lights, the MH light and the fans, and refuses to
start without all three:

```bash
TEMPESTAS_DEMO_HPS_CUT_OFF=<On|Off> TEMPESTAS_DEMO_MH_CUT_OFF=<On|Off> TEMPESTAS_DEMO_FANS_CUT_OFF=<On|Off> ptah walkthrough --local --box http://taldain:7000 claim-the-relay-lines
```

Its scenes are shared with the stack walkthrough `claim-the-relay-lines-on-the-stack`, in
[../apps/web-e2e/src/support/claim-the-relay-lines.ts](../apps/web-e2e/src/support/claim-the-relay-lines.ts),
so the stack exercises every step the dev machine's clip records. Disconnect every load before
recording it: it switches each line on and off once. A chapter that repeats a step plays the repeats
fast, each with one caption saying what differs from the first.

Chapter 5, `add-an-agent`, adds the next machine from the leader's Hardware page, so it takes that
machine's name. Its stack walkthrough is `add-an-agent-on-the-stack`, and both take their scenes from
[../apps/web-e2e/src/support/add-hardware.ts](../apps/web-e2e/src/support/add-hardware.ts). The clip ends
with a live code on screen, so publish it only once that code has been used or has expired:

```bash
TEMPESTAS_DEMO_JOINING_MACHINE=<name> ptah walkthrough --local --box http://taldain:7000 add-an-agent
```

`replace-an-agent-on-the-stack` shows the same dialog for a machine whose card was reflashed.

Chapter 6 is a terminal clip,
[../tools/demo-machine/join-with-one-command.steps](../tools/demo-machine/join-with-one-command.steps): a
freshly flashed Pi runs the command chapter 5 made. Give it that command's code, which the recording
masks:

```bash
TEMPESTAS_DEMO_JOIN_SECRET=<code> ptah terminal --local join-with-one-command -- ptah typed-session tools/demo-machine/join-with-one-command.steps
```

It cannot be recorded yet: the adapter refuses every recording on patji, and ptah refuses a session
that types another listed machine's name, as the command does. Both rules are the owner's to change.

Chapter 8 opens with `set-the-dead-man`, which claims the pumphouse's heater and heat tape, on while
cut off, and sets their node to hold for 10 minutes. That node is another machine joined to the dev
machine's server, so the address does not name it; `TEMPESTAS_DEMO_NODE` does, and the demo refuses
to start without it:

```bash
TEMPESTAS_DEMO_NODE=<node slug> ptah walkthrough --local --box http://taldain:7000 set-the-dead-man
```

Its scenes are shared with the stack walkthrough `set-the-dead-man-on-the-stack`, in
[../apps/web-e2e/src/support/set-the-dead-man.ts](../apps/web-e2e/src/support/set-the-dead-man.ts).

Chapter 11, `a-followers-web-app`, is recorded on the controller that follows and only looks. It
takes the leader's name as the follower's own pages say it, in `TEMPESTAS_DEMO_LEADER`, and shares
its scenes with the stack walkthrough `a-followers-web-app-on-the-stack`, in
[../apps/web-e2e/src/support/a-followers-web-app.ts](../apps/web-e2e/src/support/a-followers-web-app.ts).

## Comparing scenarios

A rule or control change is shown by what it does to the equipment: the same
[sandbox scenarios](../tools/sandbox/README.md#scenarios-failures-and-edges-checked-every-time)
played on the merge-base and on the branch. What a scenario measures belongs to tempestas, so the
comparison is tempestas's own tool, named in the adapter's `scenarios.capture`. It runs from the
PR's pushed, clean head, and reads the plan's `scenario-comparison` items, or the scenarios named
after the PR.

```bash
tools/scenario-comparison/compare.sh <pr>                                  # every scenario-comparison item in the plan
tools/scenario-comparison/compare.sh <pr> cold-snap                        # only this scenario
tools/scenario-comparison/compare.sh --local origin/main broker-restart    # post and upload nothing
```

- **Each side is `tools/sandbox/scenario.sh` from its own checkout**: the merge-base in a temporary
  worktree, then head, as the virtual environments `scenarios-base` and `scenarios-head`, one
  scenario at a time. Each builds from its checkout's sample site, so a change to the site's rules
  shows too. Both play head's scenario file, so they are judged by the same expectations, and a
  scenario the PR adds is tried on the base as well: a base that cannot play it says so.
- **It is slow.** At 1x a scenario plays in real time, plus under a minute for `up.sh` on each
  side, so `broker-restart` takes about 13 minutes in all and the safety set about two and a
  quarter hours. Run it in the background. It needs what the sandbox needs, `mosquitto` and
  `mosquitto_sub` on the `PATH` among them.
- **It takes the `scenarios` stack lock** for the whole run, so two runs queue rather than compete
  for the sandbox's slots, as ptah's capture tools do. A queued run waits up
  to 4 hours, long enough for a safety set ahead of it, unless `SHOWCASE_LOCK_WAIT` says otherwise.
- **The comment**, marked `<!-- showcase-scenarios -->`, shows for each planned item and scenario
  pass or fail per expectation on each side, how long each side took with `up.sh`, the runtime of
  every wired relay with a role, and each zone's time in range and lowest temperature, with how far
  it came below or stayed above the band's floor. Time in range is read
  from `run.json`'s looks, each held until the next for at most a minute, against the band the
  Reports page reads from the zone's rules: above its highest heat on-setpoint, below its lowest
  cool one. Each side's `report.html` chart and `run.json` are linked, and `scenarios.json` holds
  it all.
- **The manifest gets one item per planned id**, with `files.data` the `scenarios.json` and
  `files["<scenario>-base-report"]`, `-base-run`, `-head-report` and `-head-run` each side's files.
  Its summary names how many expectations passed on each side and how long each took.
- **An expectation that fails at head is still posted**, since a reviewer must see it, and the tool
  exits 1. A scenario head could not play is not evidence: the report is printed, nothing is
  posted, and it exits 3. A merge-base that could not play is posted as such.

### The safety set

A change under `apps/server/src/app/rules` or the hardware seam, `apps/server/src/app/hardware`,
plans the adapter's `scenarios.safetySet` in a `scenario-comparison` item, whatever else it picks,
since each checks a promise in [Safety.md](Safety.md) that such a change could break: `stale-co2`,
`cold-snap`, `node-stops-cleanly`, `node-killed`, `broker-restart`, `spring-forward` and
`fall-back`.

`burner-sticks-on` is left out while it fails on every checkout: nothing yet notices a burner that
keeps burning after the leader turned it off. Add it once that check exists.

A safety proof that names `tools/sandbox/scenario.sh <name>` is proven by that scenario passing at
head in a current comparison, or by a Verified locally bullet that opens
`**Scenario run of <name>: passed.**` and then says what was seen. A run by hand reported in any
other form stops the proof, a pass in the comparison included.

## When to update this file

- The adapter changes: the gate, the safety triggers, the ports, the media bucket
- How `tools/showcase-app.sh` or `tools/e2e-stack.sh` sets up its stack changes
- The walkthroughs' page parts or the demos' machine rule change
- What the scenario comparison plays, measures or posts changes
- A ptah release changes something this file describes
