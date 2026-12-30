# Roadmap

## What it is

Where the rebuild is, what each phase has to prove before it counts as done, and the questions that
need answering before the relevant stage. **This is the "where were we" document** — the previous
session's plan lived only in a chat transcript and had to be excavated from a `.jsonl` file.

Every phase ends in something runnable. **Phases 1–7 need no hardware and no sidecar** — the
`HARDWARE_DRIVER=fake|mqtt` seam is what buys that, which is why it was built in the first commit of
`app/hardware/` rather than retrofitted.

## Status

| #   | Phase                                                                                       | State    | Checkpoint                                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | Provision elantris: Node 22, swap, Postgres, Mosquitto                                      | **done** | `node -v` = v22.x · `psql -c 'select 1'` · `mosquitto_pub`→`sub` round-trip                                                                                                               |
| 1   | Nx workspace, generators, version pins, prettier/eslint/nvmrc                               | **done** | `nx run-many -t lint,test,build` green · `tsconfig.base.json` has **`paths`**, not `references` · no `jest*` outside node_modules · `CYPRESS_INSTALL_BINARY=0` on the Pi                  |
| 2   | `libs/domain`: models, MQTT contract, gauge metrics, path alias, dep constraints            | **done** | a throwaway `import { Reading }` compiles in **both** app builds                                                                                                                          |
| 3   | TypeORM config, entities, `InitialSchema`, seed                                             | **done** | FK order `zones → nodes → devices → sensor_readings` · `\d+ devices` shows `UNIQUE (node_id, gpio)` and **no** unique index on `role` · revert drops cleanly                              |
| 4   | Devices module, pure `device-state.ts`, `FakeHardwareService`, interlock tests              | **done** | CRUD + on/off/force-on via curl · a second `POST /on` returns **409** with `canTurnOnAt`                                                                                                  |
| 4.5 | **Node registry** — `hello` ingest, LWT → online, pending/admit lifecycle                   | **done** | a `hello` for an unknown slug → **pending** row · a sample from it is **discarded** · admit → samples persist                                                                             |
| 5   | Rules engine (pure) + `ClimateResolver` + `enabledRoles` + tests                            | **done** | with `enabledRoles: ['co2_generator']` and a lights device present, dropping the fake temp to 20 °C drives **only** the burner                                                            |
| 6   | Readings query surface, stats, retention cron, realtime gateway, health                     | **done** | a socket client gets `reading:latest` every ~10 s and `device:state` on toggle                                                                                                            |
| 7   | `MqttHardwareService`; fake driver spawns **two virtual nodes** with different capabilities | **done** | `mosquitto_sub -t 'tempestas/v1/node/+/#' -v` shows a **non-retained** `gpio/set` · hand-publish a sample → persists → evaluates → pushes · `mosquitto_pub -r` is dropped **and alarmed** |
| 8   | Python sidecar on elantris: sensor first, then GPIO                                         | **done** | real SCD4x samples arriving over MQTT and landing in Postgres · `POST /devices/:id/on` energises a real relay · `kill -9` the controller and the node fails safe                          |
| 9   | Angular shell, routes, API services, error interceptor, M3 theme                            | **done** | an induced 409 raises a snackbar; no `{error}`-in-200 handling anywhere in the source                                                                                                     |
| 10  | Gauge component, dashboard, readings screens                                                | **done** | gauge colours match the old thresholds at boundary values; a `null` CO2 renders an em-dash                                                                                                |
| 11  | Devices screens (+ `role`, `onLevel`, node selector) and **nodes screens**                  | **next** | `/nodes` becomes a real route with an admit flow                                                                                                                                          |
| 12  | Hardening: token guard, CORS, Mosquitto ACLs, CI on Node 22                                 |          | `curl -X POST` without the token → 401; GETs unaffected                                                                                                                                   |

### Phase 0, as actually provisioned

Checkpoint verified on elantris: `node -v` = v22.x, `psql -c 'select 1'`, and a
`mosquitto_pub`→`mosquitto_sub` round-trip. All three pass.

| Item         | State                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Postgres     | ✅ 17.11 native apt, service active                                                                                      |
| Mosquitto    | ✅ 2.0.21, active, round-trip confirmed. **Listener is loopback-only** — see below                                       |
| Node 22      | ✅ v22.23.2 via nvm, arm64 prebuilt, `default` alias set                                                                 |
| Swap         | ✅ zram 2 GiB at priority **100**, plus a 1 GiB `/var/swapfile` at priority **-2**                                       |
| journald cap | ✅ `99-tempestas.conf`: persistent, 200M cap, 25M/file, 14-day retention, compressed, rate-limited, `ForwardToSyslog=no` |
| Timezone     | ✅ America/Vancouver — but the app still resolves `TEMPESTAS_TZ`, never the host                                         |

Two corrections to an earlier survey of this machine, both from looking in the wrong place:

- **Swap was never missing.** The first check ran `swapon --show`, which lives in `/usr/sbin` and is
  not on the login PATH, and its empty output was read as "no swap". `free -h` had shown 2 GiB all
  along, backed by zram. `/usr/sbin` is now on the PATH in `~/.profile` so that is harder to repeat.
