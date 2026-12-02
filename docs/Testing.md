# Testing

## What it is

Vitest, colocated `*.spec.ts`, and a deliberately **narrow** coverage target. The old repo had zero
real tests — `tests/services/set_device_states_test.py` is an empty file — so the temptation is to
test everything. Resist it. This system runs a heater in a greenhouse in winter; effort goes where a
wrong answer has physical consequences.

Coverage **thresholds** are enforced on exactly two paths, both in
[../apps/server/vitest.config.ts](../apps/server/vitest.config.ts): `src/app/devices/**` and
`src/app/rules/**`, at 90% lines / 90% functions / 85% branches / 90% statements. `libs/domain`
collects coverage but sets no thresholds. Everything else is smoke-tested.

Coverage only runs when asked — `npx nx test server --coverage` — and it is **part of the gate**,
because a threshold nobody runs is decoration. It went unrun through phases 1-4 and was failing when
phase 5 first checked it.

An `exclude` list keeps modules, controllers, DTOs, entities and `*.fixtures.ts` test helpers out of
the measurement. A controller here is one line of delegation and a DTO is a declaration; counting
them makes the number describe how much boilerplate exists rather than whether the interlocks are
tested. A fixture runs in full whenever a test uses it, so counting it only inflates the number.

## Key files

- [../vitest.workspace.ts](../vitest.workspace.ts) — discovers each project's own vitest config
- [../apps/server/src/app/devices/device-state.spec.ts](../apps/server/src/app/devices/device-state.spec.ts) — the interlock boundaries
- [../apps/server/src/app/nodes/node-registry.spec.ts](../apps/server/src/app/nodes/node-registry.spec.ts) — the admission gate as pure functions
- [../apps/server/src/app/hardware/fake-hardware.service.spec.ts](../apps/server/src/app/hardware/fake-hardware.service.spec.ts) — proves the simulator is a closed loop
- [../apps/server/src/app/common/clock.ts](../apps/server/src/app/common/clock.ts) — `Clock` / `SystemClock` / `FixedClock`

## How it works

### Run commands

```bash
npx nx run-many -t lint,typecheck,test,build,migration-round-trip     # the gate — always this before declaring done
npx nx test server                     # one project
npx nx test server -- device-state     # one file, by substring
```

The same gate, coverage included, runs on GitHub Actions for every PR and every push to `main`,
from [../.github/workflows/gate.yml](../.github/workflows/gate.yml). It runs the Python apps on 3.11,
Debian bookworm's, and a second job runs the Linux agent on 3.13, trixie's, as nodes run both.

`tools/` is an Nx project too, where it sits: `tools:test` runs the `node:test` specs in
`tools/lib/`, and `tools:lint` runs eslint over its `.mjs` and `.cjs` scripts. The shell and Python
scripts there are not checked.

`migration-round-trip` needs Docker: it runs every migration against a throwaway Postgres. Its
config is [../apps/server/vitest.round-trip.config.ts](../apps/server/vitest.round-trip.config.ts),
named so the workspace does not pick it up as part of `test`. It also runs any
`src/**/*.postgres.ts` spec: raw SQL that a mocked repository would pass whatever it said, such
as the reading-break walk in [reading-breaks.postgres.ts](../apps/server/src/app/readings/reading-breaks.postgres.ts).
[site-snapshot.postgres.ts](../apps/server/src/site-snapshot/site-snapshot.postgres.ts) reads the
migrated schema itself, so a new table or column fails it until it is marked exported or left out
of a [site snapshot](Infrastructure/Site%20Snapshots.md).
[load-site-snapshot.postgres.ts](../apps/server/src/site-snapshot/load-site-snapshot.postgres.ts)
loads the committed sample site into a fresh database, including one taken at an older migration,
which it migrates forward.
Each such spec creates its own database in the same container.

Vitest globals are on: `describe`, `it`, `expect` and `vi` need no import.

**A green `test` run does not mean it compiles.** Vitest transpiles without typechecking. Only
`build` will catch a type error. This has already bitten twice.

### The e2e smoke test

The smoke test is one Playwright spec, [../apps/web-e2e/src/e2e/smoke.spec.ts](../apps/web-e2e/src/e2e/smoke.spec.ts).
It checks that the shell loads, that the dashboard shows a node card, and that the rail and the
phone menu both reach Zones and Nodes. It needs no server, broker or database:

