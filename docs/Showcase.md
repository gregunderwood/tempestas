# Showcase

## What it is

A PR's showcase is the evidence that tells its story to developers and product owners: what hurt
before, what changes, and why it can be trusted. It is decided when the issue starts, not when the
PR opens, so the implementation can build what the evidence needs, such as a stubbed follower
state the fake driver cannot reach.

The cycle and its tools are not kept here. They come from
[ptah](https://github.com/gregunderwood/ptah), shared by every project, so a change to the process
is made once, in ptah, and reaches tempestas with its next pin. Four skills from the ptah plugin
run it:

1. **Plan**, when the issue starts: `ptah:plan-showcase` posts one plan comment on the issue.
2. **Capture**, before review: `ptah:open-pr` runs the tool for each planned item, which posts it
   on the PR. A planned item that was not captured is named in the PR body with the reason.
3. **Review**: `ptah:review-round` checks the evidence against the plan, in rated rounds.
4. **Present**, after review: `ptah:present` builds a deck from the plan and the evidence and posts
   its link on the PR.

The evidence kinds, the plan format, the manifest, every `npx ptah` command and the deck are
described in the plugin's showcase reference, `plugins/ptah/reference/showcase.md` in ptah. This
file covers only what is tempestas's own: the adapter, the app the tools start, the walkthroughs'
page parts, the demos, and the scenario comparison.

## Setting it up

- **The plugin** is declared in [../.claude/settings.json](../.claude/settings.json), so a session
  in any checkout or worktree is offered it once the folder is trusted. Install it once per
  machine with `claude plugin install ptah@ptah --scope project`; the marketplace is the private
  `gregunderwood/ptah` repo, fetched with your own git credentials.
- **The tools** are the `ptah` dev dependency in [../package.json](../package.json), pinned to a
  ptah commit, so `npm ci` installs them and `npx ptah` runs them. Move the pin on purpose, in a PR
  of its own. Run `npm ci` before `npx ptah`: without ptah installed, `npx` offers an unrelated npm
  package of the same name.
- **Change the process in ptah, never here.** A fix to a skill or a capture tool is a ptah issue and
  PR, then a pin bump here.

## Key files

- [../ptah.config.json](../ptah.config.json) — the adapter: what tempestas is, for the plugin and
  the tools. `npx ptah config check` says whether it is valid, `npx ptah config show` prints it with
  the defaults filled in
- [../tools/showcase-app.sh](../tools/showcase-app.sh) — the app `ptah screenshots` and
  `ptah api-examples` start on each side: the fake-driver stack from
  [../tools/lib/fake-stack.sh](../tools/lib/fake-stack.sh)
- [../tools/e2e-stack.sh](../tools/e2e-stack.sh) — the e2e stack `ptah walkthrough` and
  `ptah video` record on
- [../tools/lib/ptah-libraries.sh](../tools/lib/ptah-libraries.sh) — lets tempestas's stack tools
  share ptah's stack locks, so a tool nested under a ptah capture runs inside its turn
- [../apps/web-e2e/src/support/walkthrough.ts](../apps/web-e2e/src/support/walkthrough.ts) —
  `walkthrough()` on the e2e stack's fixtures, and the Angular Material page parts the recorder
  needs
- [../apps/web-e2e/src/support/demo.ts](../apps/web-e2e/src/support/demo.ts) and
  [../tools/demo-box/demo-box.mjs](../tools/demo-box/demo-box.mjs) — demos on the dev box, and
  which box they may record on
- [../tools/scenario-comparison/compare.sh](../tools/scenario-comparison/compare.sh) — plays the
  plan's sandbox scenarios at the merge-base and at head, and posts the comparison

## The adapter

[../ptah.config.json](../ptah.config.json) tells ptah:

- **The gate**: the `run-many` line and both coverage runs, and the `gate` check `present` waits for.
- **The safety doc and its triggers**: [Safety.md](Safety.md), read first by the planner and the
  reviewer when a change touches the hardware seam, devices, rules, either agent or the broker,
  anything that can energise a relay. A safety item is then mandatory.
- **What exists**: pages read from `app.routes.ts` and the report tabs, API routes from the
  server's controllers, scenarios from `tools/sandbox/scenarios`.
- **How to start the app**: `tools/showcase-app.sh`, on ports 7020 and 4220 for screenshots and
  7050 and 4250 for API examples, with curl lines shown against `localhost:7000`.
- **How to record**: walkthroughs and video through `tools/e2e-stack.sh` on 7030 and 4230;
  red-green specs by the Nx project holding them, found by its `project.json`.
- **Which hosts a terminal recording may never name**: elantris, patji, braize and taldain.
- **Where media goes**: the `tempestas-pr-media` stack in `ca-central-1`, through the `wayfinder`
  profile, under `pr/tempestas/<pr>/`. PRs captured before ptah keep their media under `pr/<pr>/`.
- **What makes evidence stale**: for screenshots, walkthroughs and API examples, the app's sources
  and what sets each up; any other kind counts the whole checkout.

Change the adapter, not ptah, when tempestas changes one of these.

## The app the tools start

`ptah screenshots` and `ptah api-examples` run `tools/showcase-app.sh start` in each side's
checkout, with the head checkout's copy of the script, so a base that predates it is still shot.
It creates a database for the side, builds and migrates the server, copies zones from the dev
database, starts the server with the fake hardware driver, admits the two simulated nodes, puts a
device on each simulated relay pin, waits for the first readings and rules cycle, and seeds 30
days of history when the screenshots asked for `--history`. All of that runs on a setup port, 100
above the one ptah gave, since `ptah api-examples` sends its requests as soon as the server
answers ([ptah#20](https://github.com/gregunderwood/ptah/issues/20)). The server is then restarted
on ptah's port and the web app started. No relay is real: the fake driver only records what it
is told. ptah stops it after each side, and `tools/showcase-app.sh stop` drops the database.

It needs the dev database up, `docker compose up -d`, with at least one zone.

## Paced walkthroughs

Walkthroughs are `apps/web-e2e/src/walkthroughs/*.walk.ts`, written with the verbs from
`ptah/walkthrough` and recorded by ptah's recorder, which sets every pause, glide and hold. They
call `walkthrough()` from [../apps/web-e2e/src/support/walkthrough.ts](../apps/web-e2e/src/support/walkthrough.ts)
rather than ptah's, so `prepare` and `cleanUp` get the e2e stack's API, and the recorder is given
tempestas's page parts: the 80-pixel header that stays over the page, and Material's dialogs,
selects and options. How to write one is in [the walkthroughs README](../apps/web-e2e/src/walkthroughs/README.md).

```bash
npx ptah walkthrough <pr> [name...]        # records on the e2e stack and posts them on the PR
npx ptah walkthrough --local [name...]     # records them and writes the player page, posting nothing
```

The hub's walkthroughs, in `apps/web-e2e/src/hub-walkthroughs/`, record against the hub stack
instead, with `npx nx record-hub-walkthroughs web-e2e`: see [Hub.md](Infrastructure/Hub.md).

## A demo on the dev box

A walkthrough runs on the e2e stack's simulated nodes and puts them back. The install demo needs
the opposite: a real box set up the way its viewer will set up theirs, and left that way. A demo
does that, against the dev box's own web app:

```bash
DEMO_BOX_URL=http://taldain:7000 PTAH_RECORDINGS_FOLDER=dist/showcase/local/demos \
  npx playwright test --config apps/web-e2e/playwright.demo.config.ts apps/web-e2e/src/demos/admit-the-box.demo.ts
```

- **The scripts are `apps/web-e2e/src/demos/*.demo.ts`**, written with the same verbs and recorded
  by the same recorder as the walkthroughs. A demo has no `prepare` or `cleanUp`: its steps are
  what the viewer is meant to do, and they stay done. The box's name comes from its address, so a
  script never spells one out.
- **Only a dev box.** [../apps/web-e2e/playwright.demo.config.ts](../apps/web-e2e/playwright.demo.config.ts)
  refuses any box but taldain before a browser opens: elantris, patji and braize are production
  boxes, and an address by number could be any of them.
- **It starts no stack and takes no lock**, and uploads and posts nothing. The mp4 goes to
  `dist/showcase/local/demos/<name>/`.
- **Most demos run once.** Admitting a node or claiming its pins cannot be undone from the app, so
  a demo that failed part-way is rerun on a box purged and reinstalled.

ptah has no demo mode yet, so this runs Playwright directly and makes no GIF:
[ptah#16](https://github.com/gregunderwood/ptah/issues/16). Nor can a terminal session reach the
dev box yet, for the install chapter's typed session: [ptah#13](https://github.com/gregunderwood/ptah/issues/13).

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

## What ptah does not do yet

tempestas dropped its copies of the tools when it moved to ptah, including four changes made here
while ptah was being extracted. Each is a ptah issue rather than a copy kept here:

- Typed terminal sessions on the dev box: [ptah#13](https://github.com/gregunderwood/ptah/issues/13)
- apt's pinned progress bar in a terminal recording: [ptah#14](https://github.com/gregunderwood/ptah/issues/14)
- A review answer's bare or linked lead, read by `present`: [ptah#15](https://github.com/gregunderwood/ptah/issues/15)
- Demos on the dev box: [ptah#16](https://github.com/gregunderwood/ptah/issues/16)
- Waiting for the app's own setup before sending API requests: [ptah#20](https://github.com/gregunderwood/ptah/issues/20)

## When to update this file

- The adapter changes: the gate, the safety triggers, the ports, the media bucket
- How `tools/showcase-app.sh` or `tools/e2e-stack.sh` sets up its stack changes
- The walkthroughs' page parts or the demos' box rule change
- What the scenario comparison plays, measures or posts changes
- ptah gains one of the features above, and tempestas uses it
