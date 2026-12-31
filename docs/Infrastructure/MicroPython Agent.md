# MicroPython Agent

## What it is

`apps/agent-micropython` — the MicroPython agent, for a microcontroller with Wi-Fi. It runs on a
Raspberry Pi Pico W today, and another board is a file in `device/boards/`, not a fork. It speaks
the same MQTT contract as the [Linux Agent](Linux%20Agent.md), so the server cannot tell the two
apart beyond `kind` and `capabilities`. It is for a place that only needs a probe and a couple of
relays, where a Pi would need an SD card, an OS and updates.

The first one is `braize`, the crawlspace node: one DS18B20, a heater and a heat tape, both wired
so a dead node leaves them **on**, the same as patji in the [Pumphouse](../Pumphouse.md).

> [!note] Status
> Bench-tested on braize (2026-11-20) against a throwaway broker, relays unloaded, MicroPython
> 1.21.0: announce, samples, both relays with readback, every refusal, a retained replay after
> reconnect, server-offline failsafe, the dead-man tripping at 600 s and clearing, a watchdog
> reboot, a broker restart, and a Wi-Fi drop with a new DHCP lease. Running on elantris since
> 2026-11-20, admitted and under rule control; the lamp tests wait for the wiring.
>
> Slots bench-tested on braize (2026-11-24) against elantris, with bundles served from a laptop and
> installed from the REPL with the watchdog armed: the USB deploy onto slots, a 17-file install in
> about 10 s, a good release kept by its gate, and a release that crashes on start rolled back after
> 3 boots, each outcome sent and cleared. The bootloader's 10-minute timer left a kept slot alone
> and reset a release that never reached the broker at each deadline, rolling it back after 3 boots.
> Safe mode stopped at the REPL when BOOTSEL was pressed during the grace. An update sent by the
> server has not run on a board yet.

## Key files

- [../../apps/agent-micropython/device/main.py](../../apps/agent-micropython/device/main.py), [bootloader.py](../../apps/agent-micropython/device/bootloader.py) and [slots.py](../../apps/agent-micropython/device/slots.py) — the bootloader: the boot grace, safe mode, which slot runs and how many boots it has had. Never updated over the air
- [../../apps/agent-micropython/device/node_agent.py](../../apps/agent-micropython/device/node_agent.py) — announce, judge commands, dead-man, readings; no hardware imports
- [../../apps/agent-micropython/device/node_runtime.py](../../apps/agent-micropython/device/node_runtime.py) — boot, Wi-Fi, NTP, the broker connection, the main loop, the watchdog
- [../../apps/agent-micropython/device/command_guard.py](../../apps/agent-micropython/device/command_guard.py) — every reason a `gpio/set` is refused
- [../../apps/agent-micropython/device/tempestas_mqtt.py](../../apps/agent-micropython/device/tempestas_mqtt.py) — MQTT 3.1.1 at QoS 0 and 1, rewritten from `umqtt.simple` 1.8.1 (MIT); holds messages that arrive while a publish waits for its acknowledgement
- [../../apps/agent-micropython/device/relay_lines.py](../../apps/agent-micropython/device/relay_lines.py) — driving and releasing the relay pins, read back through the board
- [../../apps/agent-micropython/device/boards/](../../apps/agent-micropython/device/boards/) — one file per board, for everything the chip decides: pin readback, Wi-Fi power saving, whether the watchdog is armed
- [../../apps/agent-micropython/device/ds18b20_probes.py](../../apps/agent-micropython/device/ds18b20_probes.py) — the probes, pinned by ROM, refusing the chip's fake readings
- [../../apps/agent-micropython/device/contract.py](../../apps/agent-micropython/device/contract.py) — the MicroPython mirror of the contract
- [../../apps/agent-micropython/device/node_updates.py](../../apps/agent-micropython/device/node_updates.py) — an update from command to outcome: [update_guard.py](../../apps/agent-micropython/device/update_guard.py) judges it, [slot_installer.py](../../apps/agent-micropython/device/slot_installer.py) fills the other slot over [http_fetch.py](../../apps/agent-micropython/device/http_fetch.py), and [update_gate.py](../../apps/agent-micropython/device/update_gate.py) decides whether the new slot stays
- [../../apps/agent-micropython/device/settings.py](../../apps/agent-micropython/device/settings.py) — node id, board, broker, pins, probes, failsafe levels
- [../../tools/deploy-agent-micropython.sh](../../tools/deploy-agent-micropython.sh) — copy it onto the board over USB
- [../../apps/agent-micropython/virtual/](../../apps/agent-micropython/virtual/) — the same code under the MicroPython Unix port, in a virtual environment; never deployed