- **The journald cap was already applied**, in `/etc/systemd/journald.conf.d/99-tempestas.conf`, and
  more thoroughly than the plan asks: persistent storage, a 200M cap with 25M per file, 14-day
  retention, compression, rate limiting and `ForwardToSyslog=no` so nothing is written twice. The
  first check read only `/etc/systemd/journald.conf` and missed the drop-in directory.

The disk swapfile is a deliberate substitution for the plan's 2 GiB `dphys-swapfile`: zram is
RAM-backed, so it does not help when RAM itself is exhausted, and the plan's stated justification for
disk swap — Angular production builds — is something since ruled out on this machine entirely. A 1 GiB
file at the lowest priority is a backstop against the OOM killer reaching the burner controller, and
because zram sits at priority 100 the kernel exhausts that first, so in normal running the file is
never touched.

### Two gaps the nodes screen surfaced

- **A node cannot be retired.** `DELETE /api/nodes/:id` refuses anything that is not `pending`,
  and disabling does not make it deletable either, so there is no supported way to take a node out
  of service — three dev fixtures had to be removed in SQL. **Agreed as wanted and deferred
  (2026-09-10):** it is a design question, not a missing endpoint, and the open decisions are
  listed in [Nodes](Infrastructure/Nodes.md#online-is-derived-not-just-stored). The one that
  shapes the rest is whether retiring drives the node's pins to their failsafe first.
- ~~**`online` never decays.**~~ **Fixed.** It is now derived: the stored flag ANDed with evidence
  of life within 5 minutes. A plain `lastSeenAt` age check would have been wrong — that field only
  advances on an online transition, so it would mark a healthy long-connected node offline. See
  [Nodes](Infrastructure/Nodes.md#online-is-derived-not-just-stored).

### Still open on this machine

- ~~**The Mosquitto listener is loopback-only.**~~ **Done (2026-09-09).** Opened to the LAN with
  `allow_anonymous false`, three ACL-scoped identities, and the listener bound by interface rather
  than address. Samples now reach the Mac. Config in
  [../apps/broker/mosquitto/](../apps/broker/mosquitto/), posture and the verification method in
  [Safety](Safety.md#authentication-is-an-interlock-not-security).

  Two things worth carrying forward. **A denied QoS-0 publish is silent** — the first round of
  checks looked like four passes and was four unknowns; only QoS 1 makes the broker answer with
  `RC:135`. And the change **broke the soak logger**, which had been connecting anonymously: that is
  what produced `tempestas-observer`, a read-only identity, since the node credential deliberately
  cannot subscribe to its own samples.

- **The systemd watchdog is deliberately NOT enabled**, and the ordering is why: a watchdog reboot is
  only safe once `/boot/firmware/config.txt` carries the `gpio=` defaults, and it does not yet.
  Enabling it first would mean a kernel hang reboots into a boot window that commands the burner
  relay on. Firmware defaults first (Stage C step 2), watchdog second.
- **The sudo password is unchanged, by decision (2026-09-09).** It was written into `/etc/fstab` and
  a journald drop-in during phase 0 provisioning by a `sudo -S` wrapper that ate stdin; both files
  have been cleaned. The machine is LAN-only, has no relays wired and nothing exposed, so rotation
  waits until the system is running rather than interrupting bring-up. Do it before anything is
  wired to mains, and note the same string is reused as a seeded dev-app password elsewhere.
- **Postgres SD-card tuning is deferred.** `synchronous_commit = off`, `wal_compression = on`,
  `shared_buffers = 256MB`, `checkpoint_timeout = 15min` are still to apply, and nothing uses that
  database yet — the server runs against Docker Postgres on the Mac. It belongs with deployment.

The Python side has been part-provisioned by hand: `swig`, `liblgpio-dev`, `python3-dev` and
`build-essential` are installed (the `lgpio` wheel will not build without the first two) and a
scratch venv at `~/scd-venv` validated `import board` → `RASPBERRY_PI_4B` and `adafruit_scd4x`
1.4.13. See [Hardware](Hardware.md).

### What phase 5 turned up

The live checkpoint exposed a real defect in the phase-4.5 ingest path, since fixed: the QoS-1
dedupe key was `(node_id, sensor_id, node_seq)`, but **a node's sequence counter restarts at 1 when
its agent restarts** - an ESP32 has nowhere cheap to persist one. Every sample after a node reboot
collided with the previous boot's rows and was dropped. The symptom is indistinguishable from a
stale sensor: readings simply stop, the rules engine holds last state, and nothing above debug level
says why. The key is now scoped to the node's `boot_id`.

That is the class of bug the live checkpoints exist to catch - it passed 153 unit tests and a clean
build, because every test mocked the repository that the constraint lives in.

Coverage thresholds were also failing, and had been unrun since they were written in phase 1. They
now pass at 98.8% lines / 100% functions over `app/devices` and `app/rules`, and `--coverage` is
part of the documented gate.

### What phase 6 decided

**`sensor_readings` will not be partitioned.** The plan called for range-partitioning by month from
day one, but Postgres requires a unique constraint on a partitioned table to include every partition
key column — and adding `created_at` to the QoS-1 dedupe key destroys it, since a redelivered
duplicate carries a different `created_at`. Duplicate rows mean duplicate rules evaluations, so the
dedupe wins. At 90-day retention this table is ~1.5M rows steady state, which needs no partitioning.
Revisit if retention passes a year or the node count reaches double figures.

**Insert batching is deferred, not forgotten.** Buffering 6 samples and writing every 60 s would cut
commits 6×, but the rules engine reads the latest reading per node from this table every 10 s — a
60 s buffer puts every control decision up to a minute behind the sensor and adds a crash window.
If SD write volume becomes binding, boot from a USB3 SSD (open question 5) instead.

**Stats windows are settled**, which closes open question 7: `to` is never in the future, `days=n`
is calendar-aligned through the zone's timezone, no parameters means a rolling 24 hours, and a
reversed range is refused rather than swapped.

Phase 7 is the highest-value checkpoint in the plan: it validates the entire node contract **before
any sidecar exists**, and the two-virtual-node trick proves the multi-node path with zero hardware.

### What phase 4.5 left for later

- `online` stays `true` after the server stops in `fake` mode (no broker, no LWT). Real MQTT's
  retained status resolves it — phase 7.
- The literal `mosquitto_pub` form of the 4.5 checkpoint needs the MQTT driver — phase 7.
- A `disabled` node is refused commands in **both** directions, so the API cannot turn a burner off
  on a node you just disabled. Deliberate: the node's own dead-man should drop that line (phase 8),
  not a command from a server that declared the node untrusted. Revisit if the dead-man work changes
  the reasoning.

### What phase 7 found

The checkpoint was run against a real Mosquitto with `tools/virtual-node.cjs`, and it earned its
billing as the highest-value check in the plan. Three defects surfaced that no unit test would have:

**The retain flag does not detect a retained command.** A retained `gpio/set` published while the
server and node were both connected arrived with `retain=0`, the node obeyed it, and it stayed on
the bus to replay on every future reconnect. MQTT only sets that flag when delivery is _caused by a
new subscription_. The server now rejects any command it did not issue as `CONTROLLER_CONFLICT` and
clears the retained slot; delivery can only be stopped by broker ACLs. See
[MQTT Contract](Infrastructure/MQTT%20Contract.md#the-retained-command-trap).

**A graceful disconnect fires no will.** A virtual node calling `client.end()` produced no LWT at
all, and the registry went on reporting it online. The will covers a crash, not an orderly stop, so
anything that stops cleanly must publish its own retained `status: offline` first.

**An offline node was a 500.** The driver threw a bare `Error`, so an expected condition reached the
client as "Internal server error" with nothing to branch on — the exact failure mode this project
exists to remove. Hardware failures now carry an `ApiErrorCode` and translate: `NODE_OFFLINE` and
`READBACK_MISMATCH` to 409, `HARDWARE_UNREACHABLE` to 503.

Also worth recording, because it validated a design decision: the node's retained `status` and its
first sample both arrived **before** its `hello`. Both were correctly refused — registration needs
capabilities and only `hello` carries them.

### Phase 8 / Stage B so far

The agent is built and running against the real SCD41 on elantris, publishing real samples over
MQTT. What is done and what is not:

| Stage B step                                              | State                                           |
| --------------------------------------------------------- | ----------------------------------------------- |
| 1. `scd4x_healthcheck.py`, record serial and self-test    | ✅ serial `5fd90b073b7a`, self-test PASS        |
| 2. Agent in **sim mode**, whole topic tree verified       | ✅ against the Mac's broker and the real server |
| 3. Real sensor with `gpio.lines` **empty**                | ✅ on elantris, sensor-only, no chip opened     |
| 4. 48 h against greenhouse's live stream, tune the offset | ✅ offset tuned 2026-09-10, logger removed      |

Both run under systemd and survive a reboot — verified by rebooting the machine, which also confirmed
the `/etc/fstab` swap repair holds. A temporary logger wrote one CSV row a minute to
`~/tempestas/soak/stage-b-soak.csv`, with elantris's own sample beside the greenhouse's live reading.
It was removed once the offset was tuned; the CSV stays on elantris.

**Baseline at the start of the soak** (elantris indoors, greenhouse in the sun):

|             | elantris                | greenhouse     |
| ----------- | ----------------------- | -------------- |
| Temperature | ~18.8 °C                | ~29.6 °C       |
| Humidity    | ~83 %                   | ~67 %          |
| CO2         | ~810 ppm, rising slowly | ~410 ppm, flat |

Two things to read out of the soak, in this order:

1. **Does the shape track?** Different rooms, so the absolute values are not supposed to match. What
   must track is the diurnal shape and the CO2 baseline behaviour.
2. **Is `temperature_offset_c` too large?** The chip holds **6.56 °C**. A settled indoor reading of
   18.8 °C at 83 % RH is a suspicious pair: the SCD4x derives humidity through the same temperature
   compensation, so an offset that is too big reads _cold and damp together_ — which is this shape.
   Check both against a reference thermometer and hygrometer in the same spot before concluding
   anything. Note also that the first few minutes after a restart are warm-up transient: this run
   opened at 20.7 °C / 75 % and settled over about five minutes.

### Mounting the Pi does not have to wait for the soak

Worth separating two things the plan runs together: **mounting the Pi to the panel is not the same
as wiring its GPIO.** The sensor-only posture is `gpio.lines = []`, which makes `gpio.build()`
return `NoGpio` whatever else is configured - so the Pi can be screwed to the panel, powered, and
moved, with the relay ribbon simply not connected, and nothing about that posture changes. Leave the
relay board unpowered too, and there is no path to a relay at all.

That matters because of what the bench soak can and cannot tell us:

- **Shape and CO2 baseline: valid now.** Two sensors in different rooms should still track each
  other's diurnal shape, and the CO2 baseline behaviour is informative wherever the machine sits.
- **The temperature offset: not really.** The plan is explicit that the offset must be tuned "at the
  installed self-heating equilibrium, not in open air". A Pi on a bench and a Pi mounted on a panel
  beside eight relay coils are different thermal environments, so an offset tuned now has to be
  re-tuned after mounting regardless.

Which suggests a better sequence than the plan's, and it is strictly less work:

1. Let the bench soak run long enough to confirm shape and plumbing - it has already proved the
   pipeline end to end.
2. Mount the Pi to the panel, **relay ribbon disconnected, relay board unpowered**.
3. Move the panel into the greenhouse.
4. Re-run the soak there. Now both sensors are in **the same air**, so the difference between them
   is the offset error rather than a room difference - a direct calibration instead of an inference
   - and the Pi is at its real installed equilibrium.

Step 4 is a better instrument than the plan's step 4, because "different rooms, so expect an offset"
stops being a caveat and becomes a measurement.

### The SCD41 offset, as measured

Applied 2026-09-10: **6.56 °C → 3.2 °C**, in `etc/agent.toml` so it is re-applied at every start.
Readings were running roughly 3.4 °C cold, and the rules engine reads temperature to decide whether
to run a propane burner as night heat.

Two paired measurements 38 minutes apart disagreed — 3.36 °C against 6.05 °C — and the second was
taken with a meter held in direct sun. The raw die temperature settled it: it was flat at
26.5–27.0 °C while the reference meters climbed 2.5 °C. Method and the three ways to catch that are
in [Hardware](Hardware.md#direct-sun-makes-a-cheap-reference-meter-useless).

**Confirmed once settled, by a reference the calibration never used.** After the restart transient
the sensor came to rest at **23.73 °C / 62.0 %** (raw die 26.93, so 3.2 °C of self-heating, matching
the offset). A meter at the _far_ end of the greenhouse, beside the legacy board, read
**23.9 °C / 59 %** — 0.17 °C and 3 points apart, from an instrument at the other end that played no
part in deriving the number. A post-sunset check is still worth doing, but the figure is no longer
resting on a single pair.

**That inverts an earlier conclusion.** The 6 °C spread between the two boards was read here as
microclimate. Some of it is, but most of it was two miscalibrated sensors pointing opposite ways:
corrected elantris and the legacy end's reference meters agree to within 0.2 °C, so the two ends
are much closer than the raw numbers suggested.

The **legacy controller's own sensor reads about 2.5 °C warm** — 26.16 °C against 23.9/~23.4 beside
it, and its humidity cross-check misses by 7 points, so it is likely off in its own right rather
than just displaced. That matters directly: the fan at 30 °C and night heat below 3 °C were tuned
against that sensor, so those numbers do not mean what they appear to when a corrected sensor reads
them. Re-derive the thresholds before `exhaust_fan` and `lights` get rules on taldain.

### The two boards are not in the same air

Worth knowing before anyone compares their sensors again. Both boards are in the greenhouse and
their readings still differed by several degrees, because they are at opposite ends of it:

| Board                          | Position                                          | Reads                                           |
| ------------------------------ | ------------------------------------------------- | ----------------------------------------------- |
| **elantris** (tempestas)       | by the **entrance, propped open** for circulation | cooler, better mixed, CO2 near outdoor baseline |
| **legacy Flask** (now taldain) | far end, **under the plant canopy**               | warmer, more humid, higher CO2                  |

Measured 2026-09-10: elantris ~20 °C while the legacy sensor read ~26 °C at the same moment, with
the gap wandering between 4.6 and 6.0 °C over twenty minutes as both drifted. So **the legacy
sensor cannot calibrate the SCD41** — most of that difference is location, not sensor error.
Calibration needs a reference meter placed beside the SCD41, which is how it is now being done.

Two consequences beyond calibration. A **threshold tuned on legacy numbers does not mean the same
thing on elantris** — the fan at 30 °C and night heat below 3 °C were chosen against a sensor
under the canopy. And it is a real, if mild, argument about zoning: a rule reading a sensor at one
end and actuating at the other is intended by [Architecture](Architecture.md), but the two ends are
demonstrably not interchangeable, so which sensor a role reads is a decision rather than a detail.

### Stage C, partially done

The bench sequence is further along than the phase table suggests, because the panel arrived built:

| Stage C step                                          | State                                                 |
| ----------------------------------------------------- | ----------------------------------------------------- |
| 1. Baseline `gpioget` before any change               | ✅ all lines inactive                                 |
| 2. `gpio=` defaults in `config.txt`, reboot, re-check | ⬜ **not needed on this board** — see open question 2 |
| 3. Relays connected, watch for clicks during boot     | ✅ all three stayed de-energised through a full boot  |
| 4. `kill -9` the agent and watch the gap              | ✅ measured, then closed under systemd — see below    |
| 5. Verify the safety surface against the LEDs         | ✅ all three, driven from the agent's own backend     |
| 6. Loads one at a time, burner last                   | 🔄 **channel 6 switches its load; 7 and 8 do not**    |

Channels 7 and 8 energise but no power reaches their outlets — an output-side wiring fault, not
diagnosed yet, and not blocking: both are sound from the controller's side. The burner therefore
moves to **channel 6** with the standing condition that only one of its two ganged outlets is ever
occupied. See [Hardware](Hardware.md#elantriss-own-relay-board).

**Step 4 turned up the opposite of what the plan assumed.** A `SIGKILL` leaves the pad an output
still driving its last level, with its bias intact — verified with `pinctrl get` on an unwired pin.
There is no float-back and therefore no gap. The hazard it replaces is worse in one way and better
in another: a crash at the safe level _holds_ the safe level, but a crash with the burner energised
holds that indefinitely, with the node-side dead-man dead alongside the process. systemd restarting
the agent is the cover, since the claim drives the failsafe — and that is now real rather than
planned: `kill -9` on the deployed unit restarted it in ~5 s and re-claimed at the failsafe.
`RestartSec=5` is therefore the width of the exposure, not a tuning knob. Written up in
[Safety](Safety.md#the-boot-window-hazard).

`LgpioBackend` is implemented, tested, and verified against the real chip on elantris: it resolves
`pinctrl-bcm2711` by label through the kernel's chipinfo ioctl, claims BCM 5/6/4 at their
de-energised level, reads them back, and refuses to start when a second process holds a line.

**Step 5 passed against the LEDs**, driven from that backend via
[../tools/relay-check.py](../tools/relay-check.py): BCM 6 → `DS7`, BCM 4 → `DS8`, BCM 5 → `DS6`,
each observed, never two at once. That confirms the permutation in the wiring table through the
agent's own code path rather than through `gpioset`. It also confirms the property the whole design
leans on: **claiming at the failsafe releases whatever the previous run left energised** — going
7 → 8 → 6, each step dropped the one before it without being told to. Nothing was plugged into any
outlet.

**The agent is now deployed** — systemd, `Type=notify`, the `flock`, `OOMScoreAdjust=-900`, GPIO
enabled in `etc/agent.toml`. Verified rather than assumed: the bench tool and a second agent are
both refused while it runs, a relay left energised is dropped when the agent starts, `kill -9` is
recovered in ~5 s, and a cold reboot brings it up in 21.6 s with the lines claimed and dark.
`systemd-analyze verify` found two directives in the shipped unit that systemd had been silently
ignoring, including the start limit that the no-crash-loop rule depends on. GPIO has **not** yet
been driven from an MQTT command end to end. See
[Linux Agent](Infrastructure/Linux%20Agent.md#the-gpio-backend). Deployment (a systemd unit, the
`flock`, `Type=notify`, `OOMScoreAdjust`) is still to do; the agent has only been run in the
foreground.

Samples now reach the Mac over the LAN listener, verified by subscribing as `tempestas-observer`
from the Mac and reading live `status` and `sample` payloads off `192.168.2.70:1883`.

### The end-to-end loop is closed

`HARDWARE_DRIVER=mqtt`, the Mac as controller, elantris driving real relays. Done 2026-09-10 with
no burner connected. What was verified, in order:

| Step                                           | Result                                                                |
| ---------------------------------------------- | --------------------------------------------------------------------- |
| Server connects as `tempestas-server`          | Connected to the LAN broker, subscribed                               |
| Unregistered node publishes                    | `pending`, readings **discarded**, logged loudly — the gate works     |
| Admit, then readings                           | Real SCD41 rows in Postgres, `boot_id` stamped on each                |
| Create a device on pin 5                       | Accepted — the pin check read the node's real advertised capabilities |
| `POST /api/devices/:id/on`                     | Relay 6 energised. First command from server to real hardware         |
| A command with a foreign `issuedBy`            | Refused, relay held, `CONTROLLER_CONFLICT` reached the server         |
| `kill -9` the controller **with the relay on** | LWT fired, node failed safe, relay de-energised in ~3 s               |
| The dead-man, independently                    | Tripped 30 s after the last heartbeat, as the backstop                |
| Anti-short-cycle                               | 409 on a second turn-on inside the 300 s window                       |

Two layers firing in the right order - the LWT at 3 s and the dead-man 27 s later - is the design
working, not redundancy.

**It also found a real defect, which is why the checkpoint exists.** The node failed safe and told
nobody: the pad was de-energised while the retained `gpio/state` and the device row both still said
the burner relay was ON. Written up as
[rule 3b in Safety](Safety.md#3b-a-node-that-changes-a-line-on-its-own-must-say-so), and closed on
both sides: the node now republishes its line state, and the server consumes it and corrects the row
per [rule 3c](Safety.md#3c-the-hardware-wins-and-the-disagreement-alarms). The server previously
held the correct level in memory with no callers at all.

A second, smaller gap: **`hello` is not retained**, so a controller that starts while a node is
already connected never learns the node exists - only its retained `status`, which carries no
capabilities. Restarting the agent is the current workaround. A `hello` request topic, or the server
treating a retained `status` from an unknown node as a prompt to ask, would close it.

One operational note: `npx nx serve server` holds a lock, so a killed server leaves the nx parent
behind and the next `serve` waits on it forever. Running `node dist/apps/server/main.js` directly is
the right way to test controller death.

## Running on both controllers

Running tempestas on both elantris and `taldain`, the far-end Pi 5, means two controllers, and the design for that
— fencing, what does and does not need replicating, and why the broker is the real single point of
failure — is in [Multi-Controller](Multi-Controller.md). The prerequisite is small and not yet
built: the agent logs the heartbeat `epoch` and never compares it, so a node binds to whichever
controller spoke last.

## Hardware bring-up and cutover

Software phases and hardware stages are independent; nothing below needs phases beyond 8.

**Stage A — the one cheap purchase worth making first.** If there is no independent backup heat, an
off-system **bimetal thermostat plus a small electric heater set to ~2 °C** decouples "don't freeze"
from "the software is healthy". Every dead-man decision downstream gets easier and more aggressive
once it exists, and a bad deploy at 2 a.m. in January stops being a crop-loss event. A **CO alarm**
is the other cheap independent device worth having near a burner.

**Stage B — sensor only, on the bench.** Run `scd4x_healthcheck.py`, record the serial and
self-test. Bring the agent up in **sim mode** first and verify the whole topic tree with
`mosquitto_sub -v`. Then switch to the real sensor with **`gpio.lines` empty** — the agent
physically cannot touch a pin. Run 48 h against greenhouse's live stream; different rooms, so expect
an offset, but the shape and CO2 baseline should track. Tune `temperature_offset_c`. (Done
2026-09-10; that stream went with the legacy app on 2026-11-22.)

**Stage C — relays on the bench, nothing connected to the greenhouse.** This stage exists to answer
the boot-window hazard empirically. Do not skip a step:

1. Baseline `gpioget` before any change (captured: all `inactive`).
2. Add the `gpio=` defaults to `config.txt`, reboot, re-check — expect `active active active active
inactive`. This proves the boot-window fix.
3. Connect the relay board with **no mains load, LEDs only**. Power-cycle and watch which relays
   click during boot. **If any active-low relay energises before the agent starts, external
   pull-ups are mandatory before mains.**
4. `kill -9` the agent and watch the gap. Same test, same conclusion.
5. Verify the safety surface against the LEDs: readback failure, dead-man trip, max-on latch,
   min-dwell clamp, retained-command rejection, expired-command rejection.
6. Then loads **one at a time in ascending order of consequence**. On elantris's panel this is far
   easier than the plan assumed, because loads plug in rather than being wired: a desk lamp into
   relay 1's outlet, watch it switch, unplug it; repeat per channel; **the CO2 generator last**,
   into a socket already proven with something harmless.

**Stage D — shadow mode.** Move elantris into the greenhouse, sensor connected, **relays connected
to nothing**, so NestJS computes and commands as normal and nothing it drives can hurt anything; its
decisions are read from `GET /api/rules/last-evaluation` and the log. Diff the two decision streams
for **3–7 days spanning at least one cold night and one hot day**. Every divergence is a
rules-porting bug. This is nearly free — the two Pis coexist happily because only one is wired — and
it is the only way to find those bugs before they can hurt anything.

> [!note] The cutover below did not happen this way
> The legacy app went on 2026-11-22, when its Pi 5 was reimaged as `taldain` with its loads
> disconnected, so there is no old system to move roles from or roll back to. The stages in use are in
> [Rebuilding the greenhouse](Rebuilding%20the%20greenhouse.md). Stage E is kept as history.

**Stage E — cutover, on a mild day, mid-morning, with a person present.** `pg_dump` greenhouse
first. Stop and disable the three old units; power the Pi 5 down but **do not wipe it**. Move the
wiring pin-for-pin. **Power on with the gas valve still shut** and confirm no relay clicks at boot;
then watch a full cycle on fan and lights only. Open the gas valve, observe one complete burner
cycle with the CO alarm in the room. Watch 24 h.

Then one role at a time, each rollback a single config edit: add the legacy system as a `virtual`
node so vent state is visible to the burner rule → reflash the Pi 5 to arm64 and admit it as a node
→ move `exhaust_fan` into `enabledRoles`, verify a full day, then `lights`.

**There is a second route for `exhaust_fan`.** A smart plug is a relay channel anywhere there is an
outlet, and the fan's declared safe state is `off` — the only safe state cheap firmware can hold on
its own. The fan can therefore move to tempestas **without being wired to elantris at all**,
decoupling this step from the relay panel and from the two channels that energise but deliver no
power. It does not extend cleanly to `lights`, whose safe state includes a hold, and never to the
burner. See [Off-the-shelf devices](Infrastructure/Off-the-shelf%20devices.md).

**Rollback:** the old Pi is untouched and one wire-swap away — target under 15 minutes. **Rehearse
it once in daylight before the real cutover**; a rollback first performed at 1 a.m. in a cold
greenhouse is not a rollback procedure. Keep a printed card in the greenhouse with the commands and
wiring, and don't reformat the Pi 5's SD card for at least a month.

## Deployment

**Everything runs bare metal under systemd. No containers anywhere on this machine.**

| Component               | Runtime            | Why                                                                                                                                                                  |
| ----------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Python node agent       | **native systemd** | Needs `/dev/gpiochip0`, `/dev/i2c-1`, group membership — and must start even if anything else is broken. Never put a runtime in front of the safety-critical process |
| Mosquitto               | **native systemd** | The agent depends on it; keep the whole safety path free of extra layers (~8 MiB)                                                                                    |
| Postgres 17             | **native apt**     | One canonical data directory managed by `pg_ctlcluster`, no bind-mount path to typo. Saves ~200 MiB of duplicated page cache on a 3.7 GiB machine                    |
| NestJS + Angular bundle | **native systemd** | One Node process serving both the API and the SPA. See below                                                                                                         |

> [!note] Live since 2026-09-10
> `tempestas-server.service` runs on elantris against native Postgres, serving the Angular bundle
> on `:7000`. Verified end to end: SPA at `/`, deep links falling back to `index.html`, `/api/nope`
> returning **404 rather than index.html**, and a real WebSocket (`transport=websocket`, no
> polling) carrying `reading:latest` every ~10 s with no proxy in front. All four units are
> `enabled`, so it comes back on boot.

### Why not Docker, having planned it

The plan called for the app in Docker, built on the Mac and pulled from GHCR. The justification was
"the Mac is arm64, so images build natively with no QEMU" — which argues that Docker _works_ here,
not that it earns its place. Against that: dockerd plus containerd is a couple of hundred MiB of
RSS and another daemon that can fail, on the machine whose own safety doc calls the OOM killer a
hazard, and it puts a registry round-trip over the internet in the path of deploying to a LAN-only
machine. Everything safety-critical was already native; this makes the app match.

### And no Caddy either

Caddy was in the plan for SPA fallback and the WebSocket upgrade. **NestJS serves the Angular
bundle itself**, and it already owns the socket.io upgrade — so the `map $http_upgrade` footgun
Caddy was chosen to avoid stops existing rather than being handled in one line. One process, and
nothing in front of the API.

### Four things this gets wrong if you are not careful

- **systemd cannot use nvm.** nvm is a shell function sourced from `.bashrc`, which does not run
  non-interactively — `ssh elantris 'node -v'` finds nothing even with nvm installed. Its binary
  path also embeds the version, so upgrading Node silently breaks the unit. Install with nvm, then
  point the unit at a stable symlink:

  ```bash
  sudo ln -sfn "$(nvm which 22)" /usr/local/bin/node
  sudo ln -sfn "$(dirname "$(nvm which 22)")/npm" /usr/local/bin/npm
  ```

  It has to be named `node`. A prefixed name like `tempestas-node` looks tidier and breaks npm,
  which starts `#!/usr/bin/env node` and finds nothing on a non-interactive PATH. Upgrading Node is
  then: install, repoint both, restart — the same shape as the agent's absolute venv path.

- **Never build on the Pi.** An Angular production build is 1.5–2.5 GiB on a 3.7 GiB machine, which
  puts Postgres and the burner controller in reach of the OOM killer. Build on the Mac and ship
  `dist/`. The server bundle sets `generatePackageJson: true`, so `npm ci --omit=dev` against the
  generated manifest installs only runtime dependencies.

- **The OOM ordering matters more than the numbers.** The agent is killed last: it enforces the
  dead-man locally and is the only thing still running when the server is gone. The **server is the
  least protected** of the four, not equal to the agent.

- **A deploy turns the burner off.** Stopping the server fires its last will, the node fails safe
  within ~3 s, and the relay opens for the length of the deploy. Downtime is acceptable by
  decision, but do it in daylight rather than on a January night.

### Deploying

No zero-downtime machinery, by decision — a few minutes offline is fine.

1. Build on the Mac, `rsync` `dist/` and the units to the Pi.
2. `npm ci --omit=dev` in the server's dist folder if its manifest changed.
3. Run any migrations **manually**, and check `migration:show` first.
4. `systemctl restart` the units.

**Only one controller may hold the heartbeat.** With the server on the Pi, starting
`nx serve server` on the Mac against the same broker puts two controllers on one relay. That
handover belongs in one script so it cannot be half-done.

Keep `/etc/tempestas/`, the Mosquitto config and every unit **in the repo**, installed by a
provision script, so Postgres stays the only stateful thing on the machine. Nightly `pg_dump -Fc`
**pushed off the machine** to the Mac — a backup living on the same SD card is not a backup — plus one
restore drill, because an untested backup is a hypothesis. Tailscale rather than a port-forward if
remote access is ever wanted. Hardware watchdog on, but only after the firmware `gpio=` defaults.

The app and agent write to **stdout and own no files**; journald caps itself
(`SystemMaxUse=200M`, `MaxRetentionSec=14day`). That is the structural fix for the old system's
5.4 GB log — it grew unbounded because the app owned its own file and nothing capped it.

## Open questions

Answer each before its stage, not before starting.

1. ~~**What does "Extra Relay" (BCM 12) control?**~~ **Moot for elantris (2026-09-09).** That was the
   greenhouse Pi 5's mystery channel. elantris has its own panel with three known outlet-wired
   relays and five unwired ones, so nothing unidentified is in reach. On the Pi 5, now
   taldain, it [drives nothing](Hardware.md#extra-relay-bcm-12-is-identified--it-drives-nothing).
2. ~~**Relay board polarity, pull-ups and JD-VCC.**~~ **Answered on the bench, 2026-09-09.**
   - **Active LOW, measured.** Driving a line low energises; releasing it de-energises. Confirmed on
     all three wired channels.
   - **The boot window is clean on this board.** BCM 4, 5 and 6 come up as unclaimed inputs held
     high by their internal pull-ups, and all three relays stayed de-energised through a full boot,
     observed directly. The opto isolation plus a ~1.8 kΩ series resistor means the Pi's ~50 kΩ
     pull-down could never deliver the milliamps an optocoupler needs. The firmware `gpio=` defaults
     and external pull-ups drop from mandatory to belt-and-braces **on this board** — they remain
     mandatory on taldain's directly-driven one.
   - **Logic runs at 5 V with the jumper fitted**, reversing an earlier recommendation in these
     docs. See [Hardware](Hardware.md#drive-the-logic-side-at-5-v-jumper-fitted).

3. **How long should a node hold the burner on at night after losing the brain?** The one dead-man
   case that isn't obvious, since the burner is the night heater. Long enough to ride out a restart
   or a WiFi blip; short enough that a dead controller doesn't leave it burning until morning.
   _(Blocks phase 8.)_
4. **Is there any independent backup heat?** If yes, the dead-man can be aggressive and question 3
   gets easy. If no, the hold has to be long, and Stage A is the single best resilience purchase
   available.
5. **Boot elantris from a USB3 SSD?** Strong recommendation. One hour, removes the SD endurance
   question permanently.
6. **Confirm one dashboard, not one per node.** The web UI is served only by elantris; other nodes
   are agents with no UI.
7. ~~**Stats default window.**~~ **Answered in phase 6:** a rolling 24 hours by default, `days=n`
   aligned to local midnight, and `to` clamped so it is never in the future. See
   [Readings](Infrastructure/Readings.md#how-a-query-becomes-a-window).
8. **Irrigation is not climate-shaped — what config does it get?** The climate rule kinds are
   setpoints, hysteresis and a time window; watering is dose, interval and veto. Since 2026-11 each
   role's rule names a kind with its own fields, so watering can be a kind of its own with its own
   pure evaluator — the same pattern, not the same struct. See
   [Off-the-shelf devices](Infrastructure/Off-the-shelf%20devices.md).
   _(Blocks a `pump` role, and cheap to decide before there are rows.)_
9. **What does watering scope to, given a zone is an airspace?** A zone is deliberately "one
   airspace, one temperature, one CO2 concentration", which is why rules scope to it. Two benches in
   one airspace need independent watering, so `zoneId` does not provide the scoping. Either a
   smaller unit exists, or a pump and its probe scope themselves.
   _(Blocks a `pump` role.)_

## Known platform risks

- **Never build or `nx serve` on the Pi.** See [Development setup](Getting%20Started/Development%20setup.md).
- **The e2e specs run in the installed Google Chrome.** The Pi has no Chrome, so e2e runs on a
  development machine only, never on the Pi.
- **Angular Material 20 is M3 and dropped `deeppurple-amber`**, the theme the current app uses.
  Take a prebuilt (`azure-blue`) or define a custom M3 theme. Budget an hour; don't discover it in
  phase 9.
- **SD card writes** ~150–250 MB/day before amplification. Mitigations in [Hardware](Hardware.md).
- **Boot-state divergence** between server and node after either restarts — mitigated by retained
  per-pin state topics that each node republishes as it connects, so divergence is detectable and
  the rules engine decides a device it owns again from the truth.

## When to update this file

- A phase is finished (move it to **done**, and record anything it deferred)
- A checkpoint changes
- An open question is answered — replace it with the decision, in the doc where the decision belongs
- A bring-up stage completes
