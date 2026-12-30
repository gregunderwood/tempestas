# Testing

## What it is

Vitest, colocated `*.spec.ts`, and a deliberately **narrow** coverage target. The old repo had zero
real tests — `tests/services/set_device_states_test.py` is an empty file — so the temptation is to
test everything. Resist it. This system runs a heater in a greenhouse in winter; effort goes where a
wrong answer has physical consequences.

Coverage **thresholds** are enforced on exactly two paths, both in
[../apps/server/vitest.config.ts](../apps/server/vitest.config.ts): `src/app/devices/**` and
`src/app/rules/**`, at 90% lines / 90% functions / 85% branches / 90% statements. `libs/domain`
collects coverage but sets no thresholds. The hub has its own thresholds at the same levels, on
who gets in and for how long: `apps/hub`'s auth, people, identity and tickets, run by
`npx nx test hub --coverage`. Everything else is smoke-tested.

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
  `E2E_STACK_WEB_PORT`. It tears everything down, even on failure. `E2E_STACK_FOLLOWER=1` then
  restarts that server as a follower, which `npx nx record-follower-walkthroughs web-e2e` uses.
- **`E2E_STACK_ZONE_TIMEZONE=Asia/Tokyo` moves the stack's zones to that timezone**, so a walkthrough
  that needs a zone's daytime rules can be recorded at night.
- **It waits its turn for the e2e stack**, which the walkthroughs and the PR video share, instead
  of refusing while another run holds it. It takes ptah's stack lock, so under `ptah walkthrough`
  or `ptah video` it runs inside their turn.
- **It offers fake `agent-linux` releases 1.2.0 and 1.2.1**, written by
  [../tools/lib/write-fake-agent-releases.mjs](../tools/lib/write-fake-agent-releases.mjs), with
  `AGENT_RELEASES_URL` set, so the simulated Pi is offered an update and then a roll back.
- **A stand-in [broker-login helper](../tools/lib/stand-in-broker-login-helper.mjs) and a stand-in
  `/join`** let Add hardware make and exchange codes. No broker is behind them.
  [../tools/check-join-code.sh](../tools/check-join-code.sh) uses the same two with a throwaway
  Mosquitto, to exchange codes by direct calls and search the log, database, reads and socket for
  anything secret. [../tools/check-join-command.sh](../tools/check-join-command.sh) uses none of
  them: it installs a leader from the packages and pastes the real command on clean Debian machines.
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

### Stopping a server whose broker or database is gone

`tools/server-stop-check.sh` builds the merge-base's server and this checkout's, and sends each a
SIGTERM six times: with everything up, the broker away, the database away, both away, the broker
connected but silent, and the database silent under a waiting web request. Each row says how long the
server took to exit, which wait held it longest, and the status it left retained on the broker. It
gives up on a hung server after 20 s. It fails if this checkout's server hangs, or leaves a broker
that was up with anything but `offline`. Run it when a change touches how the server stops:

```bash
tools/server-stop-check.sh                      # merge-base, then this checkout, about 5 minutes
tools/server-stop-check.sh head                 # this checkout alone
```

It brings its own broker (`:1896`), database (`:5466`) and server (`:7065`), and removes only those.
It needs Docker, Mosquitto and ptah, and is not in the gate; the specs that are:
[mqtt-hardware-stop.spec.ts](../apps/server/src/app/hardware/mqtt-hardware-stop.spec.ts), against a
small MQTT broker of its own, and
[stop-with-database-away.postgres.ts](../apps/server/src/app/common/stop-with-database-away.postgres.ts).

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

What a PR shows is planned when its issue starts, in a showcase plan on the issue. Screenshots are
one of its evidence kinds; see [Showcase.md](Showcase.md).

A diff does not show what a page looks like on a phone, or what it looked like before. Any PR that
changes what a page shows posts before-and-after screenshots at desktop and phone width before
review, and the reviewer compares them:

```bash
ptah screenshots 138                                    # every screenshots item in the plan, each in its own comment
ptah screenshots --item dashboard-banner 138            # only this plan item, to shoot it again
ptah screenshots --plan dist/showcase/plans/12.json 138 # a Part of #12 PR: the plan from a file
ptah screenshots 138 dashboard nodes nodes/sim-pi       # <pr> then page paths
ptah screenshots --after-only 138 reports/new-report    # a page that did not exist before
ptah screenshots --history 139 reports/runtime           # with 30 days of simulated history
ptah screenshots 192 reports=reports/freeze-margin       # a page that moved: <before>=<after>
```

A page given as `<before>=<after>` is shot at the first path on the base and the second on the PR,
for a page whose URL the PR changes; the comment names both. Each report is its own tab, such as
`reports/freeze-margin`, so a report is shot by its path.

