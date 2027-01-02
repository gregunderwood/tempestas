# Safety

## What it is

The CO2 generator is a **propane burner**, and it is also the greenhouse's **night heater**. That
single fact is why this document exists and why it is the first link in [AGENTS.md](../AGENTS.md):
failing it off is not the safe default, so "when in doubt, turn everything off" — the reflex that
works for most control systems — can kill a crop here.

Everything below is a decided policy, not a suggestion. If a change requires breaking one of these,
say so out loud and get it confirmed; do not quietly relax it.

## The four rules that get broken by accident

### 1. Commands are never retained

A retained `gpio/set` replays on **every reconnect** of a node that may be running a combustion
burner. State and status are retained; commands are transient.

⚠ **The retain flag does not enforce this on its own.** MQTT sets it on a delivered message only
when that delivery is caused by a new subscription, so a retained command published while everyone
is already connected arrives looking entirely legitimate — verified against a real broker in phase
7, where the node obeyed it and the message stayed on the bus to replay later.

The layer that works is **ownership**: the server is the only legitimate publisher of a command, so
anything else is `CONTROLLER_CONFLICT`. The server logs it at ERROR and **clears the retained slot**.
Delivery itself is stopped only by broker ACLs (phase 12), and a node must refuse a foreign
`issuedBy` (phase 8). `expiresAt` and `cleanStart` remain as the other two layers.

