# The sandbox

Runs **what we plan to run on the real hardware**, on a laptop: two boxes, one
greenhouse, a real broker with the production ACL, and two Postgres instances.

```bash
tools/sandbox/up.sh      # broker, world, both servers, both agents
tools/sandbox/seed.sh    # zone, admit both nodes, create every device
tools/sandbox/down.sh
```

|          | leader                | follower               |
| -------- | --------------------- | ---------------------- |
| Box      | `elantris`            | `greenhouse`           |
| API      | http://127.0.0.1:7010 | http://127.0.0.1:7011  |
| Postgres | `:5442`               | `:5443`                |
| Sensor   | `entrance`            | `canopy`               |
| Relays   | BCM 5                 | BCM 21, 20, 26, 16, 12 |

Shared world at http://127.0.0.1:7100/world. Ports avoid the everyday dev stack
(`tempestas-db` on 5433, the dev server on 7000).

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
`TEMPESTAS_ENVIRONMENT=layout-trial tools/sandbox/up.sh`; `up.sh` refuses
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
  run, in `run/credentials/<identity>` (0600, git-ignored, never printed). A
  config copied out of the sandbox cannot log in to a real broker. `ctl.py`
  reads its password from there too.
- **Refused hellos.** `up.sh` writes each agent's config into `run/` with the
  name filled in, so every hello names it and a real server refuses the node
  whole, readings included; the sandbox's servers equally refuse a real one.
  The configs in `conf/` hold a placeholder that is no valid name, so an agent
  started from one directly refuses to start.
- **No hardware.** A virtual agent with relays and no `world.url`, or with a
  real sensor kind, refuses to start.
- **The banner.** Both web apps show "Virtual environment: sandbox · no real
  equipment" on every page, and every tab title starts `sandbox · `.

**Two Postgres instances, not two schemas.** Per-box databases are the design.
Sharing one would make takeover look easier than it is - and note that the same
node has a _different UUID_ in each database, which is what independent
databases actually means.

**Order matters.** `hello` is QoS 1 and not retained, so the servers must be
subscribed before any agent announces. `up.sh` waits for both APIs first.
Production self-heals because nodes persist in its database; a sandbox with a
fresh one would simply never discover them.

## How the world models the air

`apps/sim` is pure arithmetic behind a standard-library HTTP server, with no
dependencies, so it runs anywhere an agent does.

- **A line nobody has written is unknown, not off**, the same rule the real
  backends follow. Assuming off would let the sandbox pass a test that real
  hardware fails.
- **Polarity is per fixture.** Four channels are active-LOW and BCM 26 is
  active-HIGH; getting that backwards is the migration bug that lights a lamp.
  Two lines drive nothing, so a command routed to a dead channel is reproduced too.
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
  unknown. patji and braize are wired in `apps/sim/sandbox-wiring.json`, but no
  agent drives them in the sandbox yet; the world's own tests do.
- **Sim time is the environment's time.** See
  [One clock for the whole environment](#one-clock-for-the-whole-environment).
  A single advance is capped at four hours, so a laptop waking from sleep does
  not integrate the night in one step.

## What it proves today

- Both agents claim at failsafe, with **BCM 26 at 0** and the other four at 1,
  all six de-energised. Mixed polarity is handled per fixture.
- A fenced `gpio/set` from the leader energises the burner, and **both** sensors
  then track it, ~143 ppm apart.
- A follower refuses to command with `CONTROLLER_IS_FOLLOWER`, does not
  heartbeat, and registers no server LWT - while still ingesting every reading
  into its own database.

## One clock for the whole environment

The world's clock is the sandbox's clock. `up.sh` exports
`TEMPESTAS_CLOCK_URL=http://127.0.0.1:7100`, so both servers and both agents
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
CO2=1450 TEMP=24 tools/sandbox/up.sh # starting air
WITH_SERVERS=0 tools/sandbox/up.sh   # agents + world only
TEMPESTAS_ENVIRONMENT=layout-trial tools/sandbox/up.sh   # another name (default sandbox)

curl -X POST localhost:7100/clock -d '{"speed":600}'
curl -X POST localhost:7100/clock -d '{"jump_minutes":420}'   # jump to a boundary

# Drive a node directly, without a server, with the password up.sh wrote:
uv run python tools/sandbox/ctl.py elantris --pin 5 --level 0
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