## The board

| Thing    | Pin                    | Notes                                                               |
| -------- | ---------------------- | ------------------------------------------------------------------- |
| DS18B20  | GP16                   | ROM `28-3ce1d4436ee8` (`28e86e43d4e13c66` as MicroPython prints it) |
| Relay K1 | GP20 (physical pin 26) | Heater, through a contactor: 750 W on low is too much for the relay |
| Relay K2 | GP18 (physical pin 24) | Heat tape                                                           |

The relay board is a "2 Relay Module": two Songle SRD-05VDC-SL-C with optocoupler inputs, active
low, JD-VCC jumper fitted. **Pin driven low energises the relay. Pin released (an input) lets it
go.** The agent never drives a pin high: from 3.3 V into a 5 V optocoupler, high is not reliably
off, and released is.

Level 1 is released, which is also what a reset, a crash or an unpowered Pico does. Both loads hang
off the NC contacts, so level 1 is **load on** and is the failsafe for both lines.

## How it differs from the Linux agent

- **No real-time clock.** The Pico's clock starts at 1970 on every boot. Until NTP has set it, every
  command is refused quietly (no alarm), because `expiresAt` cannot be judged. `hasRtc` is `false`.
- **A hardware watchdog.** The loop feeds it; a hang anywhere resets the board within 8 s, and a
  reset releases every pin.
- **Readback from the registers.** `read_level()` asks the board, which on the Pico W reads the
  SIO output-enable and output registers, not a cached value, so a `gpioResult` reports what the
  pin is doing.
- **A refused probe publishes why.** As on Linux, its `sample` carries `tempC` `valid: false` with
  `PROBE_MISSING`, `READ_FAILED`, `ALL_ZERO_SCRATCHPAD`, `POWER_ON_RESET`, `BELOW_RANGE` or
  `ABOVE_RANGE`, once per sample interval like any reading. A failed read makes the agent scan the
  bus again in the same cycle, so a probe unplugged after boot reads as `PROBE_MISSING`, and one
  still on the bus that cannot be read stays `READ_FAILED`.
- **No rate guard on the probes yet.** The Python DS18B20 driver refuses a jump of more than
  10 °C/min. This one refuses the power-on 85 °C, all-zero and out-of-range readings, but not a
  plausible-looking spike.
- **One thread.** Messages, sampling and the dead-man share one loop. A probe conversion (750 ms) is
  the longest stall.
- **Nothing acknowledged is lost to a drop.** A command that arrives while a publish waits for its
  PUBACK is acknowledged at once and held. If that wait then fails, the command is still handled
  after the drop, because the broker will not send it again. Alarms and results raised while
  offline (up to 20) are sent after the next announce; nothing else is, because retained state,
  samples and the hello are repeated anyway.

Everything else on the command path matches the Linux agent: a retained command is dropped with
`RETAINED_COMMAND_DROPPED`, a foreign `issuedBy` raises `CONTROLLER_CONFLICT`, an expired command
raises `COMMAND_EXPIRED`, an empty payload is ignored. The dead-man (600 s) drives the failsafe,
then publishes the line states, then the alarm. A server `offline` status is logged and the lines
are held, and a live `online` re-sends the hello, as on the Linux agent. So does a live
`server/hello-request` (1.3), which is how a follower server asks; a retained or empty one is
ignored.