The tool is ptah's; what it captures and posts is in the ptah showcase reference. What is
tempestas's own is the app it starts on each side, `tools/showcase-app.sh` on ports 7020 and 4220
(see [Showcase.md, The app the tools start](Showcase.md#the-app-the-tools-start)):

- **a fresh database per side** in `tempestas-db`, and another for the plan's items with history,
  migrated with that side's own migrations, the zones copied from the dev database `tempestas`,
  the server with `HARDWARE_DRIVER=fake`, both simulated nodes admitted and a device created on
  each relay pin with its zone's roles, so the rules switch them and the pages show equipment, and
  `nx serve web` proxied to it. A pin left over takes a role that no pin on the zone's own node
  could carry, so a zone whose node is sensor-only, like the greenhouse here, still gets its CO2
  generator on the other node's spare relay.
- **30 days of history with `--history`, or for a plan item with `history`**, using each side's
  own seeders (this checkout's when the base has none), once the devices are created and the first
  real readings have arrived: `tools/seed-runtime-history.mjs`, then
  `tools/seed-reading-history.mjs`. See below.

A `Stub:` state is shot with Playwright against the smoke test's stubbed API and fake socket
instead, from any served web app, the base's or the branch's. The reports held in their first load
are one such state: `holdReportRequests` in `apps/web-e2e/src/support/held-report-requests.ts`
leaves every report request unanswered, and `playwright.screenshots.config.ts` runs
`src/screenshots/held-report-loading.shoot.ts` to shoot each report tab at both widths. Another,
`dashboard-quiet-probes.shoot.ts`, shoots the dashboard with the fixture's two quiet probes on its
status banner, `node-dead-man-older-agent.shoot.ts` the page of a node whose agent is too old to be
sent a dead-man, and `follower-pages.shoot.ts` a follower's Devices, Hardware, node and Zones pages.
`add-hardware-dialog.shoot.ts` shoots each step of Add hardware, and
`zones-dropped-devices.shoot.ts` what the zones page says when a rule template cannot switch a device: a burner not confirmed off, and heat still resting. Name the script to run only one:

```bash
cd apps/web-e2e
SCREENSHOTS_BASE_URL=http://localhost:4299 SCREENSHOTS_FOLDER=/tmp/held SCREENSHOTS_LABEL=before \
  npx playwright test --config playwright.screenshots.config.ts held-report-loading
```

The stubs come from the checkout that runs the script, so a before shot of a fixture change runs
from the base's checkout, with any shoot script the branch adds copied into it first.

The fixture's node is `north-pi`, a made-up name from the sandbox's sample site. The e2e app's
lint refuses a string naming a real host, so none reaches a frame.

Videos of a PR and paced walkthroughs are in [Showcase.md](Showcase.md#paced-walkthroughs).

### Where PR media is stored

Screenshots, GIFs, mp4s, players and decks go to an S3 bucket and are served from S3's own HTTPS
address, so clones do not grow with every PR. ptah's tools upload them and ptah defines the
bucket's stack; the adapter, [../ptah.config.json](../ptah.config.json), names it: the
`tempestas-pr-media` stack in `ca-central-1`, through the `wayfinder` profile, kept 180 days.

- **Media goes under `pr/tempestas/<pr>/`.** The bucket can be shared, so each repo uploads under
  its own name. PRs captured before ptah keep their media under `pr/<pr>/`, and their comments
  still link there.
- **The media is public by URL.** GitHub fetches comment images through its own proxy, so the
  bucket policy lets anyone read a file under `pr/` who has its link. Nothing can list the bucket.
  Every recording runs on the fake driver; keep real hosts, addresses and names out of the frames.
- **Uploading needs AWS credentials.** Sign in with `aws login --profile wayfinder`. A sign-in that
  has expired stops the tools before they record anything.

To create the stack, or to change it after ptah changes its template, run `ptah media-deploy`.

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
  days ago, the same outage the runtime history writes, so the Agent health report lists it. When no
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

A screenshot cannot show interaction. For a state reached by clicking (an open menu, a drag) or one
the fake driver cannot produce (a follower with a node still pending), take the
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
- `tools/showcase-app.sh` changes how it starts the app the screenshots are taken from
- The adapter's `media` section changes where media is stored or how long it is kept
- `tools/seed-runtime-history.mjs` or `tools/seed-reading-history.mjs` changes which databases it
  accepts or what history it writes
- `tools/sandbox/up.sh --from` changes what it loads or how it builds the world and agents
- A scenario is added to `tools/sandbox/scenarios/`, or an event or expectation kind changes
- A porting landmine or boundary case is discovered that future work must not undo