```bash
npx nx e2e web-e2e     # starts nx serve web itself, or reuses one on :4200, runs headless, 15 to 40 s
```

- **It runs in the installed Google Chrome**, `channel: 'chrome'`, so Playwright downloads no
  browser. The screenshot tool drives the same Chrome.
- **The API is stubbed with `page.route`** in
  [../apps/web-e2e/src/support/stub-api.ts](../apps/web-e2e/src/support/stub-api.ts). Any `/api`
  call it does not know gets a 501 instead of reaching the dev proxy, which has no server behind
  it.
- **The socket is answered with `page.routeWebSocket`**, set up before the app loads, in
  [../apps/web-e2e/src/support/fake-realtime-server.ts](../apps/web-e2e/src/support/fake-realtime-server.ts).
  No server or proxy is asked. It speaks just enough Engine.IO v4 and Socket.IO v5 to connect and
  push the events it is given.
  Readings reach the dashboard only over it, so the node card proves the socket path works.
- **Fixtures are typed against `@tempestas/domain`**, so a contract change breaks
  `web-e2e:typecheck` in the gate even though the spec itself is not run there.
- **It runs only the specs in `src/e2e/`.**
  [../apps/web-e2e/playwright.config.ts](../apps/web-e2e/playwright.config.ts) points the Nx
  preset at them, because the stack specs fail without the server `tools/e2e-stack.sh` starts. The
  `e2e` target is inferred by `@nx/playwright` from that config.
- **It is not in the gate.** It needs Google Chrome, which the Pi does not have (see Pitfalls), so
  the gate would fail there, and a dev server start makes it the slowest target by far. The gate does
  lint and typecheck every spec.

### Use cases on a real stack

The smoke test stubs the server, so it cannot show a behaviour that runs through it, such as
updating a node. The specs in [../apps/web-e2e/src/stack](../apps/web-e2e/src/stack) drive those
use cases through the page against a real server instead:

```bash
tools/e2e-stack.sh                         # every stack spec, headless, about 2 minutes in all
tools/e2e-stack.sh apps/web-e2e/src/stack/node-update.spec.ts --headed
```

- **It starts the same throwaway stack as the PR screenshots**, from
  [../tools/lib/fake-stack.sh](../tools/lib/fake-stack.sh): a database `tempestas_e2e_stack`, the
  zones copied from the dev database, the server with `HARDWARE_DRIVER=fake`, both simulated nodes
  admitted, and `nx serve web` proxied to it. Ports 7030 and 4230, or `E2E_STACK_SERVER_PORT` and
  `E2E_STACK_WEB_PORT`. It tears everything down, even on failure.
- **It offers fake `agent-linux` releases 1.2.0 and 1.2.1**, written by
  [../tools/lib/write-fake-agent-releases.mjs](../tools/lib/write-fake-agent-releases.mjs), with
  `AGENT_RELEASES_URL` set, so the simulated Pi is offered an update and then a roll back.
- **The specs share one server**, so they run one at a time, in order, and leave it as they found
  it: the update spec rolls the Pi back to 1.2.0. Each spec is `serial`, so a failing test skips
  the tests after it, which build on it. Each test still gets a fresh browser context.
- **It runs only the specs in `src/stack/`**, with
  [../apps/web-e2e/playwright.stack.config.ts](../apps/web-e2e/playwright.stack.config.ts). The
  script passes the web app's URL in `E2E_STACK_BASE_URL`.
- **Options after the script name go to `playwright test`**, such as a spec path, `--grep` or
  `--headed`. A path filters by match against each spec's full path.
- **It is not in the gate**, for the same reasons as the smoke test, and it needs Docker.

### A virtual environment from a site snapshot

The sandbox ([../tools/sandbox/README.md](../tools/sandbox/README.md)) runs the real server, the
real agents and the real broker ACL against a simulated world, built from a site snapshot:

```bash
tools/sandbox/up.sh                                  # the made-up sample site
tools/sandbox/up.sh --from snapshots/elantris-….jsonl.gz   # a real site, never committed
```

Use it to see a change against a site's own zones, nodes, devices and last 14 days, and its rules
switching simulated relays, before it reaches the site. It is not in the gate: it needs Docker,
Mosquitto and a few minutes to build. What the gate does check is each piece on its own: the loader
against Postgres, the world and agent configs planned from a snapshot
([../apps/sim/tests/test_environment_from_snapshot.py](../apps/sim/tests/test_environment_from_snapshot.py)),
and the agent reading its sensors from the world.