Every `hello` carries `ENVIRONMENT` from `settings.py` (1.4), and a server refuses a node whose
environment is not its own. A board whose `settings.py` predates it says `production`, since an
update never replaces that file. Every pin and probe on a board is real, so a board set to any
other name, valid or not, answers every `gpio/set` with a failed `gpio/result` naming the reason,
drives nothing and publishes no readings, while its dead-man and failsafe work as ever. See [Safety](../Safety.md#only-production-reaches-real-equipment).

Only a `gpio/set` drives a line. The Pico does not subscribe to `gpio/sync`, which the contract no
longer has. A release from before that still subscribes and logs each sync it ignores, but nothing
publishes there. It does need the broker to keep granting the subscription: a refused SUBACK makes
`subscribe` raise, and the connect fails. After a reboot or a dead-man trip, a line leaves its
failsafe level only when the server drives it, as the
[MQTT Contract](MQTT%20Contract.md#level-triggered-not-edge-triggered) describes.

## Updates over the air

The agent runs from one of two slots on the flash, `/a` and `/b`. An update fills the slot that is
not running, and the bootloader switches to it only once every file is verified:

```
/main.py /bootloader.py /slots.py   the bootloader, only ever replaced over USB
/settings.py /credentials.py        this node's own, never in a bundle
/slots.json                         which slot is active, which is pending, and the last outcome
/a/  /b/                            the agent, its board.py and its deployed_version.py
```

### The update command

It reports contract minor 2, so it takes `update` (1.1) and reads the accepted version in a
heartbeat (1.2). It judges an update as the Linux agent does, and
[tests/test_update_guard.py](../../apps/agent-micropython/tests/test_update_guard.py) holds the
two judges to the same answers. The one addition is the clock: until NTP has set it, an update is
refused quietly, as `gpio/set` is. The full rules are in
[MQTT Contract](MQTT%20Contract.md#the-update-command).

### Installing into the other slot

1. **`downloading`.** It fetches the manifest and checks it against `manifestSha256`, then checks
   the bundle has `boards/<settings.BOARD>.py`, clears the other slot, and checks the flash has room
   for a slot the size of the running one, plus 32 KB. Each file is streamed to flash over HTTP/1.0
   in 1 KB chunks, hashing as it goes. The watchdog is fed before every socket operation, and each
   waits at most 3 s, so a slow server fails the fetch rather than resetting the board. A connect
   that fails is tried again on a new socket, up to 3 attempts, and each retry is logged: lwIP
   resends a lost SYN only after about 3 s, so one lost packet would otherwise end the update.
   The `verifying` status carries the number of retries as its reason, so the server's log shows
   them too, as in `downloaded after 2 connect retries`. When all 3 attempts fail, the reason says
   so. Once the body has started, a failure ends the fetch. Each fetch has 30 s.
2. **`verifying`.** Every file's sha256 must match the manifest.
3. **`installing`.** Its own board file is copied to `board.py`, and `slots.json` marks the slot
   pending with no boots yet.
4. **`restarting`**, then a reset.

Anything that fails clears the other slot and answers `failed` with the reason; the running slot
never changed. An update is refused while any slot is pending, for the version already
running, and for a bundle that carries a module only USB changes, such as `settings.py` or
`settings.mpy`. Any other failure while installing, a `MemoryError` included, still clears the slot
and answers `failed`.

### The health gate

The bootloader counts every boot of a pending slot before it runs it, so a crash, a watchdog
reset, or an exception before the agent starts all use up a boot. After 3 boots it goes back to the
active slot and records `rolled-back`, "1.2.1 did not come up healthy in 3 boots". A hang while
a pending slot's modules import, before the agent arms the watchdog, ends at the timer below; in the
active slot it needs a power cycle.

The bootloader also starts a 10-minute one-shot timer for a pending slot, which resets the board
if `slots.json` still names that slot pending. So a release that never reaches its own gate, through
a Wi-Fi or MQTT bug, a main loop that stops tending it, or a `deployed_version.py` that differs from
the command, still uses up its boots and rolls back within about half an hour. If the timer cannot
read `slots.json` it resets anyway, as it fires only once. Ctrl-C into the REPL does not stop it.

The bootloader cannot be fixed over the air, so it runs a slot whenever `slots.json` names a usable
active one. A pending entry it cannot count is dropped, and if the flash refuses the write that
counts a boot, it runs the active slot, with no timer. That slot sees a pending version that is not
its own and opens no gate. Only a missing or unreadable `slots.json` stops it in the REPL, saying to
deploy again.

A pending slot that does run has the same gate as the [Linux agent](Linux%20Agent.md#the-health-gate):
it must say `hello` and hear a heartbeat naming its own version, within 120 s counted only while
the broker is connected and the server is online. While heartbeats name another version it says
`hello` again, at most every 20 s. If it passes, `slots.json` makes it the active slot and records
`healthy`. If the 120 s run out, it records `rolled-back` with the gate's reason and resets into the
previous slot.

Whichever slot runs next sends the recorded outcome on `update/status` once the server is online.
It clears it only once the broker has taken the message, and otherwise sends it again the next time
the server is online.

### Safe mode

Press BOOTSEL during the 5 s boot grace and the bootloader runs no slot, leaving the REPL for USB
recovery even when both slots are broken. Holding it at power-up does not work: the RP2040's ROM
reads it first and comes up as the `RPI-RP2` drive instead. Ctrl-C during the grace does the same,
when a serial console is attached. It needs `rp2.bootsel_button()`, in MicroPython 1.20 and later;
on firmware without it the board boots its slot as usual, with Ctrl-C as the only way in.

### What only USB changes

The bootloader, `settings.py` and `credentials.py`. A bootloader change still raises the agent's
version, since it lives in the agent, but an update leaves the old one in place. So:

- Raise `BOOTLOADER_VERSION` in `bootloader.py` with any change to `main.py`, `bootloader.py` or
  `slots.py`, and pin the new digest in
  [`tests/test_agent_files.py`](../../apps/agent-micropython/tests/test_agent_files.py), which fails
  until both are done. The boot banner prints it, which is the only way to tell which bootloader a
  node has, so checking that every node is on the new one means reading each board's serial console.
- Keep `slots.json`'s shape stable: the bootloader reads it and nothing else from the agent.
- Keep `node_runtime.run()`, taking no arguments: the bootloader starts a slot through it.
- Slot code may use only the `slots.py` names and signatures pinned in the same test, as every node
  keeps the `slots.py` of its last USB deploy. Adding one to that list means a USB deploy of
  every node before a release that uses it.

## Running the tests

The device code is plain MicroPython with its hardware passed in, so the tests run under CPython
with fakes:

```bash
cd apps/agent-micropython
uv run pytest -q && uv run ruff check .
```

Nx wires `lint`, `test` and `format`, with `implicitDependencies: ["domain", "agent-linux"]`.
`tests/test_contract_matches_linux_agent.py` compares this contract with the Linux agent's,
which is itself checked against the TypeScript, so a contract change that misses this agent fails.

CPython is more forgiving than MicroPython. Before deploying, check that every file compiles:

```bash
cd apps/agent-micropython/device
for file in *.py; do uv tool run --from mpy-cross mpy-cross -o /tmp/check.mpy "$file"; done
```

## In a virtual environment

A virtual environment runs a MicroPython node as its real device code under the **MicroPython Unix
port**, the same version as the board's firmware (1.21.0), with single-precision floats as the
RP2040 build has, so the 32-bit float and whole-second pitfalls below bite there too. CPython tests
cannot show those. `tools/sandbox/up.sh` starts every `pico` node of the snapshot this way, through
[`virtual/run-virtual-node.sh`](../../apps/agent-micropython/virtual/run-virtual-node.sh).

- **Built, never committed.** [`virtual/Dockerfile`](../../apps/agent-micropython/virtual/Dockerfile)
  builds the port from the `v1.21.0` tag, checked against its commit. The first run builds the
  `tempestas-micropython-unix:1.21.0` image, which takes a minute or two; each boot is a fresh
  container on the host network.
- **The flash is a directory.** [`virtual/stage-flash.sh`](../../apps/agent-micropython/virtual/stage-flash.sh)
  lays it out from `agent-files.sh` exactly as a USB deploy does: the agent in slot `a` with
  `boards/pico_w.py` as `board.py` and a version stamp, the bootloader and the node's settings at
  the root, and `slots.json`. `tests/test_virtual_board.py` checks every file is byte-for-byte the
  one in `device/`, and that nothing else is there. The process mounts that directory as `/`, so
  slots, updates and rollbacks run on it as on flash.
- **Stand-ins only for what the chip has**, in [`virtual/stand_ins/`](../../apps/agent-micropython/virtual/stand_ins/),
  ahead of the flash on the module path and never deployed. No stand-in shares a name with a device
  module, which the same test checks.
  - `machine`: `Pin` writes the world's relay lines and keeps the SIO registers, so the real
    `pico_w.py` reads them back. `reset()` ends the process. `WDT` cannot be stopped, and a feed
    missed for its timeout ends the process as a reset; so does the bootloader's one-shot `Timer`.
  - `onewire` and `ds18x20`: each probe has a made-up ROM, pinned in the generated `settings.py`,
    and reads its position in the world.
  - `network`: a `WLAN` that is connected, until a scenario creates `wifi-dropped` in the node's
    wiring directory.
  - `time` and `ntptime`: the clock reads 1970 at power-on, as the Pico's does, until `ntptime`
    sets it from the world's clock. It then follows the world every 5 s and runs at 1x between, so a
    world faster than 1x is not followed yet. `time()` returns whole seconds, as on the board.
  - `rp2`: BOOTSEL is never pressed.
- **Its own settings.** [`virtual/write_virtual_node.py`](../../apps/agent-micropython/virtual/write_virtual_node.py)
  writes `settings.py`, `credentials.py` (the run's own broker password, 0600) and the stand-ins'
  wiring from the node's sandbox agent config. It refuses `production` and any node that is not a
  `pico`.
- **A reset is a restart.** The stand-ins end the process with exit code 75 for `machine.reset()`,
  a missed watchdog feed or the pending-slot timer, and the supervisor powers the board on again.
  Any other exit is what leaves a board at its REPL, so the supervisor stops there.
- **An update from the Hardware page.** [`virtual/stage-release.sh`](../../apps/agent-micropython/virtual/stage-release.sh)
  bundles the checkout's device code with the deploy's own bundler, one patch past what the board
  runs, so the server offers it whether the board runs a release or a `-dev` build. `up.sh` stages it
  where each sandbox server looks for `agent-releases/`, with `AGENT_RELEASES_URL` set to that
  server.
- **Roughly the board's memory.** The heap is 384 KB: the Pico W's is about 190 KB, and every
  object on the 64-bit Unix build is about twice the size.
- **It drives the world only in a virtual environment.** The stand-in `machine` sets
  `IS_WIRED_TO_A_WORLD`, which no firmware has. The agent drives pins and publishes readings only
  when that agrees with its environment: real pins only in `production`, the world's only outside
  it. See [Safety](../Safety.md#only-production-reaches-real-equipment).

What it has shown: the node announces, samples its probe from the world, claims at failsafe, takes
a zone rule's commands with readback through `pico_w.py`, trips its dead-man, installs an update
into slot `b` from a bundle built by the deploy's own bundler, keeps a healthy one through its gate,
and rolls a crashing one back after 3 boots with the outcome sent.

**Pitfall.** MicroPython 1.21's `VfsPosix` builds both paths of a `rename` in one buffer, so with a
root directory it renames the new path onto itself and `slots.json` never changes.
`power_on.py` mounts the flash through a small wrapper that renames by host path. A Unix-port test
writes `slots.json` through that mount and checks the host file changed.

## Installing

### Once per board

1. **Update MicroPython.** Hold BOOTSEL while plugging in, then copy the current `RPI_PICO_W`
   UF2 from micropython.org onto the `RPI-RP2` drive.
2. **Remove the old tutorial scripts.** They hold the home Wi-Fi password in plain text:
   `uv tool run mpremote connect /dev/ttyACM0 rm switch.py + rm temp_sensor.py + rm web_server.py + rm async_web_server.py + rm -r lib/picozero`
3. **Give it a broker account**, as patji has, with an ACL limited to its own node topics.
4. **Write `apps/agent-micropython/device/credentials.py`** from `credentials.example.py`. It is gitignored.

### Every deploy

```bash
tools/deploy-agent-micropython.sh [/dev/ttyACM0]
```

It runs the agent's tests, hard-resets the board and catches it inside the bootloader's 5 s grace.
It removes `slots.json` and any agent files left at the root by the flat layout before slots,
then clears slot `a`, running [`usb/clear_slot.py`](../../apps/agent-micropython/usb/clear_slot.py)
on the board. It copies the agent into `a` with `boards/<settings.BOARD>.py` as `board.py` and a
`deployed_version.py` holding the version, copies the bootloader and the node's settings to
the root, writes `slots.json` making `a` active, and resets again. A deploy cut short leaves no
`slots.json`, so the bootloader runs nothing and says to deploy again. The board file's
`refuse_if_watchdog_armed()` runs first, so a deploy that missed the grace stops before it
copies anything. Watch it with
`uv tool run mpremote connect /dev/ttyACM0 resume repl` — `resume` stops mpremote from
interrupting the agent.

A new file on the board goes in [`apps/agent-micropython/agent-files.sh`](../../apps/agent-micropython/agent-files.sh), which
this deploy and the server's [release bundles](Deploys.md#agent-release-bundles) both read. Agent code
goes in `MICROPYTHON_AGENT_CODE`, which is bundled and lands in a slot. A file that holds a node's
own settings goes in `MICROPYTHON_NODE_CONFIG`, and a bootloader file in `MICROPYTHON_BOOTLOADER`;
neither is ever bundled. The tests fail if a file in `device/` is in no list, or in two, and they
install a bundle built by the deploy's own bundler into a slot.

The version stamp works as it does for the Linux agent (see "The version a node reports" in
[Linux Agent](Linux%20Agent.md)). A board flashed by hand reports `0.0.0+dev`.

### Adding a board

Write `device/boards/<board>.py` with the same four functions as `pico_w.py`, and set
`BOARD = "<board>"` in `settings.py`. `test_boards.py` checks every board offers all four. The
board's own limits still need reading: an ESP32's GPIO registers are elsewhere, its watchdog
timeout range differs, and its Wi-Fi takes no `pm` setting.

## Pitfalls

- **Floats are 32-bit.** Near 2026 an epoch second as a float steps by 128 s, so
  `1795215600.0 + 15 == 1795215600.0 + 60` on the board. Keep time in integers; CPython tests
  will not catch a float creeping back in.
- **`ticks_diff` wraps after about 6.2 days.** Only compare stamps that are refreshed more often
  than that. `FakeClock` wraps the same way, so the tests can show it.
- **Firmware modules shadow `/lib`.** `sys.path` is `['', '.frozen', '/lib']`. The bootloader puts
  the running slot first, so a slot's files win over anything at the root, and the MQTT client is
  `tempestas_mqtt`, a name no firmware freezes in.
- **The watchdog survives Ctrl-C.** Interrupt a running agent and the board resets itself 8 s later.
  To work in the REPL, reset the board and press Ctrl-C during the boot grace.
- **`credentials.py` sits in plain text on the Pico's flash.** Anyone with a USB cable can read it.
  That is why the broker account is limited to the node's own topics.
- **Serial access needs `dialout`.** A session started before joining the group still lacks it;
  `sg dialout -c "..."` gets around that without logging out.
- **Physical pin numbers are not GP numbers.** GP20 is physical pin 26, not 25. Check against the
  pinout, not memory.
- **A retained command is obeyed if the node is already connected.** The broker sets the retain
  flag only when it replays a stored message to a new subscriber, so the guard catches the replay
  after a reconnect, not a live one. The broker ACL is what stops a live command from anyone but
  the server.
- **`hello` is not retained**, as with the Linux agent. The node re-sends it when
  `server/status` turns `online` or a server asks on `server/hello-request`, so a controller,
  leader or follower, that starts after the node connected still hears it.
- **Migrate the server before the first Pico connects.** Its kind, `pico`, is a Postgres enum value
  added by `AddPicoNodeKind`; an unmigrated server fails to store the hello.

## When to update this file

- A guard, the dead-man or the failsafe behaviour changes
- A pin, a probe, the relay board or a board file changes
- The deploy script, the install steps, the slot layout or the update gate change
- The rate guard is ported, or the node kind gets its own value