The full layering and the obligations it puts on a node are in
[MQTT Contract](Infrastructure/MQTT%20Contract.md#the-retained-command-trap).

Encoded in [../libs/domain/src/lib/hardware/mqtt-contract.ts](../libs/domain/src/lib/hardware/mqtt-contract.ts)
as `mqttQos`, so it cannot drift into folklore.

### 1b. A clean disconnect fires no will

MQTT **suppresses the last will on a graceful DISCONNECT**. The LWT therefore covers a crash, a
kill, or a network drop — and not an orderly shutdown. Anything that stops cleanly must publish its
own retained `status: offline` first, or it is left looking online forever while nothing is driving
its pins. The server does this in `onModuleDestroy`; every node must do the same.

The server waits at most 3 s for the broker to acknowledge that status, long enough for one
reconnect, so a broker that is only restarting still hears it. If the wait runs out, it drops the
connection **without** a DISCONNECT, so a broker that is there but not answering still holds the
will. A broker that has crashed has lost the will, and may keep a retained `online` until a server
connects again. No node switches a relay on that status, and each one's dead-man counts from the
last heartbeat either way. A node trying a new release does read it: its update gate counts time
only while the server is `online`, so a wrong `online` can make it roll back a good release.
Whatever else is still open 6 s after the signal, such as a web request waiting on a silent
database, the server exits. A stop never publishes a `gpio/set`. `tools/server-stop-check.sh` stops
a real server in each of these states.

Found by testing: a virtual node calling `client.end()` fired no will at all, and the registry went
on reporting it as online.

### 2. Stale is not off

When a node's LWT fires, its pins become **`unknown`**, not `0`, and the UI renders unknown
distinctly. Only a fresh `gpio/state` restores known state: each agent republishes every managed
line as it connects, and a restarting server reads the retained ones. Nothing sends a node the
state it should be in. The rules engine decides a rules-enabled device again from the corrected
row at its next 10 s tick ([Level-triggered](#level-triggered-not-edge-triggered)). A device with
`rulesEnabled` off is never driven again on its own: after a node reboot or a dead-man trip it
stays at the failsafe level until a person switches it.
An "assume off" default is how a UI ends up confidently showing a burner as idle while it burns.

### 3. Publish first, persist only on success

```ts
await this.hardware.setPin(device.node.slug, { pin, level, label }); // rejects on readback mismatch
device.onAt = now; // only now
await this.devices.save(device);
```

The old system did the reverse: a failed GPIO write was logged and the row updated anyway, so the
database silently drifted from the hardware and the UI showed a heater as running when it was not.
`DevicesService.drive()` is the single choke point — every path (`turnOn`, `forceOn`, `turnOff`,
and the rules engine) funnels through it.

### 3b. A node that changes a line on its own must say so

Found end to end on real hardware, and it is the same drift arriving from the other direction. The
node failed safe on the server's LWT, de-energised the relay, and **published nothing**. The result:

| Source                    | Said                        |
| ------------------------- | --------------------------- |
| The pad                   | de-energised — relay OFF    |
| The retained `gpio/state` | `level: 0` — relay **ON**   |
| The `devices` row         | `isOn: true` — relay **ON** |

Only the hardware was telling the truth, and `gpio/state` is retained precisely so a controller can
read it to reconcile after a restart — so the one value designed to correct the drift was the one
lying. The concrete harm showed up immediately: with the row still saying ON, the anti-short-cycle
guard returned **409 on the next attempt to turn it on**. On a cold night that is a burner that
stays off because the database believes it is already running.

Fixed in `Agent.enter_failsafe()`, which now goes **hardware, then state, then alarm** — so anything
reacting to the alarm already has the truth — and in the agent's `on_connect`, which republishes the
state of every managed line, since after an agent restart the retained value is otherwise the level
from before the restart rather than the failsafe the claim just applied.

### 3c. The hardware wins, and the disagreement alarms

The decided policy for a divergence, and the other half of 3b. `DevicesService` subscribes to
`HardwareService.pinStates$` and corrects the row from what the node reports.

- **The level comes from the hardware.** It is the only party that knows.
- **A correction records the node's own timestamp**, not our receive time, so `offAt` is the moment
  the relay really opened and the minimum-off window is never shorter than reality. A forward-dated
  observation is clamped to now, because a node with a fast clock would otherwise park a heater's
  cooldown in the future.
- **`onAt` is never rewritten when correcting to off.** The timestamps are the audit trail.
- **A correction only ever applies when the observation is newer than the row's last transition.**
  `gpio/state` is retained, so a controller gets one replayed on subscribe; believing one that
  predates a command we have since sent would undo a command that succeeded. This ordering guard is
  also what guarantees a correction always flips the derived state.
- **An unknown level changes nothing.** Stale is not off.
- **A pin this server is mid-command on is skipped.** A commanded change arrives twice — as the
  node's `gpio/state`, and as `drive()`'s own save — and the node answers in milliseconds while the
  save is still in flight, so the row legitimately still holds the old value. Without the guard
  every commanded off was reported as a divergence. An alarm that fires each time teaches whoever
  reads the log to skip the line that matters.
- **It alarms.** ERROR to the log, a `device:state` push so any connected browser is immediately
  right, and an entry in `GET /api/health`'s `problems` for 24 h — long enough that an overnight
  failsafe is still reported in the morning. A divergence means something upstream already failed,
  so it is never corrected quietly.
- **Except the one the server can explain.** An agent claims every line at its failsafe level as it
  starts, so the first report for each pin after a hello with a **new** `bootId` may disagree on
  purpose. That one is a WARN and stays out of `problems`; the row is still corrected. Everything
  else stays an ERROR, including a dead-man trip during a server outage. A reboot is only provable
  against a stored `bootId`, so a node that reboots while the server is down still alarms.

Verified against the real panel: relay energised, controller `kill -9`ed, node failed safe, and on
restart the server logged the divergence, wrote `offAt` at the node's observed time nine seconds
after `onAt` rather than at the much later moment it found out, and reported it as degraded. The
turn-on that had returned **409** then returned **200** and switched the relay.

> [!note] Deliberately not done
> The row is corrected; the hardware is **not** re-driven to match the database. A controller
> restart must not energise a burner with no human involved.

### 3d. A device that is on keeps its pin and on level

The pin and the on level decide which relay a device drives and what "on" means. `PUT
/api/devices/:id` refuses to change either while the device is on, with **409**
`DEVICE_ALREADY_ON`: moving an energised device would leave its old relay running with nothing
tracking it. Turn it off first. Other fields can still change while it runs.

- **Edits, switches and 3c's corrections of the same device run one at a time** (`PerDeviceQueue`
  in `DevicesService`). Each loads and saves the whole row. Otherwise a rules cycle or a correction
  to on could land between the edit's check and its save, and the save would write back the stale
  times and move the pin of an energised relay. A correction that loaded before an edit would put
  the old pin or on level back.
- **A report one of our own commands overtook is dropped.** A correction waits its turn, so it
  can run after a switch that started once the report arrived. That report describes the pin
  before the command, however live it is. A command that failed never reached the node, so it
  overtakes nothing.
- **Saving switches nothing.** After a remap the row is read from the pin's last report under the
  new mapping, without 3c's ordering guard: the row's times belong to the old mapping, and after a
  restart the last report is a retained replay older than them. A device whose on level flipped
  can show as on without anything having switched, which is the truth about the relay.

### 4. A null CO2 means unknown, never zero

The node reports validity honestly and **never substitutes a last-known-good value**. A null
coerces to `+Infinity` downstream, so the daytime enrichment branch stays off. A dead sensor stuck
on a low reading would otherwise run the burner indefinitely on a phantom "CO2 is low".

The night heating branch never reads CO2 at all, so a dead CO2 sensor must not affect it.

### 4b. A calibration moves what the rules see, so it is bounded and said out loud

A sensor's calibration offset is added at ingest, so the heater and CO2 rules act on the corrected
reading from the next sample on. A wrong offset is a wrong thermostat. So an offset is bounded
(±5 °C, ±15 % RH, ±200 ppm; a bigger one is a fault, not a calibration), a null stays null and is
never offset into a value, every write is made on the leader only and logged with what it
replaced, and the page says what the change does before each write. Under-correcting stays the
safer error, as for the chip's own offset: a sensor reading cold makes the heater run more. See
[Readings](Infrastructure/Readings.md#raw-and-calibrated).

**Calibrations are not copied to a follower.** After a promotion the new leader's rules act on
uncalibrated readings until each offset is set again there, and nothing on any page says so yet. A
probe whose offset was negative then reads warm, which runs the heater less. Setting them again is
the first step after a promotion; see [Multi-Controller](Multi-Controller.md#policy-transfers-for-free-reachability-does-not).

### 4c. A zone's rules come only from a reviewed template

A zone's rules decide when a heater, heat tape or propane burner runs, and what each does when its
sensors go quiet. So no setpoint is typed into a form: the web app applies one of a fixed set of
templates kept as code beside the engine and reviewed like any other change. Frost protection is
the pumphouse's posture, heater on below 2 °C and off above 5 °C, heat tape on below 4 °C and off
above 6 °C, read from the coldest probe, **both on when stale**; greenhouse CO2 is the burner as
running, holding its last state when stale. Applying one is confirmed in the browser after it shows
every role, setpoint and stale behaviour and every role it stops driving, is refused on a follower
(`CONTROLLER_IS_FOLLOWER`), is checked by `parseZoneRulesConfig` before it is written, and is
logged with the config it replaced and the address it came from. A template also decides what
happens to each device it stops driving, and the dialog says so before anything is saved:

- **Heat ends on, never off.** A heater or heat tape the template stops driving is switched on, and
  runs until somebody changes it. All of it is checked before any of it is switched: if any could not
  come on, because its agent is offline or it is inside its minimum off time, nothing is switched or
  applied and the old rules keep driving it (`409 HEAT_NOT_CONFIRMED_ON`). Only a command that then
  fails can leave some of that heat switched on by an apply that is refused. The refusal names it, and
  the old rules drive it again.
- **Everything else goes off**, the burner included. In a greenhouse the burner is also the night
  heat, and the dialog says so. A device not confirmed off is named with the reason, in the dialog and
  in the server's log as an error: it may still be running, and nothing tries again.
- **The new rules are saved last.** No rules cycle runs during an apply, so the old rules cannot
  switch a device back in between. If the server stops, or the save fails, before then, the old rules
  are still in charge of everything.
- **A device left with no rule stays on the zone's card** for as long as it is on, or its agent is
  offline and so not known to be off, whoever opens the page and however the apply's answer was lost.
- **A device held by hand is left exactly as it is**, heat included, and named as held, even when the
  hold is made while the template is being applied.

Each switch is an ordinary [device command](#3-publish-first-persist-only-on-success): never retained, saved only once
published, and refused by the minimum off time rather than forced. Heat left on this way has no rule
behind it, so when its machine restarts or its dead-man fires it goes to its own cut-off position and
stays there. Templates change what
a zone is written with, never how a written zone runs: the engine and its stale handling are not
changed by them. A role a template owns that has no sensor is decided by its `onStale` as any
owned role is (see [Layer 1](#layer-1--server-side-stale-sensor)), so Frost protection
applied before its probe exists runs both loads. A template does not set how long a node holds its
lines when the leader goes quiet: that is 30 s until it is set and sent from the node's own page (see
[Layer 2](#layer-2--node-side-dead-man)). See [Rules and Climate](Rules%20and%20Climate.md#rule-templates).

## The admission gate

An unknown node that publishes `hello` becomes a **`pending`** row. While pending the server sends
it no commands and **discards** its readings. Admission is one click.

The reason is blunt: a stray ESP32 on the WiFi must not be able to inject a temperature reading
that starts a combustion burner. Paired with **per-node Mosquitto credentials and ACLs** restricting
each node to `tempestas/v1/node/{its own slug}/#` — any MQTT client can otherwise publish as any
node. Neither layer is optional once something other than a Pi is on the network.

Only the leader admits. A follower's server refuses that, like every other change to the system,
before the request reaches its handler; see
[Commands come from the leader only](#commands-come-from-the-leader-only).

Full lifecycle in [Infrastructure/Nodes.md](Infrastructure/Nodes.md).

## Commands come from the leader only

A follower never publishes a command, a node configuration, an update or a heartbeat: the one thing
it publishes is the hello request. Three layers hold that, each on its own:

1. **`LeaderOnlyGuard`** refuses every HTTP request that is not `GET`, `HEAD` or `OPTIONS` with
   `409 CONTROLLER_IS_FOLLOWER`. The two exemptions, `POST /api/system/upgrade` and
   `POST /api/system/sync-now`, act on the follower itself. **An upgrade there can still move a
   relay**: it restarts the follower's agent, and each line the agent claims falls to its fail-safe
   level while it does. `UPGRADE_BLOCKED_BY_LIGHTS` does not fully cover that on a follower: it
   reads the devices in the follower's own database, which are not copied from the leader, so a
   light added on the leader since is not seen. Before upgrading a follower whose agent drives
   relays, look at the leader's Devices page for a light that is on.
2. **The hardware driver** refuses to set a pin, send an update, send a configuration or reboot a node.
3. **The broker login** of a follower's server may publish nothing but the hello request.

Turning a device **off** at a follower is refused with the rest. Stop it on the leader or at the
relay. The node's dead-man is no substitute: it does not act while the leader heartbeats. The role
comes only from `CONTROLLER_ROLE`, read at boot. See
[Multi-Controller](Multi-Controller.md#a-followers-server-refuses-every-change).

## Who may claim a pin

Claiming a line decides what a load does whenever nobody drives it: during every restart, every
cut-off from the server, and every boot until the agent runs. It used to take a human edit of
`agent.toml`, a root-owned file on the machine, so a compromised server or broker login could drive
only lines a person had already claimed there.

The rule is now: **claiming a line, or changing its failsafe level, is a confirmed, logged act on
the leader.** The leader sends the node its whole configuration on `config`
([the config command](Infrastructure/MQTT%20Contract.md#the-config-command)). That widens what
the leader's login can do, so the node holds these lines itself:

- **Only the bound controller.** A configuration whose `issuedBy` is not the controller that
  heartbeats at the node is refused with `CONTROLLER_CONFLICT`, a retained one with
  `RETAINED_COMMAND_DROPPED` and an expired one with `COMMAND_EXPIRED`, and none is taken before a
  controller is bound. The server treats `config` as a command topic, so it logs one published by
  anyone else and clears a retained one. Only the leader server's broker role may publish
  `config`; a node's role may only read its own.
- **No pin it should not touch.** The agent refuses a pin off the 40-pin header (BCM 2–27), BCM 2
  and 3 while I2C is on or the sensor is an SCD4x, the 1-wire pin while 1-wire is on or the sensor
  is a DS18B20, and a pin named twice, and names each one in its answer. It reads the 1-wire pin
  from the first `dtoverlay=w1-gpio` in `config.txt`, or a `dtparam=gpiopin=` line after it, not
  its includes or filters, and knows nothing of SPI or UART pins.
- **No line without a chosen failsafe level.** There is no default, because a heater or exhaust fan
  failing on or off is a real choice in winter.
- **No setting that weakens the node's own guards.** The sample interval is the main loop's tick,
  where the dead-man is checked, so it must be from 5 to 15 s; a dead-man sent from the leader must
  be a whole number of seconds from 30 to 900; offsets and altitudes are bounded
  and finite; a simulated sensor is refused on a production node, whose rules would act on its
  invented readings. `agent.toml` is held to the same limits, except for its dead-man, which loads
  as it always has: that file is written on the machine by a person.
- **`agent.toml` wins.** A machine configured by hand refuses every configuration from the leader.
- **Applied whole, kept locally, never in a loop at start.** An accepted configuration is saved
  before the agent restarts into it, and a reboot with the server down claims the saved lines at
  their failsafe levels at once, as `agent.toml`'s would be. What decides a restart is whether the
  settings differ from those it runs, not the revision. It refuses a change within 75 s of the
  last restart into the leader's settings, even ones it could not apply, timed by the process's
  own clock, because systemd stops restarting a unit after five starts in 300 s. Saved settings
  that cannot run never crash-loop it at start: settings it cannot read, such as a newer agent's
  after a rollback, and lines it cannot claim leave it bare, a sensor that will not start leaves
  the lines claimed and supervised with no readings, and in every case it stays connected and
  raises `SETTINGS_NOT_APPLIED` with the reason after every hello.
- **Every change drops every line to failsafe.** Applying a change restarts the agent, so each
  claimed line passes through its failsafe level, not only those the change touches. As after a
  node reboot, a device whose `rulesEnabled` is off stays there: adding a fan line turns off a
  heater run by hand whose failsafe is 0. The leader's confirmation has to say so.
- **Its boot file is written by a root helper that trusts nobody.** From contract 1.8 a
  configuration may carry `boardSettings`, I2C and the 1-wire pin, and every claimed line's failsafe
  level goes into `/boot/firmware/config.txt` beside them. The agent cannot write that file: it
  leaves a request that names only the action, and `tempestas-board-settings` reads the saved
  configuration, which the agent's user owns, as untrusted input and checks it again. It writes
  `dtparam=i2c_arm=on`, `dtoverlay=w1-gpio,gpiopin=<pin>` and `gpio=<pin>=op,dh` or `op,dl`, between
  its own markers at the end of the file, and keeps every other byte. It refuses, changing nothing,
  a pin off the header, a bus on a claimed line, a line with no level, damaged or repeated markers,
  and any line set by hand that disagrees or may not hold its level, which it names. A bus set by
  hand under a filter such as `[pi4]` counts as on, since the filter may match this board. See
  [the board helper](Infrastructure/Linux%20Agent.md#the-board-helper).
- **Only a confirmed configuration writes it.** An install, an upgrade and an agent start never do,
  so a node whose lines were claimed before this release gets its boot levels from one more send. A
  machine configured by `agent.toml` is never written. Every configuration carries the board
  settings, so the helper compares first: when the file already says all of it, as when only the
  dead-man changed, it touches neither the file nor its backups, and no reboot is needed.
- **Lines go to this board's header chip.** The leader names pins, not chips; the agent finds the
  chip behind the 40-pin header (`pinctrl-rp1` on a Pi 5, `pinctrl-bcm2711` on a Pi 4,
  `pinctrl-bcm2835` on a Pi 3 or Zero) and refuses lines on a board where it finds none.

Removing a line from a node's configuration does not make its load safe. The agent stops driving
it, but the pad keeps its last level until the board restarts, and then takes its power-on
default, which for BCM 9–27 is a pull-down that energises an active-low relay. Its firmware
`gpio=` line in `config.txt` goes with it, so nothing holds the pin through the next boot, and the
send's confirmation warns of that; see [the boot-window hazard](#the-boot-window-hazard).
Once it has restarted without the line, the agent clears that line's retained `gpio/state`, so
no one is shown a level for a relay nothing drives; it clears only lines it no longer claims, and
touches no pin to do it. That changes what is shown, not the pad.

Only the leader server publishes `config`, and only for `POST /api/nodes/:id/configuration`,
which names the sensor, lines, dead-man and board settings the operator confirmed and is refused if the server would now
send anything else. Each line comes from a device, whose failsafe choice has no default, and every
send is kept with the node's answer in `node_configurations`; see
[Configuring a node from the web](Infrastructure/Nodes.md#configuring-a-node-from-the-web). The
node page's confirmation lists each line claimed, changed or released, says a released line is
held at its old failsafe level by the restart, with nothing to switch it, until the board restarts.
It names each load whose pin rests at its on level from power-on (an active-low one on BCM 9–27, an
active-high one on BCM 2–8), and says the restart drives every line to failsafe, naming each device
with rules off and whether that leaves it on or off; see
[the node screen](Web%20App.md#the-node-screen).

## The boot-window hazard

⚠ **This is the most dangerous property of the physical build. The firmware mitigation is built,
but it is in force only on a node that was sent its configuration since and has rebooted, and the
external pull-ups are still needed: nothing holds a line for about the first second after power-on.**

BCM 9–27 default to **pull-down** on the BCM2711. Four of the five relays are **active-LOW**:

| Device            | BCM | polarity    | level when unclaimed | relay when unclaimed |
| ----------------- | --- | ----------- | -------------------- | -------------------- |
| Extra Relay       | 12  | active-LOW  | LOW                  | **ON**               |
| **CO2 Generator** | 16  | active-LOW  | LOW                  | **ON**               |
| Exhaust Fan       | 20  | active-LOW  | LOW                  | **ON**               |
| Lights            | 21  | active-LOW  | LOW                  | **ON**               |
| Single Light      | 26  | active-HIGH | LOW                  | OFF                  |

A line is unclaimed during the **entire boot window**, **every crash-restart gap**, after any
`gpio_free()`, and **forever if the agent fails to start**. In all of those windows a gas burner is
being commanded on with nothing supervising it.

That was the old wiring, on the board that is now taldain's. Its BCM 16 drives nothing today: the
burner is on elantris's BCM 5. That pin resets to pull-up, so on elantris's active-low board the burner's
relay rests off, held only by the Pi's weak internal pull-up. The hazard stays for any load on these pins.

The old system ran a year like this. The likely reason nothing happened is that the relay board
has its own input pull-up — **but nobody has measured it.** Measuring it is a gating step.

Three mitigations, all required, because each covers a window the others do not:

1. **Firmware** — `gpio=12,16,20,21=op,dh` and `gpio=26=op,dl` in `/boot/firmware/config.txt`.
   VideoCore applies this ~1 s after power-on, before the kernel, so it closes the boot window from
   then on, not that first second. A configuration sent from the node's page writes a line for each
   claimed device at its failsafe level, and the page says for each whether it is in place. A
   relay with no device, such as BCM 12, gets none, and still needs its line written by hand.
2. **Hardware** — external 10 kΩ pull-ups to 3V3 on each active-low relay input. The only
   mitigation that works when no software is running.
3. **Software** — claim each line with a bias pulling toward its **declared failsafe level**
   (`SET_PULL_UP` for an active-low relay), not `SET_PULL_NONE`. The internal ~50 kΩ pull-up is
   ~66 µA, too weak to trust against an opto-isolator input on its own, but the bias survives both
   a release and a kill, so it is the state the pad settles into once no software is left to have
   an opinion.

> [!important] What a released line actually does, measured
> The assumption above used to be that **after `gpio_free()` the pad reverts to input**. On this
> kernel it does not. Measured on elantris with `pinctrl get`: `gpio_free()`, and a `SIGKILL` of
> the whole process, both leave the pad an **output still driving its last level**, with the bias
> intact. It does not float and it does not revert.
>
> That cuts both ways. A process killed at the safe level holds the safe level — better than
> assumed. A process killed with a burner energised holds **that**, indefinitely, with nothing
> supervising it and the node-side dead-man dead along with the process. The cover is systemd
> restarting the agent, whose claim then drives the failsafe; the exposure is the restart delay.
>
> Two consequences, both already in the code: claim at the **failsafe** level rather than trying to
> preserve state across a restart, and rely on the rules engine to bring a legitimately-running
> burner back once the claim's `gpio/state` has corrected its row. The old system's `gpio_free()`
> hazard was real but had a different mechanism — `RPi.GPIO.cleanup()` explicitly sets pins back to
> input, which the chardev path does not.

Two related deletions, both carried from the old system:

- **Never call `gpio_free()` on shutdown.** Freeing the line energises the burner.
- **Delete the boot-time relay click test.** It energises a gas burner at every boot, defeats the
  300 s anti-short-cycle protection, and combined with `Restart=always` and a crash loop becomes
  repeated ignition attempts. It also proves little — a readback verifies the GPIO pad, not the
  relay coil. Replace it with an on-demand `gpio-click <pin>` that refuses hazardous lines by
  default. Same for the old readiness test that claims and writes **BCM 18**, an unmanaged pin.

### Rebooting a node from the web

A reboot opens that window on purpose, so ordering one is guarded like a command that moves a relay:

- **One order, one reboot.** `reboot` is QoS 1 and never retained. The node refuses a retained one,
  an expired one, one from a controller it is not bound to and any before it is bound. It records the
  order's id on disk before it asks for the reboot, and never acts on that id again, so a message
  that is delivered twice or replayed cannot start a loop. The helper keeps the last id too.
- **Not twice in a row.** The node refuses a reboot within 120 s of its last boot, while an update
  is being installed, and while its boot file is still to be written.
- **Only the leader, for a node that can.** The server orders one for an admitted, online node whose
  hello says `takesReboot`, once at a time, and only the leader server's broker role may publish it.
- **Only for the boot the person saw.** The order names the boot id the page showed. The server
  refuses one for an earlier boot, so a page left open cannot restart a board that is back already.
- **Lines are left as they are.** Nothing is freed first, as freeing a line can energise its relay.
- **The dead-man does not cover it.** A node's dead-man runs in its agent, which stops with the
  board. However long it is, that node's own lines go from their boot level, if one is in place, to
  their failsafe when the agent starts.
- **The person is told.** The confirmation says so, says the relays are unsupervised until the agent
  starts, and names each load whose boot level is not in place. It also says what happens when the
  machine is the leader's own: the server, the broker and the page stop with it, and every other
  node goes without a leader until it is back. Each holds its lines as they are for its own
  dead-man, 30 s by default and up to 15 minutes, and only then fails them safe. So a node with a
  long one rides out the reboot, and its loads stay on or off with nobody in control until then.
- **The leader's own machine remembers the order.** It is saved before it is published. As the
  machine goes down the server says `offline` and stops within seconds, which trips no node early,
  and the server that starts again takes the order up and learns of the reboot from the node's next
  hello.

**After a roll back**, an agent before contract 1.8 takes no board settings and no reboot from here,
and the leader sends it neither. It never reads the saved ones, and its lines and dead-man load as
before; before 1.7 the dead-man is the default too. What the helper wrote stays in `config.txt`,
which nothing then keeps in step. If a line's failsafe changes on such a node, its boot level is the
old one until the agent is updated and the configuration sent again, so update it first. The node page
says so on the Board card and before each send, and names every line whose pin or cut-off level is not
what the boot file was last given, a removed or moved one too. Two limits:

- **A leader that was itself rolled back cannot warn.** It runs the older code, which knows nothing of
  boot levels, so a line changed there is a boot level left wrong with no word on any page.
- **A leader knows only the sends in its own database.** A promoted follower, or a server whose
  database was rebuilt, cannot warn of levels another one had written.

## Three layers of run-time protection

They are separate because they fail independently.

### Layer 1 — server side, stale sensor

If readings stop arriving, the rules engine applies the role's `onStale` policy (**hold last state**
unless the zone says otherwise, as the pumphouse's fail-on does), logs at ERROR, sets
`systemStatus.sensorStale`, and the Angular app shows a loud, persistent banner. The banner names
each quiet sensor and says what each affected device is doing. Hiding it only collapses it to one
line, which stays on every page and opens again when the news changes.

Neither automatic alternative is safe: failing everything off can freeze the greenhouse, forcing
heat on can cook it. A human decides. **This is only sound if the alarm is actually visible** — the
banner is a required part of the feature, not a nice-to-have.

A role whose zone has **no** candidate sensor gets the same treatment. Whether its only node moved
to another zone, was disabled, was never admitted or was deleted, the engine decides an owned role
with no sensor by its `onStale` (reason `no-sensor` for hold, `no-sensor-failsafe` for on or off),
logs at ERROR, opens a stale-sensor period and sets `sensorStale`, and the banner says "No sensor
for heater in Pumphouse" with what each device is doing. No owned role can sit unwatched. A role the
zone does not own stays a quiet `role-not-owned` and drives nothing. Moving a zone's last reporting
node out of it is still worth stopping first, so the server refuses such a move with
`ZONE_MOVE_LEAVES_ROLES_WITHOUT_SENSOR`, naming the zone and the roles, unless the request
acknowledges that zone and every one of those roles (`ZoneDepartureGuard`). The check runs on the
leader with the engine's own sample query and source selection, so a browser's stale copy can only
cause a refusal, never a silent move.

The mechanism is the `system:status` socket event. Its `sensorStale` flag, or any of its
`quietSensors`, raises the banner. The last status is cached and replayed to a connecting browser so
the banner never waits for the next tick. See [Realtime](Infrastructure/Realtime.md).
`GET /api/health` reports the same condition for anything that is not a browser.

### Layer 2 — node side, dead-man

Each node enforces its own timeout locally, with no server involvement, so it works when the brain
is gone entirely. It belongs in the MQTT contract as a **required node behaviour**, not a
convention — a Pi sidecar and an ESP32 must both implement it. Safe state is per device class:

| Device class  | On loss of commands              | Why                                                                                  |
| ------------- | -------------------------------- | ------------------------------------------------------------------------------------ |
| CO2 generator | long hold at night, short by day | It is _also_ the night heater                                                        |
| Exhaust fan   | OFF                              | Benign either way; off is the quiet default                                          |
| Lights        | brief hold, then OFF             | A blip shouldn't kill a heat-contributing light, but nothing runs unattended forever |

The burner wears two hats. By day it is enrichment and failing it off costs nothing; by night it is
the heat source and failing it off on a cold night is how plants die. The dead-man cannot tell which
mode it is in without the brain that just died — but it _can_ read a clock, so it applies the same
night window locally and holds longer at night before dropping the line.

**One time per node, set from the web app.** A Linux node on the leader's settings runs the dead-man
its last accepted configuration carried, or the agent's default of 30 s when it carried none. The
node's page calls it the hold time. It bounds one thing only: how long lines stay as they were with
nobody in control. So it has a ceiling, 15 minutes, past which a load left on is unattended rather
than riding out an outage, and a floor of the agent's default, under which a server restart would
switch loads. The sample interval is when the agent looks, so the lines move up to one interval after the
time is up.

- **The page shows only what the node reports it runs.** The time chosen, the time sent and the time in
  force are told apart, and the first two are never shown as the third.
- **An agent before contract 1.7 is never sent one.** It would ignore the field, answer `accepted`
  and still act after 30 s. The leader refuses to save one for such a node
  (`409`), and leaves out one saved before a rollback, and the page says 30 s is what the node will do.
- **A rolled-back agent runs its default.** The saved settings keep the dead-man under a name an older
  agent does not read, so it runs the 30 s the page then shows, never a time it does not report.

The server's own `offline` status does **not** trip it early. Every deploy restarts the server, and
failing safe on each one cycled the heaters and left a divergence in the morning report. A node
logs the server going offline and holds its lines; if the server does not come back, the dead-man
fails them safe on its own schedule.

**Open question:** how long is that night hold? Long enough to ride out a restart or a WiFi blip,
short enough that a dead controller doesn't leave it burning until morning. It gets much easier to
answer if independent backup heat exists — see [Roadmap](Roadmap.md).

### Layer 3 — bounded run-time on the burner

- **No CO2 concentration ceiling.** The 4-burner generator cannot over-enrich this greenhouse: it
  leaks enough that CO2 has never exceeded ~2500 ppm and rarely passes 2000 (the 8-hour
  occupational limit is 5000). More importantly the night rule deliberately ignores CO2, so a
  concentration cutoff would fight it and shut the heat off on a cold night. High CO2 at night is
  expected and fine.
- **No duty-cycle cap.** A long continuous burn on a cold night is legitimate behaviour, not a fault.
- **A no-progress check instead.** If the burner has run continuously for a long window and the
  temperature has not risen at all, something is wrong — stale sensor, burner not lighting, door
  left open. Alarm and surface it; do not silently cut the heat. Not built yet: #294.
- **A stuck-on check beside it.** A relay whose contact welds closed looks, to every part of the
  system, exactly like a burner that switched off as commanded: the agent drives the line, reports
  `gpio/state` off, and the leader records it. So the leader watches the zone after every off
  command. Once all of a zone's `co2_generator` devices are off, it waits for what the burner left
  in flight to reach the air, then looks for a steady rise across a window: CO2 by day, temperature
  by night, when CO2 climbs from the plants alone. A rise that holds raises a problem in
  `/api/health`, naming the role, and a banner on every page. It clears only when a measured rise
  stops, the burner is turned on again or a new off command arrives; a stretch with nothing to
  judge, such as a missing CO2 reading, stale sensors, other heat running or the day ending, keeps
  it raised until the next whole window can be measured. A stuck relay shows itself within minutes of its off command, so a
  rise may first raise the problem only within a watch after it (10 min for CO2, 20 min for
  temperature); once raised, the problem stays for as long as the rise does. A night rise while
  the zone's lights, heater or heat tape run, or just after one is turned off, is not watched, since
  they warm the zone too. The check alarms only: it commands nothing, retains nothing and
  changes no decision, because the only remedy for a welded contact is a person at the burner.

  | Watching    | Waits after the off command | Over a window of | Needs a rise of | First raised within |
  | ----------- | --------------------------- | ---------------- | --------------- | ------------------- |
  | CO2, by day | 2 min                       | 1 min            | 25 ppm          | 10 min              |
  | Temperature | 3 min                       | 10 min           | 0.3 °C          | 20 min              |

  The CO2 wait covers the steep part of the overshoot. The greenhouse peaks 2-3 min after the
  command, so by 2 min what is left of the rise is slowing toward nothing: in the greenhouse model,
  the longest burn adds about 10 ppm in the minute after, where a stuck burner still nets some
  +45 ppm/min past its cut-off. A rise must also hold through both halves of the window and never
  fall below where the window started, so one high reading cannot raise it. Once raised, it clears
  only when a whole window's trend, fitted across all its samples, rises less than half that
  minimum, so a few ppm of sensor noise cannot drop the alarm while the burner still burns. The
  figures are in `RISE_THRESHOLDS` in `apps/server/src/app/rules/stuck-on-check.ts`.

The residual combustion concern is **CO from incomplete combustion**, not CO2 — a different gas with
a limit three orders of magnitude lower. A CO alarm in the greenhouse is cheap and independent of
all of this. Worth having; nothing in this repo can enforce it.

## Single ownership of the GPIO chip

Four layers, because a second writer on one line is the failure that produces impossible states:

1. **systemd is the only supervisor** — `Restart=on-failure` with a start limit, never the old
   unlimited `Restart=always`.

   ⚠ `StartLimitIntervalSec` and `StartLimitBurst` belong in **`[Unit]`**, not `[Service]`. Under
   `[Service]` systemd logs `Unknown key` and silently falls back to the 10 s default — the unit
   shipped that way and the limit was never in effect. `systemd-analyze verify` catches it;
   `systemctl show -p StartLimitIntervalUSec` confirms what is actually applied.

2. An advisory **`flock` on `/run/tempestas/agent-<node>.lock`** taken before the backends are built
   and therefore before the chip is opened. Per node id, because that is the thing two agents
   actually collide over.

   It does **not** cover the bench tool: `tools/relay-check.py` takes no lock. That is deliberate —
   layer 3 below refuses it at the kernel, which is a stronger guarantee than an advisory lock two
   programs have to agree to honour, and the tool prints the refusal plainly. Verified against the
   live service.

3. **The kernel** — `gpio_claim_output` on a claimed line returns `GPIO busy`. This is the layer
   that actually enforces it, and it is the one that cannot be bypassed.
4. A **startup preflight** that refuses to start if any managed line is held by another consumer,
   naming it. Note what this layer is and is not: `gpio_get_line_info` reports another **userspace**
   holder (measured — a second process shows `user='lg'`), and reports **nothing** for a line owned
   by a kernel driver — BCM 2 and 3 are the live I²C bus and still read as free. So the preflight
   buys a better error message, not the guarantee; layer 3 is the guarantee.

And a hard rule for the Python venv: **never install `RPi.GPIO`, `rpi-lgpio` or `gpiozero`.**
`rpi-lgpio` shims the RPi.GPIO API onto lgpio via a _different_ handle and will fight ours for the
same lines — exactly the live defect in the old `device_health_check.py`, which still imports
`RPi.GPIO` with no `setmode` and was missed by the lgpio migration. Making it impossible beats
remembering.

## Level-triggered, not edge-triggered

The rules engine drives each rules-enabled device toward its decision every 10 s, against a row that
every `gpio/state` corrects, rather than sending one-shot toggles. A failed command is tried again
on the next tick, and a line a node changed on its own is decided again from its report. This is
what eliminates both the old system's 43k loopback POSTs a day _and_ its silent DB↔hardware
divergence. The heartbeat carries no pin state, and a device the rules do not own is never driven
again; [MQTT Contract](Infrastructure/MQTT%20Contract.md#level-triggered-not-edge-triggered) has the
detail.

Guard rail: only one controller may hold the heartbeat. Starting the Mac's NestJS must stop the
Pi's, or bump the controller `epoch` to take over cleanly. Bake that handover into one script so it
cannot be half-done.

## Authentication is an interlock, not security

LAN-only on a home network. No accounts, no JWT — disproportionate, and the kind of thing that
locks you out of your own greenhouse at 2 a.m. In priority order:

1. **Secure Mosquitto first.** ✅ **Done (2026-09-09).** This is the real attack surface: an MQTT
   write goes straight to a GPIO pin and a propane burner, bypassing any HTTP control. Everything
   below matters less than this line.

   The posture, in [../apps/broker/mosquitto/](../apps/broker/mosquitto/): `allow_anonymous false`,
   a listener bound by **interface** (`bind_interface wlan0`, not a hardcoded address — this machine is
   on DHCP and a lease change would otherwise stop the broker), an explicit loopback listener
   alongside it, and one identity per machine or role, each scoped by ACL.

   ⚠ **The Mosquitto 2.x trap:** shipping no `listener` directive gives you a local-only listener
   that also **allows anonymous connections**. Adding a listener to reach the LAN silently inherits
   that. `allow_anonymous false` has to land in the same change, not afterwards.

   | Identity             | May publish                                  | May read                                              | Why                                                                           |
   | -------------------- | -------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------- |
   | `tempestas-server`   | commands, heartbeat, updates, its own status | every node's telemetry                                | The only legitimate publisher of a command                                    |
   | `elantris`           | **only its own** subtree, never a command    | its own commands, server/status, server/hello-request | A node that could command itself makes the controller's ownership meaningless |
   | `patji`              | the same, for its own subtree                | the same                                              | The pumphouse node, whose relays fail on                                      |
   | `braize`             | the same, for its own subtree                | the same                                              | The crawlspace Pico; its password is in plain text on the board               |
   | `tempestas-observer` | **nothing**                                  | the whole tree                                        | The node credential cannot read its own samples, so a logger cannot borrow it |

   A controller set up as a new system by the server package keeps these identities in Mosquitto's
   dynamic security plugin instead, made by
   [its postinst](../apps/server/packaging/postinst), which must stay in step with this table.
   `tempestas-server` holds the role `tempestas-leader-server`, which also reads every node
   topic, commands included, so it sees one published by anyone else. It is the only role that may
   publish `config`, which claims pins; see [Who may claim a pin](#who-may-claim-a-pin). Each node holds its own
   `tempestas-node-<node>` role, naming only its own topics, as the per-node blocks in
   `tempestas.acl` do, because Mosquitto 2.0's roles do not expand `%u`. A follower's server logs in
   as `<host>-server` with the role `tempestas-follower-server`, made on the leader by hand as
   [Packages](Infrastructure/Packages.md) says or by the
   [broker-login helper](#the-broker-login-helper). That role reads the whole tree and publishes
   **only** the hello request, so promoting a follower takes a credential change as well as config.
   A packaged controller does not know its interface's name, so its listener is on every interface,
   with `allow_anonymous false` still ahead of it.

   Authentication says who a client is; only the ACL says whose relays it may command. Both halves
   were verified against the live broker with QoS-1 publishes, since **a denied QoS-0 publish is
   silent** and looks exactly like success — check for `PUBACK RC:135`, do not infer from no error.

2. **No WAN port-forward.** If remote access is wanted, Tailscale/WireGuard — not authentication.
   The one way in from the internet is the hub's, which only ever looks; see
   [The hub's way in from the internet](#the-hubs-way-in-from-the-internet).
3. **One shared token on mutating verbs only** (`X-Tempestas-Token` on POST/PUT/PATCH/DELETE
   including `/on`, `/off`, `/force-on`). GETs stay open so a phone dashboard is frictionless. The
   realistic threat is not an attacker; it is a guest device or a stale browser tab turning on a
   CO2 generator.
4. **Keep the global throttler.** It protects against a runaway client loop, which is the failure
   that actually happens on a home LAN.

## The broker-login helper

A machine that joins needs its own broker login, made by the leader while it runs. The broker's admin
login can make any login with any role, so it stays root's alone, in
`/etc/tempestas/broker-admin.options`, `0600 root`. **The server never holds it.** It asks a narrow
root helper instead, the same shape as the upgrade unit: a request file in a folder only the
`tempestas` user and root can write, a path unit, and a oneshot service. How it runs is in
[Packages](Infrastructure/Packages.md#making-a-machines-login-while-the-leader-runs).

The helper does exactly three things, for one named machine: make a login, replace its password, or
remove it, as a node's login with the machine's own `tempestas-node-<name>` role, or as a follower
server's `<name>-server` login with the shared, read-only `tempestas-follower-server` role.

It refuses, and changes nothing in the broker, when:

- **the kind is anything but `node` or `follower`**, so no request can ask for the leader server's
  role, the admin role or any other;
- **the machine's name is not lower-case letters, digits and `-`**, at most 63 characters, or **is or
  begins with `tempestas`**, which covers `tempestas-admin`, `tempestas-server` and a follower
  `tempestas` whose login would be `tempestas-server`, or **ends in `-server`**, which a follower's
  login uses;
- **the login is this controller's own**: its agent's or its server's, which only its install changes;
- **make finds the login already there**, unless the request is to replace it, and **replace or
  remove finds none**;
- **the login holds any role or group but its kind's**, so a login made by hand with more rights
  is never handed to the server;
- **the role holds any permission but its kind's**, so a role widened by hand never reaches a new
  login, though one an older release made with fewer is filled in, or **a node's role is held by
  any other client or group**, so it is never shared or deleted from under them;
- **the controller does not lead on its own broker**, or that broker was set up by hand;
- **the request is not one plain file of one printable line** in the expected form, at most 256
  bytes. It is moved out of the `tempestas` user's folder before it is read, so it cannot be
  swapped as the helper reads it.

**A make that fails part-way deletes the login and role it made**, whether the broker refused a
step, a step failed, or the unit's timeout stopped it, so it changes nothing, as a refusal does, and
the server can ask again.

**A new password reaches the server once.** The helper writes it to a file of its own, readable by
the `tempestas` user alone, and the server deletes it as soon as it has read it. It is given to
`mosquitto_ctrl` on standard input, never on a command line, and neither the status file nor any
log line carries it. The bench's `leak-check` looks for every password it was handed in the
journal and `/var/log` after a run.

## Join codes

[Add hardware](Web%20App.md#adding-a-machine) makes a one-time code on the leader, and a new machine exchanges
it at `POST /api/machines/join` for its own broker login. A stranger who got a login could publish as
that machine, so:

- **Only the leader makes or exchanges a code**, and the hub passes neither request. There is no
  write token yet, so on the LAN anyone who can open the dashboard can add a machine, as they can admit
  a node.
- **A code is 60 bits from a cryptographic source**, works once, for the one machine named when it was
  made, and for 15 minutes. `TEMPESTAS_JOIN_CODE_LIFETIME_SECONDS` can shorten that for a test,
  never lengthen it.
- **It is claimed by one conditional update**, so two exchanges at once give one login. An
  exchange that fails before a login is made lets the same code be tried again until it expires.
- **Unknown, used, cancelled and expired codes get one answer**, `403 JOIN_CODE_REFUSED`, and an
  address gets ten exchanges a minute before `429`, so guessing learns nothing. The
  [older join address](Infrastructure/Nodes.md#the-older-join-address) shares that count.
- **The login is made at the exchange, never when the code is made.** An unused, expired or
  cancelled code leaves the broker as it was. Cancelling a machine that used its code but never said
  hello removes its login.
- **A login no machine connects with is removed.** A machine has 15 minutes from using its code to say
  hello; then the leader removes the login and the machine needs a new code. The leader looks again
  after a restart, and first gives every machine 90 s to say hello.
  `TEMPESTAS_UNUSED_LOGIN_LIFETIME_SECONDS` can shorten the 15 minutes for a test, never lengthen
  them.
- **An exchange takes over a login left under a name no node holds**, such as one whose pending
  node was deleted: its password is replaced, so whoever held the old one is disconnected. From
  then on the login is the added machine's. If the helper took the request and never said how it went,
  or the server restarted meanwhile, the login under that name is replaced at the next try, and
  removed on cancel or at expiry, even if it was there before.
- **The login of a name a node holds is replaced only when the owner confirmed it**, as for a machine
  whose card was reflashed. Without that, the name is refused with `409 MACHINE_NAME_TAKEN`. With it,
  nothing happens to the node until the code is used. Then one call to the helper replaces that one
  login, which disconnects the old machine before the new one has a password, so the two are never both
  let in; no other machine's login is touched. The new machine says the old one is offline and
  clears the relay levels it last reported, since a machine cut off this way leaves no last word.
  **The leader's own node can never be replaced** (`409 LEADERS_OWN_MACHINE`), and the helper refuses
  the system's own logins too.
- **The code is shown once and the password is handed out once.** The database keeps the code's
  SHA-256 digest, until it is used; the password is kept nowhere on the leader. Neither is in a log
  line, a socket event or any `GET`, all of which a hub viewer could otherwise read.
- **Only a machine whose code was exchanged is admitted at its first hello**, with no zone. Any other
  new node still arrives pending, and an existing node's status never changes, but for a node the
  added machine replaces: its next hello admits it, unless it is disabled, which it then stays.
- **Joining moves no relay.** It claims no line, creates no device and sends no configuration. A
  machine that replaces a node keeps the node's zone, devices, readings and calibration on the
  leader, and holds none of its lines until a person sends the configuration.

[../tools/check-join-code.sh](../tools/check-join-code.sh) shows all of this by direct calls, and
[../tools/check-server-deb.sh](../tools/check-server-deb.sh) shows it with the real helper and
Mosquitto. [../tools/check-join-command.sh](../tools/check-join-command.sh) shows it from the new
machine's side, with a leader installed from the packages.

**What the join command does to a machine**, in [this order](Infrastructure/Packages.md#joining-with-one-command):

- **It changes nothing on a machine that leads, that has an `agent.toml`, or that already runs with a
  leader's configuration.** Taking such a machine over would leave two leaders, or relays nobody
  supervises.
- **It trusts the release key only when it is the one the script names**, and installs only what
  that key signed. A key already on the machine that differs stops it.
- **The code is spent last**, once the agent is installed and its settings file can be written, so
  a failure before that costs nothing but pasting the command again.
- **The machine writes only `agent.env`**, mode 0600 and root's, in one rename. The password is
  never an argument, printed or logged. The code is an argument of the one line a person pastes, so
  it stays in the shell's history and in `sudo`'s log. While the command runs, any user of that
  machine can also read it in the process list. It works until the exchange at the end spends it, or
  it expires.

⚠ **The code and the broker password cross the LAN in clear**, the code in the join command's
request and the password in its answer, as every MQTT login on the plain listener already does.
Someone watching the LAN could take either. That is the posture of
[Authentication is an interlock](#authentication-is-an-interlock-not-security): a home LAN, not
security against someone already on it.

⚠ **The join command itself comes over the same plain HTTP as the release key it checks.** So the
check catches a wrong or damaged key, not someone who can change both on the way. After that, what
a machine installs is protected by the signed apt index. On a LAN you do not trust, install the
[keyring package by hand](Infrastructure/Packages.md#installing-it-on-a-machine) first: the command
then stops if its key is not that one.

## The hub's way in from the internet

`https://<site>.tempestas.app` is the system's first route from the internet. It runs from Caddy
on the hub's host to the hub's proxy, and from there over the tailnet to port 7000 on the site's
leader. **The leader has no login of its own**: it answers any request that reaches port 7000.
Until leaders check roles themselves, the hub's rule is the only barrier on this path, so it is
written as one small function, [viewer-rule.ts](../apps/hub/src/app/proxy/viewer-rule.ts), with
its own spec, and the proxy calls it before it opens any connection to the leader.

**What a viewer may do**, and nothing more:

| Request                                             | Why                                                                       |
| --------------------------------------------------- | ------------------------------------------------------------------------- |
| `GET` and `HEAD` with no body, anywhere             | The dashboard and every API read. No leader route changes anything on GET |
| A WebSocket upgrade, `GET` at exactly `/socket.io/` | The live readings. The realtime gateway handles no incoming messages      |
| A polling `POST` at exactly `/socket.io/`           | The same socket when the upgrade is blocked                               |

**Everything else gets 403 `VIEWER_READ_ONLY` from the hub, and the leader never hears of it:**
`POST`, `PUT`, `PATCH`, `DELETE`, `OPTIONS` or any other method, a `POST` or an upgrade at any
other path (`/socket.io` without its slash, `/socket.io/x`, `/socket.io/../api/…`), an
absolute request target, and a `GET`, `HEAD` or upgrade that carries a body, by
`Transfer-Encoding` or a `Content-Length` other than 0, since bytes in it could reach the leader
as a request of their own. Only the polling `POST` is ever sent on with a body, framed by its own
length or as chunked; every other request reaches the leader with none. The rule runs before the
session is even read, so a refused change costs the hub no database query. The leader also never
sees the hub's cookie, an `Authorization` header or a method-override header, and nothing the
leader answers can set a cookie on the site.

**Who gets through**, checked again on every request, with nothing cached past it:

- **A live viewer grant for that person on that one site**, and a live hub session. The owner
  has no bypass: they open a site only through a viewer grant of their own.
- **A ticket carries the person from the hub to the site.** It is single-use, lives 30 seconds,
  names one site and one hub session, and is redeemed at `/.hub/enter` with the grant row locked
  `FOR SHARE` in the same transaction, so a revoke at that moment either waits for it or wins. A
  ticket that is expired, reused, for another site, unknown, or whose grant or session has gone is
  refused, and the person lands on the hub's "This link no longer works" page.
- **The site's cookie is host-only on that subdomain**: `__Host-hub_site`, `Secure`, `HttpOnly`,
  `SameSite=Lax`, with no `Domain`. It is signed and names its site, so one copied to another
  site's subdomain is refused there too. It lasts 12 hours at most, and no longer than the hub
  session it rides on.
- **Ending access closes what is open.** A revoke, the owner ending a session, or signing out
  closes that person's WebSockets and in-flight polls on that site at once. A sweep every 30
  seconds closes anything whose access has lapsed by other means, such as the cookie's expiry.
- **Removing a site ends everyone's access to it.** `remove-site` deletes the site, its grants and
  its unused tickets in one transaction, and from then on the hub passes no new request to that
  site's leader: its address answers 404 to any cookie or ticket. The command runs in its own
  process, so a dashboard already open there is closed by the 30-second sweep, not at once.
  Entering the same name again gives nobody their old access back.
- **The hub's context path never reaches the leader, and names only what the person may see.**
  `GET /.hub/context` on a site's subdomain is answered by the hub itself, after the same live
  viewer check as every other request there, so signed out, revoked or with another site's cookie
  it gets 403 `SITE_ACCESS_DENIED`. Its answer names the site, the hub's sites page, and only the
  other sites the person holds a live grant on, read afresh, and is sent `no-store`. Every other
  `/.hub/` path gets 404. The hub only looks at the leader's pages and never rewrites them: the
  dashboard asks for the context itself, and takes any answer but the hub's JSON as no hub.
- **No code path grants or proxies `operator`.** `HUB_SITE_ROLES` is `['viewer']`, and the
  database, the API and the grants service each refuse any other role.

**The tailnet keeps the hub to one port on each leader.** The hub's host joins as `tag:hub`, and
the policy in [Hub](Infrastructure/Hub.md#the-tailnet) grants `tag:hub` only `tcp:7000` on the
leader of each site it serves: not the broker on 1883, not SSH, not Postgres, not the apt mirror.
Nothing may reach `tag:hub`. The policy's own tests refuse to save a change that breaks either half.
The policy is changed by hand: after `remove-site`, the retired leader's grant stays until the
owner [takes it out](Infrastructure/Hub.md#taking-a-site-out-of-the-policy), and its `:7000` moves
to the test's `deny`. Until then only the hub's own code keeps it from that leader.

**The hub's own health read only looks, and carries nobody.** Every few minutes, when its owner
presses Check again, and before it takes an upgrade, the hub asks each leader `GET /api/health` on
its own account, to show the site's version and to judge whether an upgrade would lock it out. It
asks once more when an answer is lost. Only the owner can press Check again, from the hub's own
pages: a press during a round of reads joins it, and once a press has started a check, no other
press starts one until three seconds after it ends. The request carries only `Host` and `Accept`: no
person's cookie, no `Authorization`, no role or person header, no body. It is the only request the
hub makes of a site's leader that no viewer asked for, and nothing in it can start an upgrade, a
Sync now or any other change. An answer the hub cannot read as a health report counts as not
reaching the site. Proven by
[site-health.service.spec.ts](../apps/hub/src/app/sites/site-health.service.spec.ts) and
[hub.api.postgres.ts](../apps/hub/src/app/hub.api.postgres.ts), against the fake leader's request
log.

⚠ **Adding a handler for an incoming socket message to the leader's realtime gateway opens a
write path through the hub.** The viewer rule lets the socket through because the gateway only
sends. A `@SubscribeMessage` handler there must wait for leader-side roles, or the rule must stop
passing `/socket.io/` first.

Proven by [viewer-rule.spec.ts](../apps/hub/src/app/proxy/viewer-rule.spec.ts),
[site-proxy.spec.ts](../apps/hub/src/app/proxy/site-proxy.spec.ts), with a fake leader that
logs every request it receives,
[hub.api.postgres.ts](../apps/hub/src/app/hub.api.postgres.ts), which runs the whole path against
real Postgres and removes a site from an application of its own, as the shell command is,
[site-connections.service.spec.ts](../apps/hub/src/app/proxy/site-connections.service.spec.ts) for
the sweep, [site-access.service.spec.ts](../apps/hub/src/app/proxy/site-access.service.spec.ts)
for the context's sites, the [hand-off](../apps/hub/src/app/sites/site-hand-off.service.spec.ts) and
[grants](../apps/hub/src/app/sites/grants.service.spec.ts) specs, and
[run-locally.sh](../deploy/hub/run-locally.sh), which runs the release's own images and
Caddyfile, checks the leader's log for the refused change, and removes a site.

### An upgrade asked for by the hub

The hub's owner can upgrade it from [its System page](Infrastructure/Hub.md#the-system-page). On
tempestas.app that reaches no greenhouse. On a controller that also runs a hub, the release moves
every tempestas package there, so the server and this machine's agent restart, and relays go to their
fail-safe levels as for any upgrade. The hub gains no way to switch anything:

- **The controller's guard holds.** The hub reads `GET /api/devices` from the controller on its own
  machine, at `127.0.0.1`, and refuses while a `lights` device is on. A controller that is installed
  but does not answer refuses too, since a light might be on. It sends that controller nothing else.
- **It leaves a request, and starts nothing.** Its user may write the request folders of the upgrade
  unit and the mirror and nothing else of theirs. The folders are sticky, so it cannot replace or
  remove a request the server left. The unit takes only a whole release from the hub's user, never
  one package, and the hub's package leaves the folder of an older unit, which has no such rule,
  shut to it. Its own refusals are unchanged: it takes no server back to an older version.
- **It asks for no release that would lock a site out**, checked by a read of every site that begins
  after the press, never one from before it. A request nobody takes within 90 seconds is taken back,
  so none installs later on an old check.

Proven by [machine-upgrade-path.spec.ts](../apps/hub/src/app/system/machine-upgrade-path.spec.ts),
[upgrade-guard.spec.ts](../apps/hub/src/app/system/upgrade-guard.spec.ts) and
[hub.api.postgres.ts](../apps/hub/src/app/hub.api.postgres.ts), and on a machine under systemd by
[check-hub-deb.sh](../tools/check-hub-deb.sh), beside a running server, and
[check-upgrade-deb.sh](../tools/check-upgrade-deb.sh).

## Only production reaches real equipment

Every Tempestas site runs as a named **environment**: a server, a broker, a database and nodes.
`production` is the real one, and the only name that may touch real equipment. Any other name is a
**virtual environment**, running on the simulator: `staging` for a clone of production,
`layout-trial` for rearranging, `pr-214` for one PR, `model-<site>` for another site. The sandbox
([../tools/sandbox/README.md](../tools/sandbox/README.md)) brings one up on a laptop, named
`sandbox` unless told otherwise. A virtual environment runs the real server, the real agents and
the production ACL, which is what makes it worth trusting, and also why one wrong setting could
point its rules at a real burner. So the separation is built in layers, each of which fails closed
on its own:

1. **Every process knows its name.** `TEMPESTAS_ENVIRONMENT` holds it: lowercase letters, digits
   and hyphens, starting with a letter, at most 32 characters. Unset means `production`, so every
   machine configured before environments existed is unchanged. The server, the Linux agent
   (`TEMPESTAS_ENVIRONMENT` or `environment` in `agent.toml`) and the MicroPython agent
   (`ENVIRONMENT` in `settings.py`) all read it. The server and the Linux agent refuse an invalid
   name at startup rather than guess. Real or virtual is decided from the name alone, with no
   second flag that could disagree with it, so a real machine misnamed `prod` is virtual and fails
   safe: its server refuses its broker and its agent refuses its GPIO.
2. **A virtual server starts only on its own broker.** Before its real connection, a virtual
   server opens a separate probe with **no will and no publish**, subscribes to the retained
   `tempestas/v1/broker/environment` marker, and exits unless the marker names **its own**
   environment within 5 s. A `staging` server refuses a `layout-trial` broker as well as
   production's. Only a virtual environment's broker carries a marker: the sandbox appends
   [../tools/sandbox/conf/virtual-environment.acl](../tools/sandbox/conf/virtual-environment.acl)
   to the production ACL, and the production ACL lets no identity write the topic, so it cannot be
   forged onto a real broker. `tempestas-observer` may read it, and on a packaged system so may
   `tempestas-follower-server`, so on a real broker the probe is refused either by its subscription
   or by the timeout; `production-acl.spec.ts` fails if `tempestas.acl` ever grants a write that
   covers the marker. The probe carries no will because a virtual server's will on a real broker
   would tell every real node the server is gone. The check runs once, at startup; a reconnect goes
   back to the same `MQTT_URL` without repeating it. A production server makes no such check, so
   production starts exactly as before.
3. **A server refuses a node from another environment.** Since contract 1.4 every `hello` names
   its `environment`; an absent one is `production`, as every older agent is. A server that hears
   a hello naming any environment but its own logs it at ERROR and refuses the node whole from
   that hello on: no registration, no heartbeat, no command or update
   (`NODE_FROM_ANOTHER_ENVIRONMENT`), and **none of its readings**, because a simulated cold snap
   would otherwise switch a real heater. What the node said before is forgotten too: it is reported
   offline and its pins become unknown, never left at their last level. It is taken back only by a
   hello naming the server's own environment that the server accepts. Before a node's first hello
   since the server started, its readings are ingested by either kind of server, and neither kind
   sends it a command: a `gpio/set`, an update or a configuration is refused with
   `NODE_AWAITING_HELLO`, never queued, until an accepted hello names the server's environment (a
   hello with no `environment` names production). The leader's `online` draws a hello from every
   node within seconds of a start or reconnect, so the rules engine's next evaluation, or the
   operator's next click, goes through once that hello arrives. If it never does (the `online`
   publish failed, or the node's hello never left it), the node is heartbeated but not commanded:
   its relays hold their last level, and even the rules engine turning a heater **off** is refused.
   So a leader that has known a node for 60 s without its hello announces `online`
   again, once per node per broker connect, with a warning naming the node. A node still silent
   after that, which a stale retained status also looks like, keeps logging `NODE_AWAITING_HELLO`
   on every refused command; the remedy is to restart its agent, or the server. Holding its relays
   is the lesser harm: the alternative is commanding a node whose environment was never confirmed,
   or failing every real node safe. A hello once since start is enough: a node says hello again
   on each of its own reconnects, and one that moves to another environment is refused by that
   hello. A virtual server sends such a node no heartbeat either, so a real agent pointed at a
   virtual broker is never bound. **A production server keeps heartbeating every node it knows**,
   from its retained status or state, hello or not: heartbeats are what keep real nodes out of
   failsafe, so holding them back for a hello that was lost (the server's `online` publish
   failing, say) would fail every real node safe. A heartbeat feeds a node's dead-man and drives
   no pin.
4. **A virtual agent drives no hardware.** A Linux agent in a virtual environment refuses to start
   with GPIO lines and no `world.url`, or with an `scd4x` or `ds18b20` sensor, unless run
   `--simulated`. The one agent named `production` off a real host is `tools/probe-bench.sh`'s,
   which needs that name to read its fake 1-Wire folder; it has no GPIO lines and a throwaway
   broker on `127.0.0.1`, so it reaches nothing real. Every pin and probe on a MicroPython board is real, so a board whose `ENVIRONMENT`
   is anything but `production`, valid or not, answers every `gpio/set` with a failed
   `gpio/result` naming the reason, drives nothing, and publishes no readings. The same code under
   the MicroPython Unix port, wired to the world by stand-in modules that are never deployed, drives
   and reads only outside `production`: its stand-in `machine` says so with a name no firmware has,
   and a world-wired node named `production` refuses as a real board named otherwise does. See
   [MicroPython Agent](Infrastructure/MicroPython%20Agent.md#in-a-virtual-environment).
5. **A virtual environment's credentials are never real ones.** `up.sh` generates a fresh password
   for every identity on every run, prefixed with the environment's name, and keeps it in
   `tools/sandbox/run/<name>/credentials/` (git-ignored, 0600). A copied sandbox config cannot
   authenticate against a real broker, a real one cannot against the sandbox's, and one virtual
   environment's cannot against another's running beside it.
6. **A virtual environment says which it is.** Every page of its web app carries a permanent
   magenta banner naming it, "Virtual environment: staging · no real equipment", and every tab
   title starts with the name, `staging · `. Production shows no banner. The browser learns the
   name from the server over the socket; `GET /api/health` reports it too. See
   [Web App](Web%20App.md#the-virtual-environment-banner).
7. **A virtual clock never reaches production.** A virtual environment runs on its world's clock,
   so it can start at 2 am or the eve of a DST change and jump forward. `TEMPESTAS_CLOCK_URL` (the
   world's base URL; `clock.url` in `agent.toml` too) makes a server or Linux agent follow it. A
   server or agent whose environment is `production`, set or unset, **refuses to start** with that
   setting, before it ever reads the world, because command lifetimes, heartbeat timeouts and stale
   windows are judged by that clock. Refusing rather than ignoring matches an invalid name: a real
   machine carrying a sandbox's setting is misconfigured and should say so at its deploy. A virtual
   server or agent that cannot read the world's clock at startup refuses to start too, rather than
   run on the host's time beside processes that follow the world. Once started, each polls the
   world's `GET /clock` every 5 s, carries on from its last reading while the world is away, and
   never lets its time run backwards; the world refuses a backward jump for the same reason. See
   [the sandbox's clock](../tools/sandbox/README.md#one-clock-for-the-whole-environment).
8. **A copy of a real site is still virtual.** A virtual environment built from a
   [site snapshot](Infrastructure/Site%20Snapshots.md#loading-one-into-a-virtual-environment) has
   the site's node slugs, pins and devices, but no environment of the site's: a snapshot carries
   none. The loader refuses unless `TEMPESTAS_ENVIRONMENT` names a virtual environment, and the
   agent configs written from it refuse `production`, so every hello still names the virtual
   environment and every agent reads the world. A node the production ACL does not name gets a
   copy of a production node's block in the virtual broker's ACL only.
9. **Only a virtual environment replays a recording.** A replay's readings are recorded, so they
   do not answer its relays, and its pages say so. A server refuses to start with
   `TEMPESTAS_REPLAY=1` when its environment is `production`, so a real controller never presents a
   real reading as a recording.

`tools/lib/fake-stack.sh`, behind the PR screenshots and the e2e stack, is **not** a virtual
environment. It runs the fake driver, so it has no broker or relay to protect, and screenshots of it
should look like production. Set `TEMPESTAS_ENVIRONMENT=staging` (or any other name) in its
environment to see the banner on purpose.

## The transition interaction

Until elantris [joins taldain's system](Rebuilding%20the%20greenhouse.md), two tempestas systems share
the greenhouse's air: elantris's has the burner, and taldain's has the lines for the exhaust fan and
the lights. They run on separate buses, neither knows the other exists, and no rule in one can see a
device in the other.

As of 2026-12-28 nothing can interact: the burner's rules are off on elantris, and no load is
connected to taldain. **Reconnect none until its line is claimed with a chosen cut-off level and its
[boot-window levels](#the-boot-window-hazard) are applied.**

If the fan ran on taldain's thresholds while elantris ran the burner, it would be a **waste-and-control
problem, not a safety one**: burner on while the vent is open means gas burned straight out the vent
and a setpoint never reached. Annoying and expensive rather than dangerous, since the greenhouse's
leakiness is what keeps concentrations low in the first place. It matters more at night, when the fan would be fighting the heat — though in practice the thresholds
barely overlap (fan at 30 °C, night heat below 3 °C).

## Pitfalls

- **The OOM killer is a safety hazard on this machine.** It can take out the burner controller. Set
  `OOMScoreAdjust=-900` and `MemoryMin=64M` on the sidecar unit, `-500` on Postgres and Mosquitto —
  and never run an Angular dev server or a production build on the Pi.
- **`LOGLEVEL=DEBUG` must not be permanently settable.** Expose it as a command with a mandatory
  duration that auto-reverts. The old system's 5.4 GB debug log is what a permanently settable flag
  produces.
- **A hardware watchdog is on** (`/dev/watchdog` is present) so a kernel hang reboots into the
  firmware's safe GPIO defaults — which is only safe once mitigation 1 above is in place.

## When to update this file

- A new failure mode is discovered, or a mitigation is actually implemented (move it out of
  "not yet mitigated")
- The dead-man timings are decided
- A device's polarity or pin assignment changes
- What a follower's server refuses, or an endpoint it exempts, changes
- The auth posture changes, or the system stops being LAN-only
- A way into a virtual environment, or out of one, is added or closed
- What a node refuses in a configuration from the leader changes, what its board helper may write to
  the boot file, or when it may reboot
- What a hub viewer may send to a leader, who the hub lets through, or what the hub may reach on
  the tailnet changes
