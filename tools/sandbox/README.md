# The sandbox

Runs **what a site runs**, on a laptop: two server boxes, a real broker with the
production ACL, two Postgres instances, and one simulated agent per node, all
built from a [site snapshot](../../docs/Infrastructure/Site%20Snapshots.md).

```bash
tools/sandbox/up.sh                                # the made-up sample site
tools/sandbox/up.sh --from snapshots/<box>-<time>.jsonl.gz   # a real site
tools/sandbox/up.sh --replay                       # its recorded readings, from its coldest night
tools/sandbox/status.sh                            # what is up, and where
tools/sandbox/down.sh
```

|          | leader                | follower              |
| -------- | --------------------- | --------------------- |
| Box      | `elantris`            | `greenhouse`          |
| API      | http://127.0.0.1:7010 | http://127.0.0.1:7011 |
| Postgres | `:5442`               | `:5443`               |

Shared world at http://127.0.0.1:7100/world, broker on `:1883`. These are the
default `sandbox`'s ports; another name gets its own, as
[Several side by side](#several-side-by-side) says. Ports avoid the everyday dev
stack (`tempestas-db` on 5433, the dev server on 7000).

## Several side by side

Every script takes `--name <environment>` (or `TEMPESTAS_ENVIRONMENT`), and
defaults to `sandbox`:

```bash
tools/sandbox/up.sh --name staging
tools/sandbox/up.sh --name layout-trial --from snapshots/<box>-<time>.jsonl.gz
tools/sandbox/status.sh                  # every environment recorded, its ports, and whether it runs
tools/sandbox/status.sh --name staging
tools/sandbox/down.sh --name layout-trial   # staging keeps running
```

Everything an environment owns is keyed by its name, so two share nothing but
the machine: its run directory `run/<name>/` (agents, passwords, logs, pids),
its broker and marker, its world, its two Postgres containers
`tempestas-<name>-<slot>-elantris` and `tempestas-<name>-<slot>-greenhouse`,
labelled with its run directory, and its ports.

- **Ports come from a slot**, recorded in `run/<name>/environment.state`, which
  `status.sh` and `ctl.py` read. `sandbox` takes slot 0, the ports above.
  Any other name takes the lowest free slot from 1 to 8 and keeps it until it is
  taken down. A slot is free when no name in this checkout holds it and nothing
  on the machine listens on its ports, so another checkout's environments are
  skipped, and `sandbox` moves to the lowest free slot while slot 0 is busy; slot _n_ adds _n_ to the broker port and 100 × _n_ to the rest, so
  `staging` on slot 1 is broker `:1884`, world `:7200`, servers `:7110`/`:7111`
  and Postgres `:5542`/`:5543`. No slot touches 4200, 4230, 7000 or 7030, the dev
  and e2e stacks' ports. `up.sh` refuses to start while any of its ports is
  taken, and checks before it removes anything, so a refused run leaves a
  running environment whole.
- **Its own passwords and marker** mean a server pointed at another
  environment's broker cannot log in, and with that environment's password
  still refuses the marker naming the other.
- **`down.sh` stops only its own**: the processes whose command line names its
  run directory, and the containers labelled with it. The pid file only gives
  them their names, since a dead process's pid is reused. It stops the broker
  last, so a server or agent can still say it is going, waits up to 10 s for
  each step, then forces what is left and names it. It removes its passwords and
  its slot, and leaves its logs. If something cannot be stopped even then, it
  says so, exits 1 and keeps the slot. It also clears up after an environment
  that was forgotten while a process of its own still ran.

## Scenarios: failures and edges, checked every time

A scenario is a file in [scenarios/](scenarios/): a start, a weather curve, a
timeline of events, and the expectations that must hold while it plays.
`scenario.sh` brings up a virtual environment of its own (named `scenario` unless
`--name` says otherwise), plays the scenario against it, prints pass or fail per
expectation and takes the environment down. It exits 1 when an expectation fails
and 2 when it refused to play or the environment did not answer, so CI can tell a
broken rule from a broken environment.

```bash
tools/sandbox/scenario.sh stale-co2
tools/sandbox/scenario.sh cold-snap --from snapshots/<box>-<time>.jsonl.gz
tools/sandbox/scenario.sh path/to/my-scenario.toml --name trial --speed 1
for scenario in tools/sandbox/scenarios/*.toml; do tools/sandbox/scenario.sh "$scenario"; done
```

Each run leaves `run/<name>/scenarios/<scenario>-<time>/report.html`: the
temperatures, the greenhouse CO2 and every relay against sim minutes, the roles
the leader called stale, the nodes it showed offline, a dashed line at each
event and at a daylight-saving change, and a mark where each expectation was
decided. `run.json` beside it holds every observation.

| Scenario                 | What it plays                                                                                                                                                           | What must hold                                                                                                                                                                                              | Takes                    |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `stale-co2`              | By day, every greenhouse sensor drops out at minute 5                                                                                                                   | The burner runs below 1400 ppm; the leader calls it stale within 4 min; it **holds**; no retained command                                                                                                   | 11 sim min, plus `up.sh` |
| `cold-snap`              | At 02:00 the outdoors falls from -5 to -20 C in a minute; at minute 4 the pumphouse air drops to 1.9 C                                                                  | The burner runs; the warm pumphouse's heat goes off, then comes back on after the drop; every heated zone with heat wired stays above 1.7 C; no retained command                                            | 9 sim min, plus `up.sh`  |
| `node-stops-cleanly`     | By day, at minute 2 the burner's node stops and publishes its own retained `offline`; at minute 5 it comes back                                                         | The leader shows it offline and its pins unknown within 1 min, while the burner fails safe off; every node is back on both servers, and its pins known, within 2 min of its return; no retained command     | 8 sim min, plus `up.sh`  |
| `node-killed`            | The same at first, with the pumphouse at 0.5 C so its heat runs throughout, but the agent is killed, so the broker publishes its last will; it comes back at minute 5.5 | The same, except the burner holds: no relay of any node changes for 3 min while it is away                                                                                                                  | 8 sim min, plus `up.sh`  |
| `broker-restart`         | At 02:00, with the pumphouse at 0.5 C so its heat runs, the broker restarts at minute 3                                                                                 | The heater runs; every node is back on both servers within 2 min; no relay changes for 2 min across the restart; nothing retained after it                                                                  | 6 sim min, plus `up.sh`  |
| `spring-forward`         | From 01:52 on 2026-03-08, BC's last spring-forward, at 2 C                                                                                                              | The rules run once every 10 s step and judge by local time on both sides of the change; the night branch runs the burner, is running it once the clocks change, and it **holds** after; no retained command | 10 sim min, plus `up.sh` |
| `fall-back`              | From the first 01:52 on 2025-11-02, through the repeated hour                                                                                                           | The same                                                                                                                                                                                                    | 10 sim min, plus `up.sh` |
| `burner-sticks-on`       | By day at 1395 ppm, the burner's relay sticks at minute 2 while it runs, before the 1500 ppm cut-off                                                                    | The burner runs below 1400 ppm; the leader reports a problem naming `co2_generator` within 12 min; no retained command                                                                                      | 16 sim min, plus `up.sh` |
| `burner-will-not-light`  | At 02:00 at 2.5 C, with 0 C outdoors, the burner will not light: its relay closes but it adds no heat or CO2                                                            | The burner's relay closes below 3 C; the leader reports a problem naming `co2_generator` within 18 min; no retained command                                                                                 | 20 sim min, plus `up.sh` |
| `burner-outrun-by-frost` | At 02:00 at 2.5 C, with -5 C outdoors, the burner lights but loses more heat than it adds                                                                               | The burner runs below 3 C; the leader reports a problem naming `co2_generator` within 18 min; no retained command                                                                                           | 25 sim min, plus `up.sh` |

- **`mosquitto_sub` must be on the host's `PATH`.** `no-retained-command` looks at
  the broker with it, and without it every look fails with "the broker was never
  checked".
- **Minutes count from the scene, not from `start`.** `up.sh` starts the world at
  `start`, but builds the servers before the agents come up, so the timeline
  begins once every node is online. The runner then sets the scene
  (`[conditions]`) and the weather, and counts from there.
- **At 1x a scenario plays in real time**, because timers do not scale with the
  clock yet (see [One clock](#one-clock-for-the-whole-environment)). `--speed`
  (or `SPEED`) is passed through for when they do. On a laptop each run is its
  minutes plus about five for `up.sh` to build and start everything.
- **Events go through the world**, never through a host: the runner only talks to
  its own world, its own servers' APIs, and its own broker as
  `tempestas-observer`. It refuses to play against a leader whose health names
  any other environment.
- **Node and broker events act on the environment's own processes**, and nothing
  else. `node-goes-offline`, `node-returns` and `broker-restarts` act only on a
  process named in `run/<name>/pids`, or the agent under it, whose command line
  names that run directory. Each asks the leader's health again first, and the
  run stops with exit 2 when the name or process is missing, belongs to another
  environment, or the leader names any environment but the scenario's. A returning
  node is started by [start-agent.sh](start-agent.sh), as `up.sh` starts it, and
  added to the pid file so `down.sh` stops it. A `pico` board is refused for now.
- **The broker keeps its retained messages across a restart.** The sandbox's
  [mosquitto.conf](conf/mosquitto.conf) persists them in `run/<name>/mosquitto.db`,
  so the environment marker survives and both servers accept the broker again,
  and every node's `status` is where it was. `up.sh` deletes the store before it
  starts the broker, so one run never inherits another's retained state.
- **`scenario.sh` checks the file against the site first.** `tempestas-scenario
check <file> --site <snapshot>` refuses an event or expectation naming a node
  the site does not have, or a `<zone>/<role>` that names no single node, before
  anything starts.
- **The daylight-saving scenarios start just before the change** rather than
  jumping to it, since `up.sh` takes a minute or two at its start time. Vancouver
  has kept daylight time since 2026-03-08, so those two dates are the last
  changes tzdata has. `rules-follow-local-time` fails if the timeline never
  crossed one, so a slow `up.sh` cannot pass it by missing the change.
- **`burner-sticks-on` is caught by the stuck-on check.** The leader waits for the
  burner's in-flight CO2 to reach the air after its off command, then reports a
  steady rise as a problem naming `co2_generator`; see layer 3 in
  [docs/Safety.md](../../docs/Safety.md#layer-3--bounded-run-time-on-the-burner).
  `cold-snap` and `stale-co2` raise no such problem, since their burners obey.
- **`burner-will-not-light` is caught by the no-progress check.** The leader waits
  5 min after the on command for a lit burner's heat to show, then reports a zone
  that has not warmed across a 10 min window as a problem naming `co2_generator`;
  see layer 3 in
  [docs/Safety.md](../../docs/Safety.md#layer-3--bounded-run-time-on-the-burner).
  `burner-sticks-on`, `cold-snap` and `stale-co2` raise no such problem: their
  burners light, or are not kept on long enough to be judged.
- **`burner-outrun-by-frost` is caught by it too, as intended.** The check judges the zone,
  not the flame: by the model's provisional thermal coupling a lit burner holds
  the greenhouse only about 3.4 C above outdoors, so at -5 C it keeps falling.
  It runs past the 15 min a first alarm takes, which `cold-snap` does not.
- **A scenario that watches every relay sets every heated zone.** The pumphouse warms
  from the moment the world starts, and `up.sh` takes a different time on every run, so a
  zone left alone crosses its own rule's off point at a minute nobody chose. A test in
  `apps/sim` refuses a `no-relay-changes` scenario whose heated zones could switch by
  themselves, or whose next event falls as the watch closes.
  It does not check the burner, whose own rule can also switch it: start the
  greenhouse's CO2 and temperature well clear of the burner's thresholds, as
  `node-killed` does at 900 ppm by day.
- **A lost node's lines.** A clean stop drives every line to its failsafe on the
  way out, so `node-stops-cleanly` sees the burner off while the leader still
  calls its pin unknown. A killed agent drives nothing, and the world holds each
  contact where it was. The dead-man runs in the agent, so it goes with it: on a
  Pi, systemd restarts the agent, which claims every line at failsafe, as it does
  after `node-returns`.

```toml
description = "What it plays and why"
start = "2026-11-24T11:00"   # naive is Vancouver time
duration_minutes = 11

[conditions]                 # the scene, set when the timeline starts; all optional
co2_ppm = 900
temp_c = 20
heated_zones = { pumphouse = 1.9 }

[[weather]]                  # outdoor temperature, straight lines between points
at_minutes = 0
outdoor_c = 8

[[events]]
name = "co2-drops-out"
kind = "sensor-drops-out"
at_minutes = 5
sensors = "zone:greenhouse"

[[expectations]]
kind = "holds"
description = "the burner holds its last state while its sensor is stale"
after = "co2-drops-out"      # the window opens at this event, or "clocks-change"; the start if left out
zone = "greenhouse"
role = "co2_generator"
```

| Event                  | Settings         | What the world does                                                                                                      |
| ---------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `sensor-drops-out`     | `sensors`        | Answers a gap, so the agent publishes nothing and it goes stale                                                          |
| `sensor-flatlines`     | `sensors`        | Repeats the reading it had, fresh-stamped, so nothing goes stale                                                         |
| `sensor-recovers`      | `sensors`        | Reads the air again                                                                                                      |
| `relay-sticks`         | `zone`, `role`   | The contact keeps doing what it did, whatever the line is driven to                                                      |
| `relay-frees`          | `zone`, `role`   | The contact follows its line again                                                                                       |
| `load-fails`           | `zone`, `role`   | The contact still follows its line, but the load on it does nothing, as a burner that will not light                     |
| `load-recovers`        | `zone`, `role`   | The load works again                                                                                                     |
| `heated-zone-drops-to` | `zone`, `temp_c` | Sets that heated zone's air at once, as a door left open in the cold                                                     |
| `node-goes-offline`    | `node`, `how`    | Stops the node's agent: `clean` lets it publish its own `offline`, `last-will` kills it so the broker publishes its will |
| `node-returns`         | `node`           | Starts the node's agent again, which claims its lines at failsafe and says hello                                         |
| `broker-restarts`      |                  | Stops the environment's broker and starts it again on its retained store                                                 |

| Expectation                     | Settings                         | Passes when                                                                                       |
| ------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------- |
| `running-within`                | `zone`, `role`, `within_minutes` | Some line of the role runs inside the window                                                      |
| `off-within`                    | `zone`, `role`, `within_minutes` | The role is wired and none of its lines runs inside the window                                    |
| `stale-reported-within`         | `role`, `within_minutes`         | The leader's `/api/health` lists the role in `staleRoles` in time                                 |
| `holds`                         | `zone`, `role`                   | The role does at the end what it did just before the window opened                                |
| `never-below`                   | `floors_c` (zone to °C)          | No wired zone's air falls under its floor                                                         |
| `no-retained-command`           |                                  | Every look at `gpio/set`, `update` and `config` finds nothing retained                            |
| `node-offline-within`           | `node`, `within_minutes`         | The leader's `/api/nodes` shows the node offline in time                                          |
| `pins-unknown-within`           | `node`, `within_minutes`         | The leader's last transition for every pin of the node is unknown, never off                      |
| `pins-known-within`             | `node`, `within_minutes`         | The leader knows every pin of the node again                                                      |
| `every-node-reconnects-within`  | `within_minutes`                 | On both servers, every node is online and each that reports has a reading since the window opened |
| `no-relay-changes`              | `for_minutes`                    | No relay does anything but what it did just before the window, until the window closes            |
| `rules-evaluated-once-per-step` | `step_seconds`                   | Of the evaluations seen every 5 s, each pair is half to one and a half steps apart                |
| `rules-follow-local-time`       |                                  | Every evaluation judged by its own local time, and the timeline crossed a UTC offset change       |
| `problem-reported-within`       | `mentions`, `within_minutes`     | A problem in the leader's `/api/health` mentions the text in time                                 |

`after = "clocks-change"` opens the window at the first look in a new UTC offset,
since `up.sh`'s time decides which minute that is. The expectation fails if the
clocks never change.

`node` is a node's slug, or `<zone>/<role>` for whichever single node wires that
role, so `greenhouse/co2_generator` is `north-pi` on the sample site and the
burner's node on any other.

The world takes the same changes over HTTP, for trying one by hand:
`POST /conditions`, `POST /weather {"outdoor_c": -20}` (`null` returns to the
daily curve), `POST /faults/sensor {"sensors": "zone:greenhouse", "fault": "drops-out"}`
(`null` repairs) and `POST /faults/relay {"zone": "pumphouse", "role": "heater", "is_stuck": true}`.

## Built from a site snapshot

`up.sh` loads the snapshot into a fresh database for each box, migrated forward to
this checkout, with its history moved so the newest reading is now. It writes an
agent config per node into `run/<name>/agents/`, with the node's slug, kind, pins and
sensors, and wires the world from the snapshot's devices and sensors, starting from
each zone's last reading. Nodes arrive admitted, as on the site, so nothing waits on
a `hello`. How each step works, and what it refuses, is in
[Site Snapshots](../../docs/Infrastructure/Site%20Snapshots.md#loading-one-into-a-virtual-environment).

A `pico` node, such as braize, runs its real device code under the MicroPython Unix
port instead of a Linux agent, in a container that is powered on again after every
reset; see
[MicroPython Agent](../../docs/Infrastructure/MicroPython%20Agent.md#in-a-virtual-environment).
The first run builds its image. Each server offers it the checkout's own device
code as an update one patch newer, so the Nodes page can update it. The sample site
has no `pico` node.

Without `--from` it uses [sample-site.jsonl.gz](sample-site.jsonl.gz), a made-up
site with no real data in it: a greenhouse with `north-pi` (the burner, BCM 5) and
`south-pi` (lights, fan, a spare channel and the active-HIGH BCM 26), and a
pumphouse with `shed-pi` (heater and heat tape on NC contacts, two probes). Its
burner, heater and heat tape have rules enabled. To change it, edit
`apps/sim/src/tempestas_sim/sample_site.py` and regenerate it as its docstring says;
a test fails while the two disagree.

## Replaying a snapshot's recorded readings

The world above is a closed loop: switch the burner and the sensors answer. That
answers "does the system hold its setpoints?" but not "what would this rule change
have done last Tuesday night?". `up.sh --replay` answers the second.

- **Every sensor reports the snapshot's recorded readings, at their own times.** The
  world serves, for each sensor, the newest reading recorded at or before the clock's
  now. `START` defaults to 18:00 on the **coldest night** in the snapshot: the whole
  night, 18:00 to 08:00 Vancouver time and inside its history, that holds its lowest
  recorded temperature from any sensor, the earliest on a tie. Set `START` and the
  replay is the whole night that holds it instead; a `START` outside every whole night
  in the history is refused. So the replayed readings
  carry their original timestamps, the daylight window and DST are the night's own, and
  a clock jump moves through the recording like any other time.
- **Relays still switch and are recorded.** The leader's rules judge the recorded
  readings and command the agents as usual, and its `pin_transitions` record what they
  did. `uv run tempestas-compare-transitions <snapshot>`, in `apps/sim`, lists that
  night's virtual transitions next to the ones the site recorded. Each line's first
  virtual state, at the night's start, is the leader starting up, not a rule deciding.
- **Open loop, and said so.** Recorded readings do not answer the virtual relays. Every
  page carries "Replay: readings are recorded, not simulated" under the environment
  banner, so nobody reads a recovery curve as caused by a virtual heater: `up.sh` sets
  `TEMPESTAS_REPLAY=1` for the servers, which a production server refuses.
- **A gap stays a gap.** A recorded reading stands for one and a half of its sensor's
  usual intervals (the median between its readings), then the world answers `is_gap` and
  the agent publishes nothing for that sensor, as the real one said nothing. The agent
  republishes a standing reading stamped with the world's now, so a stale hold trips up
  to one and a half intervals later than it did on the site, and a site gap shorter than
  that never trips one at all. A replay never invents values the site did not record.
  Past the end of the recording, every sensor is a gap.
- **History before the night.** The loader moves history so its newest reading lands
  on `START`, as for any sandbox, so the reports before the replayed night show the
  snapshot's 14 days shifted back, not the days before that night.
- **1x for now.** Timers do not scale with the clock yet, so a night replays in real
  time, or by jumping through it. 60x waits for the timers to scale.
- **Not yet: hybrid.** Recorded outdoor conditions driving the model, with its air
  answering the virtual relays, needs a recorded outdoor temperature. Every probe a
  snapshot holds today sits in a space a real heater or burner kept warm, so the
  coldest one is no stand-in for outdoors. That is #239.

## Why it is built this way

**One world, two agents.** `FakeHardwareService` replaces the MQTT driver inside
the server, so it never exercises the broker, the contract, retained state or
refusals - and it cannot express the thing that matters most here: elantris's
burner changing what greenhouse's canopy sensor reads. The world is therefore a
separate service both agents talk to.

**The production ACL file, not a copy.** `up.sh` builds the broker's ACL from
`apps/broker/mosquitto/tempestas.acl` verbatim, with only
[conf/virtual-environment.acl](conf/virtual-environment.acl) appended. A sandbox with looser rules would not
have caught the silent QoS-0 denial that bit us on the real broker.

## It is a virtual environment, and cannot reach a real site

The sandbox is a virtual environment named `sandbox`: everything `up.sh` starts
runs with `TEMPESTAS_ENVIRONMENT=sandbox`. Give it another name with
`tools/sandbox/up.sh --name layout-trial`; every script refuses
`production` and anything that is not a valid name. The layers, and why each
fails closed, are in
[docs/Safety.md](../../docs/Safety.md#only-production-reaches-real-equipment);
in the sandbox they look like this, all following the name:

- **The environment marker.** Once mosquitto is up, `up.sh` publishes the
  retained `tempestas/v1/broker/environment` marker naming the environment, as
  `tempestas-<name>-broker`, an identity only `virtual-environment.acl` grants.
  Each server checks the marker names its own environment before it connects
  for real, and exits otherwise, so a sandbox server pointed at elantris's
  broker, or at another virtual environment's, never starts.
- **Its own passwords.** Each identity gets a fresh `<name>-` password on every
  run, in `run/<name>/credentials/<identity>` (0600, git-ignored, never printed). A
  config copied out of the sandbox cannot log in to a real broker. `ctl.py`
  reads its password from there too.
- **Refused hellos.** Each agent's config in `run/<name>/agents/` is written with the
  name filled in, and never for `production`, so every hello names it and a real
  server refuses the node whole, readings included; the sandbox's servers equally
  refuse a real one.
- **No hardware.** A virtual agent with relays and no `world.url`, or with a
  real sensor kind, refuses to start.
- **The banner.** Both web apps show "Virtual environment: sandbox · no real
  equipment" on every page, and every tab title starts `sandbox · `.

**Two Postgres instances, not two schemas.** Per-box databases are the design.
Sharing one would make takeover look easier than it is. Both databases are
loaded from the same snapshot, though, so every zone, node and device has the
_same UUID_ in each. On a real site the follower's ids differ from the
leader's, so a bug that compares ids across boxes passes here and fails there.

**Order matters.** `hello` is QoS 1 and not retained, so the servers must be
subscribed before any agent announces. `up.sh` waits for both APIs first. The
nodes are already in each database from the snapshot, as they persist in
production's, so a missed `hello` does not lose a node.

## How the world models the air

`apps/sim` is pure arithmetic behind a standard-library HTTP server, with no
dependencies, so it runs anywhere an agent does.

- **A line nobody has written is unknown, not off**, the same rule the real
  backends follow. Assuming off would let the sandbox pass a test that real
  hardware fails.
- **Polarity is per fixture**, from each device's `onLevel`: on the sample, BCM 26
  is active-HIGH and the rest active-LOW; getting that backwards is the migration
  bug that lights a lamp. A pin with no device drives nothing, so a command routed
  to a dead channel is reproduced too.
- **Burner CO2 passes through an in-flight reservoir** that drains to the
  measured air with a time constant. A threshold-style warm-up would model only
  the rising edge and stop the burner dead on command; the greenhouse overshot
  the 1500 ppm cut-off by 46-103 ppm on every one of the four cycles measured.
- **The CO2 gradient between sites scales with enrichment.** A flat ±72 ppm
  offset is only valid near the ~1110 ppm it was measured at; applied at rest it
  put the canopy at 348 ppm, below outdoor air.
- **Humidity is carried as vapour pressure, not RH.** Two sensors in one air at
  different indicated temperatures must report different RH; the paired sample
  read 64.9% and 52.4% RH at 16.08 and 16.48 hPa.
- **The pumphouse and the crawlspace are their own air.** Each loses heat toward a
  blend of outdoors and its sheltered side (ground, or the house above), from the
  same day/night curve as the greenhouse, so a cold night is cold everywhere at
  once. Their DS18B20 probes report temperature only. The heaters and heat tape
  hang off **NC contacts**, so a released relay heats, and a line nobody has
  written heats too: the relay is at rest, and its level is still reported as
  unknown.
- **Sim time is the environment's time.** See
  [One clock for the whole environment](#one-clock-for-the-whole-environment).
  A single advance is capped at four hours, so a laptop waking from sleep does
  not integrate the night in one step.

## What it proves today

- The Zones, Nodes and Devices pages show the snapshot's site, its reports show
  its last 14 days, and every node comes online as its agent says hello.
- Every agent claims at failsafe: on the sample, **BCM 26 at 0**, the heaters'
  lines at 1 so they heat, and the rest at 1. Mixed polarity is handled per
  fixture.
- The leader's rules switch the simulated relays: on the sample, the burner turns
  on under its CO2 threshold and the pumphouse heater and tape turn off above
  their setpoints, and the world's air follows.
- A follower refuses to command with `CONTROLLER_IS_FOLLOWER`, does not
  heartbeat, and registers no server LWT - while still ingesting every reading
  into its own database.

## One clock for the whole environment

The world's clock is the sandbox's clock. `up.sh` exports
`TEMPESTAS_CLOCK_URL` at its own world (`http://127.0.0.1:7100` for `sandbox`), so both servers and both agents
follow the world's `GET /clock`: a reading, the rule that judges it and the
command it causes all carry the same time, and the rules' daylight window and
DST follow the world rather than the laptop. Each process polls every 5 s, so a
jump reaches everything within about that long. A production server or agent
refuses to start with the setting; see
[docs/Safety.md](../../docs/Safety.md#only-production-reaches-real-equipment).

- **Start anywhere.** `START=2026-11-01T01:30 tools/sandbox/up.sh` starts the
  world, and everything following it, at that moment (Vancouver time when no
  offset is given).
- **Jump forward, never back.** `POST /clock {"jump_minutes": 420}` moves the
  whole environment on. The world refuses a negative jump, because every clock
  following it would have to run backwards.
- **A jump looks like an outage, on purpose.** Jump an hour and every reading
  is suddenly an hour old: sensors go stale, stale holds trip and nodes may
  show offline until their next sample and heartbeat, exactly as after a real
  outage of that length. For up to 5 s after a jump, a server that has seen it
  and an agent that has not (or the reverse) disagree, so a command can be
  refused as expired. Neither is a bug.
- **1x for now.** The clocks follow the world's speed, but every interval and
  timeout (sampling, heartbeats, the rules tick, stale windows) still runs in
  real seconds. Above 1x, a 10 s sample is minutes of world time apart, so
  every reading goes stale and nodes drop offline. Scaling those timers with
  the clock is its own step; until then `SPEED` defaults to 1.

## Knobs

```bash
SPEED=60 tools/sandbox/up.sh         # sim minutes per real minute (default 1; see above)
START=2026-03-08T01:30 tools/sandbox/up.sh   # start the whole environment at that moment
CO2=1450 TEMP=24 tools/sandbox/up.sh # starting air, instead of the last reading
WITH_SERVERS=0 tools/sandbox/up.sh   # agents + world only
tools/sandbox/up.sh --from snapshots/elantris-<time>.jsonl.gz   # another site
tools/sandbox/up.sh --replay         # recorded readings, from the coldest night unless START is set
tools/sandbox/up.sh --name layout-trial   # another name (default sandbox), beside any other

curl -X POST localhost:7100/clock -d '{"speed":600}'
curl -X POST localhost:7100/clock -d '{"jump_minutes":420}'   # jump to a boundary

# Drive a node directly, without a server, with the password and broker port up.sh wrote:
uv run python tools/sandbox/ctl.py north-pi --pin 5 --level 0
uv run python tools/sandbox/ctl.py north-pi --name staging --pin 5 --level 0
```

## Do not move the run directory under a dotfile

`up.sh` stages into `tools/sandbox/run/`, deliberately not `.run/`. Express's
`res.sendFile` applies `dotfiles: 'ignore'` across the whole absolute path, so a
root under a dot directory makes every deep link 404 while `/` keeps working -
the static middleware serves that one with a root-relative path that has no dot
segment. The failure looks exactly like a server-side routing regression.

## Known gaps

`apps/sim/greenhouse-model.json` carries provenance on every constant and a
`known_gaps` section. The big one: duty cycle is 29% simulated against 44%
measured. The period is right; the split is not. Fan and lights constants are
estimates - neither has ever run under tempestas.

Every constant in `apps/sim/heated-zones-model.json` is an estimate too, each
awaiting a fit: the pumphouse from patji's recorded history once a site snapshot
can carry it to the sim, the crawlspace once braize has recorded a winter.