### Scenarios: the failures and edges docs/Safety.md promises

`tools/sandbox/scenario.sh <scenario>` plays a scenario file from
[../tools/sandbox/scenarios](../tools/sandbox/scenarios) in a virtual environment of its own: a
sensor dropping out, a relay sticking, a cold snap. It judges the expectations written in the same
file as it plays, exits non-zero on a failure, and leaves a report chart in the run directory. Run
the one that covers a change to the rules engine, the stale policy or the heated zones before the
PR; the set and the format are in the
[sandbox README](../tools/sandbox/README.md#scenarios-failures-and-edges-checked-every-time). Not in
the gate yet, for the same reasons as the sandbox; the scenario format, the judges and the report
are, in [../apps/sim/tests/test_scenarios.py](../apps/sim/tests/test_scenarios.py).

### Screenshots on a PR

What a PR shows is planned when its issue starts, in a showcase plan on the issue. Screenshots and
the video below are two of its evidence kinds; see [Showcase.md](Showcase.md).

A diff does not show what a page looks like on a phone, or what it looked like before. Any PR that
changes what a page shows posts before-and-after screenshots at desktop and phone width before
review, and the reviewer compares them:

```bash
tools/pr-screenshots.sh 138 dashboard nodes nodes/sim-pi       # <pr> then page paths
tools/pr-screenshots.sh --after-only 138 reports/new-report    # a page that did not exist before
tools/pr-screenshots.sh --history 139 reports/runtime           # with 30 days of simulated history
tools/pr-screenshots.sh 192 reports=reports/freeze-margin       # a page that moved: <before>=<after>
```

A page given as `<before>=<after>` is shot at the first path on the base and the second on the PR,
for a page whose URL the PR changes; the comment names both. Each report is its own tab, such as
`reports/freeze-margin`, so a report is shot by its path.

Run it from a checkout of the PR's branch, committed and pushed: it refuses if `HEAD` is not the
PR's head commit or if tracked files have changes. It also refuses, before starting anything, if
it cannot find the PR media bucket (see [Where PR media is stored](#where-pr-media-is-stored)). It
then:

- **checks out the base** for "before": the merge-base of the PR with its base branch, in a
  temporary worktree, so before and after differ only by this PR. `--after-only` skips it.
- **starts a stack for each side in turn**: a fresh database `tempestas_pr_<pr>_before` or
  `_after` in `tempestas-db`, migrated with that side's own migrations, the zones copied from the
  dev database `tempestas`, the server with `HARDWARE_DRIVER=fake`, both simulated nodes admitted
  and a device created on each relay pin with its zone's roles, so the rules switch them and the
  pages show equipment, and `nx serve web` proxied to it. A pin left over takes a role that no pin
  on the zone's own node could carry, so a zone whose node is sensor-only, like the greenhouse
  here, still gets its CO2 generator on the other node's spare relay.
- **seeds 30 days of history with `--history`**, using each side's own seeders (this checkout's
  when the base has none), once the devices are created and the first real readings have arrived:
  `tools/seed-runtime-history.mjs`, then `tools/seed-reading-history.mjs`. See below.
- **uses ports 7020 and 4220**, and refuses to start if anything listens on either. Other ports:
  `PR_SCREENSHOTS_SERVER_PORT` and `PR_SCREENSHOTS_WEB_PORT`.
- **takes each page at 1280 px and 390 px, the full height of the page**, with headless Chrome
  driven over its DevTools protocol by `tools/lib/full-page-screenshot.mjs`. The phone shot is a
  mobile viewport at twice the scale. Each waits for the page to settle first, as Chrome's
  `--virtual-time-budget` does: its clock runs for 8 s, paused while any request is pending. A
  long page makes a tall image; the comment shows it small and links to the full-size file. It
  needs Node 22.4 or later, for the built-in `WebSocket`.
- **uploads the images to the PR media bucket**, into a folder of their own for this run.
- **posts one "Screenshots" comment**, a Before and After table per page, or updates it on a rerun
  to point at the new run's folder.
- **tears everything down**, even on failure: the processes stopped, both databases dropped, the
  base's temporary worktree removed.

### Video of a PR

A screenshot shows one moment. For a PR about behaviour, such as a press, a confirmation, then a
node working through an update, the reviewer watches the stack specs run instead:

```bash
tools/pr-video.sh 164                                             # every stack spec
tools/pr-video.sh 164 apps/web-e2e/src/stack/node-update.spec.ts  # only these
```

Like the screenshots, it runs from the PR's pushed, clean head, and checks for the PR media
bucket before recording. It then:

- **needs ffmpeg**: `$FFMPEG` if set, otherwise `ffmpeg` on the `PATH`. It stops before recording
  if there is neither. Install it with `sudo apt install ffmpeg`.
- **records the specs** by running `tools/e2e-stack.sh` with `E2E_STACK_VIDEOS_FOLDER` set, which
  turns on Playwright's video of each test at 1280 × 860. A failing spec stops it, so only a
  passing run is posted. Playwright records with its own small LGPL ffmpeg build, which the script
  fetches into Playwright's cache with `npx playwright install ffmpeg` the first time.
- **joins each spec's tests into one mp4**. The reporter in
  [../apps/web-e2e/src/support/test-videos-reporter.ts](../apps/web-e2e/src/support/test-videos-reporter.ts)
  collects each test's webm in run order, and
  [../tools/pr-video/join-test-videos.mjs](../tools/pr-video/join-test-videos.mjs) encodes them
  with libx264, joins them, and writes `<spec>.test-starts.json`: where each test starts in the
  joined video. The player and the comment list these as steps.
- **converts each mp4 to a GIF** with the same ffmpeg. GitHub plays a GIF inline in a comment but
  not an mp4 posted through the API.
- **writes a player page to `dist/pr-video/<pr>/`**: `index.html` from
  [../tools/pr-video/player.html](../tools/pr-video/player.html), `videos.json`, and the mp4s. It
  plays each video with speed from 0.25× to 2×, frame stepping, and a jump to each test.
- **uploads the player, the mp4s and the GIFs** to the PR media bucket, into one folder for this
  run, and posts or updates one "Video" comment. For each spec, the comment gives its tests as
  steps, the GIF inline, a link to the player, and a link to download the mp4.

Anyone who can read the PR can open the player: it is served from the same folder as the videos.

### Paced walkthroughs

A PR video is the stack specs at test speed: no captions, no pause on the result, and a wait for a
node looks the same as a click. A walkthrough is a story for a person instead, with its own short
script and a recorder paced for reading:

```bash
tools/showcase/walkthrough.sh 270                      # every walkthrough, posted on PR #270
tools/showcase/walkthrough.sh 270 node-configuration   # only this one
npx nx record-walkthroughs web-e2e                     # record them locally, post nothing
WALKTHROUGH_TEMPO=present npx nx record-walkthroughs web-e2e   # slower, with larger captions
```

- **The scripts are `apps/web-e2e/src/walkthroughs/*.walk.ts`**: scenes of `caption`, `click`,
  `type`, `choose`, `waitFor` and `emphasis`. How to write one is in
  [../apps/web-e2e/src/walkthroughs/README.md](../apps/web-e2e/src/walkthroughs/README.md).
- **Every wait comes from [../tools/showcase/pacing.mjs](../tools/showcase/pacing.mjs)**, which
  has tests in the tools gate. The cursor glides 300–1000 ms by distance and rests 350 ms before
  the click; typing runs at about 14 characters a second, and anything longer than 1.8 s of typing
  is pasted; a caption is held `max(1.2 s, words × 280 ms + 800 ms)` after the page settles; an
  emphasis holds 2.5 s; scrolling takes 600 ms; each scene opens on a 2 s chapter card. A scene
  over 30 s or a walkthrough over 3 minutes is warned about. `present` slows all of it by 1.35×
  and enlarges the captions. Authors never write a wait.
- **The recording is a sharp 1920 × 1080 of the app's 1280-pixel layout.** The walkthrough config,
  [../apps/web-e2e/playwright.walkthrough.config.ts](../apps/web-e2e/playwright.walkthrough.config.ts),
  runs Chrome with `--force-device-scale-factor=1.5` as well as `deviceScaleFactor: 1.5` on a
  1280 × 720 viewport. Without the flag, Playwright's screencast comes out at 1280 × 720 whatever
  the scale factor; with it, the frames are rendered at 1.5×. The page is not zoomed, so menus,
  dialogs and click points line up as in the app.
- **Frames come from `page.screencast`**, as JPEGs, into `dist/showcase/walkthroughs/<name>/frames`.
  Each output frame at 30 fps shows the newest frame that had arrived by its wall-clock time, so a
  still page repeats its last frame. Frames of any other size, such as the first ones at the
  window's size, are dropped. They are encoded after the run, with libx264 at CRF 18, so a slow
  encoder never holds the screencast back.
- **The cursor, captions and spotlight are overlays** through `page.screencast.showOverlay`, and
  chapter cards are `showChapter`. Playwright's own `showActions` cursor is not used: it glides in
  at most 400 ms, too short for a long move.
- **A caption never covers what is being shown.** A caption describes the step after it, so that
  step's target is scrolled into view first. The caption is measured in the page and placed at the
  bottom, at the top, or beside an open dialog, whichever clears both that target and any dialog;
  [../tools/showcase/caption-placement.mjs](../tools/showcase/caption-placement.mjs) chooses, with
  tests, and the run warns about any caption that still lands on its subject. A click that moves
  to another page or opens or closes a dialog takes the caption away, since it described what was
  on screen before. The cursor moves off anything spotlighted.
- **A real wait is recorded in full, on screen, then squeezed.** `waitFor` first brings its
  target into view, and the wait is timed from there. A `waitFor` with `{ timelapse: true }` that
  took 3 s or more is sped up to 2 s with ffmpeg's `trim` and `setpts`, under a "⏩ 8 s later"
  badge giving the real seconds. A shorter wait plays at real speed, and with no time-lapse the
  real-time video is the final one, not encoded twice. A time-lapse is never unlabelled: latency
  is part of what the system does.
- **Each walkthrough writes a folder**: `<name>.mp4`, `chapters.json`, `captions.vtt`,
  `poster-<n>.png` (after each chapter card, and the end), `walkthrough.json`, and `timeline.json`,
  which has every step's measured and planned times, for checking the pacing.
- **`walkthrough.sh` posts them** the way `tools/pr-video.sh` posts videos: one player page from
  [../tools/pr-video/player.html](../tools/pr-video/player.html), with each chapter as a step, the
  mp4s, GIFs, captions, posters and `<name>.timeline.json` uploaded to the PR media bucket, and
  one comment marked `<!-- showcase-walkthrough -->`, updated on a rerun. It also adds or replaces
  a `walkthrough` item per walkthrough in `dist/showcase/<pr>/manifest.json`.
- **`record-walkthroughs` is not in the gate.** It runs every walkthrough on the e2e stack, so a
  walkthrough that no longer matches the app fails the next time anyone records it.

### Where PR media is stored

Screenshots, GIFs, mp4s and the player go to an S3 bucket and are served from S3's own HTTPS
address. Nothing is committed to git, so clones do not grow with every PR. The bucket is defined
in [../tools/pr-media/stack.yml](../tools/pr-media/stack.yml):

- **Each run uploads to `pr/<pr>/<commit>-<time>/`.** No file is ever replaced, so a comment's
  links keep showing what that run made, and browsers and GitHub's image proxy can cache every
  file for good.
- **A lifecycle rule deletes media `MEDIA_RETENTION_DAYS` days after upload**, 180 days now, set in
  [../tools/lib/pull-request-media.sh](../tools/lib/pull-request-media.sh) and passed to the stack
  by the deploy. An older PR keeps its comments, but their images and links stop working.
- **The media is public by URL.** GitHub fetches comment images through its own proxy, so the
  bucket policy lets anyone read a file under `pr/` who has its link. Nothing can list the bucket.
  Every recording runs on the fake driver; keep real hosts, addresses and names out of the frames.
- **Uploading needs AWS credentials.** Sign in with `aws login`, and set `AWS_PROFILE` if the
  account's profile is not the default. A sign-in that has expired stops the tools before they
  record anything. For a dedicated user or a CI role, attach the stack's `PublisherPolicyArn`
  output: it allows only uploads under `pr/` and reading the stack's outputs.

The tools find the bucket and its address from the outputs of the `tempestas-pr-media` stack in
`ca-central-1`. To create it, or to change it after editing the template:

```bash
tools/pr-media/deploy.sh
```

CloudFront is not used: this AWS account must be verified by AWS Support before it can create a
distribution. The tools read the media's address from the stack's `MediaDomain` output, so putting
CloudFront in front later is a change to the template alone.

Earlier PRs stored their media on the `pr-screenshots` branch. That branch is frozen: nothing
is added to it, and old comments still link to it. **Never delete or force-push it**, or the
images on those PRs break.

### Simulated runtime history

The server stamps every `pin_transitions` row with the real time, so a fresh stack has minutes of
history, and a report over 30 days shows nothing. `tools/seed-runtime-history.mjs <database>`
writes 30 days of it for every device already in a database. Run it once the stack has its first
real readings, since the heaters follow the temperatures seeded for the probes that have reported:

```bash
node tools/seed-runtime-history.mjs tempestas   # the everyday dev database
```

- **Only a dev or screenshot database.** The name must be `tempestas_dev`, `tempestas_dev_<suffix>`
  or `tempestas_pr_<n>_before|after`, or `tempestas` itself when the `tempestas-db` container was
  started by this repo's `docker compose` (it carries the compose service label `db`). Production
  uses the same container and database names but starts its container with `docker run`, so there
  `tempestas` is refused. It only ever reaches the `tempestas-db` container: no MQTT, no GPIO.
- **Heaters follow the seeded temperatures, as the rules would.** A heater or heat tape under the
  rules, whose zone owns its role and has a heat `thermostat` rule for it, switches by the
  temperature the readings seeder writes for that zone's probes, read through the rule's sensor
  source (`min`, `mean`, `node:`...): on strictly below `onAtC`, off strictly above `offAtC`, and
  not back on until the device's `onDelayDuration` after it went off. Both seeders compute those
  temperatures from the same seeded functions in `tools/lib/simulated-readings.mjs`, so neither
  reads the other's rows and the order they run in does not matter. After a probe's seed ends, the
  heater holds that probe's first real reading. A heating device switched to manual, or with no such
  rule, or whose rule has no probe that has reported, runs by the night pattern below and the seeder
  says so.
- **One deliberate fault night.** The night 17 days ago, 20:00 to 07:00, the zone's heat tape (or
  its heater, if no heat tape there follows a thermostat) fails to come on, and goes off if it was
  on, while the zone drops to about 0.6 °C. The heater in a zone with both still comes on. The
  freeze-margin report flags that night as heat off while cold. The night 4 days ago is as cold,
  with every heat source on, so it shows the heat on and still close to freezing instead.
- **Plausible, and the same every run.** Other roles run by a daily pattern in the zone's timezone:
  fans and lights by day, an unruled heater mostly at night, longest on the cold nights the
  readings seeder shows, and a CO2 generator through the night like a heater and for about 40% of
  each day, enriching. Six days ago every line short-cycles from 10:00 to 14:00, heaters
  included. Twelve days ago the first node by slug drops out from 01:30 to 05:00: a `node-offline`
  row, unknown, as the server writes it, then a known row when it returns. The pattern is seeded
  from each line and day, not random.
- **Rerunnable.** It replaces each device pin's rows from local midnight 30 days back to now, ends
  on the state the pin is in now so the server carries on from it, and moves each device's
  `created_at` back to the start of that window, so the report counts all 30 days.
- **Its specs** run in the gate as `tools:test` (`npx nx test tools`, which runs
  `node --test tools/lib/*.test.mjs`). They need no Docker and no database: the refusal specs stop
  before any `psql`, and a missing `docker` only makes `tempestas` refused too.

### Simulated temperature readings

The zone history chart shows the last 24 hours and the reports look back 30 days, but a fresh stack
has only the readings since it started. `tools/seed-reading-history.mjs <database>` writes 30 days
of `sensor_readings` for every probe that has reported, so run it once the stack has its first
readings:

```bash
node tools/seed-runtime-history.mjs tempestas
node tools/seed-reading-history.mjs tempestas
```

- **Only a dev or screenshot database**, by the same rule as the runtime history above.
- **One reading a minute per probe**, from local midnight 30 days back: about 44,000 rows a probe,
  so about 88,000 on a screenshot stack's two probes.
- **Plausible, and the same every run.** Coldest at 06:00 and warmest at 15:00 in the zone's
  timezone, eased between the two, with a little noise and a small fixed offset per probe. The
  runtime history switches the heaters by these same temperatures. The nights 4 and 17 days ago drop
  to about 0.6 °C, for the freeze-margin report to flag; every other night stays above about 2 °C.
  Humidity and CO2 are written only if the probe has ever reported them, and are null otherwise.
  CO2 rises overnight and is drawn down to about 430 ppm by mid-afternoon, except in a zone with a
  `co2-burner` rule: there each afternoon peaks somewhere from 500 ppm short of the rule's
  `co2OnPpm` to 200 ppm over it, so the CO2 enrichment report has days that met the target and
  days that fell short.
- **The outage night is a gap.** The first node by slug sends no readings from 01:30 to 05:00 twelve
  days ago, the same outage the runtime history writes, so the node health report lists it. When no
  other node reads that node's zone, the night is also written to `stale_sensor_periods` for each
  role the zone owns, from the sensors' maximum age after 01:30 to 05:00, with the rule's
  `onStale` policy. A rerun replaces only periods that start inside the seeded stretch, where no
  real evaluation can have written one.
- **Never touches a real reading.** Each seeded row has `boot_id` `seeded-history`. A rerun deletes
  only those rows, for the probes it reseeds, so it never doubles them. Each probe's seed stops just
  before its first real reading at or after the window start, so nothing at or after that reading
  is written over, and real readings older than the window are left alone. Its last hour leans
  toward that first real reading, so the chart does not jump where the seed ends. A probe that
  already has a real reading at the window start gets none, and one with no real reading in the
  window is skipped, so a long-dead sensor never looks alive.

A screenshot cannot show interaction, and the fake driver always leads. For a state reached by
clicking (an open menu, a drag) or one the fake driver cannot produce (a follower), take the
screenshots with Playwright against the e2e test's stubbed API and fake socket, on the base and on the
branch, and add them to the same branch the same way.

### The rule that makes the important tests possible

**No code in `rules/` or `device-state.ts` may call `new Date()`.** Time enters as an argument, and
services take an injected `Clock`:

```ts
const service = new DevicesService(repo, nodeRepo, hardware, new FixedClock(NOW));
```

That is what lets a cooldown boundary be asserted to the second, and what makes the DST cases
writeable at all.

### Three kinds of test, in descending order of value

1. **Pure decision functions.** `device-state.ts`, `node-registry.ts`, `rules/`. No mocks, no
   fixtures beyond a literal, one assertion per behaviour. Most of the safety-relevant coverage
   lives here and it is the cheapest to write.
2. **Service tests with hand-rolled fakes.** An in-memory table object rather than a mocking
   framework, so a whole lifecycle can be asserted end to end (`makeService([...])` in
   `nodes.service.spec.ts`). No `@nestjs/testing` module compilation — the services take
   constructor arguments, so `new Service(...)` is enough and runs in milliseconds.
3. **The fake hardware driver as an integration seam.** Because it is a closed loop, "burner on →
   CO2 climbs → rule turns it off" is assertable with no Pi, no broker and no relays.

## Patterns to follow

### ✅ Name the behaviour and the reason, not the method

```ts
it('refuses during the cooldown and publishes NOTHING', ...)
it('never changes the status of a node that already exists', ...)
it('does not treat an LWT as a sighting', ...)
```

A test name is the shortest place to record why the behaviour matters. `it('should return false')`
records nothing.

### ✅ Put the "why" above the test when it encodes a safety property

```ts
// The gate would be theatre if a node could re-announce its way past it.
it('never changes the status of a node that already exists', async () => { ... });
```

### ✅ Assert the boundary, not the middle

```ts
expect(dto.canTurnOnAt).toBe('2026-01-10T12:04:00.000Z'); // offAt + exactly 300s
```

Every threshold gets its boundary values: `25.9 / 26.0 / 27.0 / 27.1`, window edges
`06:29 / 06:30 / 18:29 / 18:30`, `onDelayDuration === 0`, and the `onAt === offAt` tie.

### ✅ Assert that nothing happened, when nothing happening is the point

```ts
await expect(service.turnOn('dev-1')).rejects.toMatchObject({
  response: { code: ApiErrorCode.DeviceCooldown },
});
expect(setPin).not.toHaveBeenCalled();
expect(save).not.toHaveBeenCalled();
```

A refusal that still published, or still persisted, is the bug. Half of these tests exist to prove
a *non-*effect.

### ✅ Hand-rolled fakes over deep mock chains

```ts
const nodeRepo = {
  findOne: vi.fn(async ({ where }) => rows.find(...) ?? null),
  save: vi.fn(async (row) => { if (!rows.includes(row)) rows.push(row); return row; }),
} as unknown as Repository<NodeEntity>;
```

The `as unknown as Repository<T>` cast is accepted here: the alternative is a full TypeORM double,
which tests TypeORM rather than the service.

### ❌ Don't mock the thing under test's own logic

```ts
const service = new NodesService(...);
vi.spyOn(service, 'resolveForSample').mockResolvedValue(...);   // ❌ in a NodesService spec
```

Mock it in the _consumer's_ spec (`readings-ingest.service.spec.ts` does), never in its own.

### ❌ Don't let a spec depend on wall-clock time

```ts
const service = new DevicesService(repo, nodeRepo, hardware, new SystemClock()); // ❌
```

### ❌ Don't leave a `jest` artifact anywhere

`find . -name 'jest*' -not -path './node_modules/*'` must come back empty. The reference monorepo
left Jest configs behind after moving to Vitest and both runners half-work.

## Pitfalls

- **Thresholds cover `app/devices` and `app/rules` only**, and via the coverage `include` list —
  a new safety-critical module needs adding to that list or its coverage silently doesn't count.
  Adding a threshold to `app/readings` or `app/nodes` is not the goal; adding a boundary case to
  `app/rules` is.
- **The DST tests are the reason for the port**, and they live in
  [../apps/server/src/app/rules/local-time.spec.ts](../apps/server/src/app/rules/local-time.spec.ts):
  explicit UTC instants across the March and November `America/Vancouver` boundaries, the two
  distinct instants that both read 01:30 local, and a January and a July instant at the same UTC
  wall time resolving an hour apart. The Python version fails the last of those. Note what they
  deliberately do _not_ assert: the two 01:30 instants get the _same_ minute-of-day, because "is it
  night?" has one answer at 01:30 however often 01:30 happens.
- **The never-been-on interlock is a known porting landmine.** Python's `can_turn_on` compares
  `can_turn_on_at() < utcnow()` where the never-on branch internally returns _its own_ `utcnow()` —
  so `t0 < t1` is True. Ported with a single injected `now`, `now < now` is False and a freshly
  created device can never be turned on. The never-on branch uses `<=`, and it has a regression test.
- **The e2e specs run in the installed Google Chrome.** `npm ci` downloads no browser, so the Pi
  installs fine, but the Pi has no Chrome, so e2e runs only on a development machine.
- **Nx caches test results.** A silent pass may be a cache hit. `--skip-nx-cache` when chasing a flake.
- **A `vi.fn()` with no implementation resolves `undefined`.** For a repository `save` that the code
  reads back from, give it `async (row) => row` or the assertion fails somewhere unrelated.

## Safety behaviours that need fault injection (phase 7+)

Each of these should be driven through a fault-injection topic so it is regression-tested rather
than hoped for: dead-man trip (stop NestJS, all lines to failsafe within 30 s), readback mismatch,
max-on latch, min-dwell clamp, expired command, retained-command rejection, controller conflict,
sensor timeout.

The highest-value single check in the whole plan is the phase 7 contract test: watch
`mosquitto_sub -v -t 'tempestas/v1/node/+/#'`, toggle a device, confirm a **non-retained**
`gpio/set` appears, hand-publish a sample and watch it persist → evaluate → push over the socket.
And `mosquitto_pub -r` of a `gpio/set` **must** be dropped and alarmed.

## When to update this file

- A new coverage-enforced path is added
- A new class of test appears (fault injection, contract, e2e)
- `tools/pr-screenshots.sh` changes how it starts its stack, how it captures a page or where it
  stores images
- `tools/pr-video.sh` changes what it records or what its comment and player show
- `tools/pr-media/stack.yml` or `tools/lib/pull-request-media.sh` changes where media is stored,
  how long it is kept or what is public
- `tools/seed-runtime-history.mjs` or `tools/seed-reading-history.mjs` changes which databases it
  accepts or what history it writes
- `tools/sandbox/up.sh --from` changes what it loads or how it builds the world and agents
- A scenario is added to `tools/sandbox/scenarios/`, or an event or expectation kind changes
- A porting landmine or boundary case is discovered that future work must not undo
