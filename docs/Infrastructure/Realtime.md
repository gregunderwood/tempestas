# Realtime

## What it is

The socket.io contract to the browser: eight named events on one connection, and nothing else. No
request/response, no rooms, no per-client subscriptions.

The old feed was a bare `rxjs/webSocket` with no event envelope and no reconnect. A Pi on home WiFi
needs both, which is the whole reason for socket.io here.

## Key files

- [../../libs/domain/src/lib/realtime/realtime.model.ts](../../libs/domain/src/lib/realtime/realtime.model.ts) — event names and payload types
- [../../apps/server/src/app/realtime/realtime.gateway.ts](../../apps/server/src/app/realtime/realtime.gateway.ts) — the fan-out

## The events

| Event                 | Payload                  | Emitted when                                                                                                          |
| --------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `reading:latest`      | `Reading`                | a sample is **persisted** — roughly every 10 s per node                                                               |
| `device:state`        | `Device`                 | a relay write succeeded, or a device was added or edited                                                              |
| `node:state`          | `Node`                   | a node is **saved**, its derived `online` flips, a device on it changes, or a configuration is sent to it or answered |
| `zone:state`          | `Zone`                   | a zone is created                                                                                                     |
| `system:status`       | `SystemStatus`           | once per rules evaluation cycle, at a follower's boot, and when the controller's release status changes               |
| `rules:cycle`         | `RulesCycle`             | once per rules evaluation cycle, on the leader only                                                                   |
| `site:environment`    | `EnvironmentNotice`      | to each browser as it connects                                                                                        |
| `calibration:changed` | `CalibrationsChanged`    | a sensor's calibration offset is set or cleared, on the leader                                                        |
| `machines:waiting`    | `WaitingMachinesChanged` | a machine is added, uses its join code, joins, expires or is cancelled                                                |

`REALTIME_EVENTS` and `RealtimePayloads` in `@tempestas/domain` are the contract; a client that
imports them cannot mis-type a handler.

## What is published, and when

The timing is the interesting part, and it is the same discipline as everywhere else in this repo:
**publish what happened, after it happened.**

- **`reading:latest` carries the row that was written** — its server-stamped `id` and `created_at`
  come back from `RETURNING`, not from a reconstruction of the sample. Nothing is published for a
  duplicate absorbed by `ON CONFLICT DO NOTHING`, and nothing for a sample discarded because its
  node is not admitted. Unbelievable data never reaches the dashboard for the same reason it never
  reaches the table.
- **`device:state` is published only after the hardware acknowledged AND the row saved.** An
  interlock refusal or a readback mismatch publishes nothing, so the dashboard cannot show a state
  the relay never reached. This is the same ordering `drive()` uses for the database.
- **`node:state` carries the node as `GET /api/nodes` would return it**, decorated with its
  device count, latest reading and derived `online`, after the row is saved. `NodesService`
  publishes it for every `hello` (so a newly announced pending node, a reboot, an agent upgrade
  and changed capabilities all arrive), every retained `status` (online and offline), and every
  admit, disable and operator edit. It also publishes every node whenever an update from the web
  starts, reports a step or times out, since one node updating blocks the others. A refused admit
  publishes nothing. Deleting a pending node
  publishes nothing either: the browser that deleted it refetches, and others see it go on their
  next reconnect or reload.
- **Derived `online` also changes with no save**, because it lapses five minutes after the node
  was last heard from (its last sighting or its newest reading). `NodesService` remembers what it
  last published for each node and the evidence behind it, and every persisted reading updates
  that evidence. A reading that brings a stale node back publishes it at once, and a sweep every
  30 s publishes a node whose deadline has passed. The sweep reads only that memory, so a quiet
  greenhouse costs no queries.
- **`system:status` is one event per cycle, not per zone.** `staleRoles` is the union across zones,
  because a quiet sensor anywhere is worth surfacing everywhere, and `rolesWithNoSensor` the union
  of the owned roles with no candidate sensor; either sets `sensorStale`. Each of `staleControls`
  carries its `cause`, `sensors-quiet` or `no-sensor`. `quietSensors` names each sensor of
  an admitted node that has not reported for two minutes, with its last reading, while it is
  remembered (a day), and the node's `reason` while the node keeps refusing that sensor's
  temperature. A refusal is kept beside the last reading, never as one, so it cannot make a sensor
  look fresh; one older than two minutes is dropped, since a node gone offline has stopped saying
  why. A sensor the node is refusing with nothing remembered, out since boot or for over a day, is
  listed too, with `lastReadingAt: null`, so the probe nobody has checked on still says why. Each
  sensor's last reading is kept in memory from ingest, seeded once from the
  database, so the tick costs no scan of the readings. `staleControls` says, per zone and role, what
  the stale policy is doing to which devices, with each dispatch's outcome. A role with no device is
  left out. `stuckOnControls` names each burner the leader turned off whose zone keeps rising as if
  it still ran, from the [stuck-on check](../Safety.md#layer-3--bounded-run-time-on-the-burner). A
  follower sends `quietSensors` but no `staleControls` or `stuckOnControls`, since it evaluates
  nothing.
- **`system:status` carries `release`, the controller's release status**: the version it runs, the
  newest release its tempestas apt source offers with that release's notes and package versions,
  whether it is newer, why the source could not be read, the last sync of the mirror the source
  points at (`synced`, `failed` or `refused`, with when it last worked), and the last upgrade's
  outcome from the upgrade unit's `status.json`, with each package's versions for a release
  request, `isUpgradeRunning`, whether that outcome is an `installing` still within the unit's
  limit by the controller's own clock, `pendingUpgrade`, a release request the server left that the
  unit has not taken, `upgradeUnit`, the controller's `tempestas-upgrade` and whether it predates
  release requests, and `unitFirstUpgrade`, a release the server asks for once that unit is upgraded.
  The server reads `status.json` and the request every five seconds, so an upgrade's installing and
  outcome reach the page within seconds; the source every five minutes, every five seconds for
  up to three minutes after a Sync now, and up to three more times, seconds apart, after a problem.
  The gateway
  sends `system:status` again as soon as anything in them changes, without waiting for the next
  cycle. `release` is null until the source has first been read. How the source is read is in
  [Upgrades](Upgrades.md#what-a-machine-can-upgrade-to).
- **An upgrade is followed from the socket alone.** The System page reads its progress from
  `system:status` and from the socket itself: it drops while apt restarts the server, and the
  first status after it reconnects carries the outcome the restarted server read from
  `status.json`. Nothing polls. See [Web App](../Web%20App.md#the-system-screen).
- **`rules:cycle` is the whole cycle in one message**: every zone's evaluation (inputs,
  decisions, what each device did) plus `failingZones`, the zones the engine refused and why. One
  message so a screen never shows two zones from different ticks, and so a zone that is not being
  evaluated - a heater nobody is controlling - is said in the same breath. Failures for zones that
  no longer exist are dropped. `GET /api/rules/latest-cycle` returns the same message for first paint.
- **`calibration:changed` carries every current calibration**, plus the changes that caused it,
  each with its old and new offset. It is sent after the transaction commits and after ingest's
  cached offsets are forgotten, so a browser that sees it knows the next reading carries the new
  offset. A write that leaves every offset as it was, such as a clear with nothing set or the same
  offset again, writes and publishes nothing. Because the payload is the whole
  set, the client takes the newer of it and its last `GET /api/calibrations` as the truth, as
  `chooseNewerCalibrations` does.
- **`machines:waiting` carries every machine still waiting to join**, by name, kind, state and expiry, and
  never its code or broker password, since every viewer receives it. `GET /api/machines` returns the
  same list, and the client takes the newer of the two.

## Replay on connect

A new client first receives `site:environment`, which names this server's environment and says
with `isReplay` whether its readings are a replayed recording, so a virtual environment's banner is
up before anything else renders. It then receives the last
`reading:latest` **per sensor**, the last
`system:status` and the last `rules:cycle`, so a browser opening mid-cycle renders straight
away instead of showing an empty dashboard for ten seconds.

The cached `rules:cycle` is **cleared when the server stops being the leader**: a follower
does not evaluate, and replaying the last cycle it ran would present old decisions as current.
The zones page also flags any evaluation more than a minute old.

`SystemStatus.isLeading` is how a browser learns this controller is a follower. Demotion is a
restart, so a follower publishes its status at boot rather than after its first ten-second tick:
until then a reconnecting browser would keep the old leader's status. A leader does not, because
only its first evaluation can say whether a sensor is stale. On a follower the zones page says the
rules run on the leader instead of flagging an old evaluation. `leaderName`, sent only by a follower,
is the host its `MQTT_URL` names, for the pages to say where to make changes; it is left out when
that host is an address by number or the follower itself.

`device:state`, `node:state`, `zone:state`, `calibration:changed` and `machines:waiting` are
deliberately **not** replayed. Device, node and zone state are authoritative from `GET /api/devices`, `GET /api/nodes`
and `GET /api/zones`, calibrations from `GET /api/calibrations` and waiting machines from `GET /api/machines`, and a
cached copy replayed on connect could contradict them. A client renders them from the API and
patches them from the socket.

Devices, readings, the rules cycle, zones and nodes are fetched through `injectLiveSource`. It times
a request out after 15 s and **fetches again on every reconnect**, so a change made while the
browser was offline is seen. A failed request is tried again after 10 s, doubling to at most a
minute, and the wait resets on success. Retries and reconnect refetches are background requests: the
error snackbar skips them, because the page already reports the failure and a retry every few
seconds would keep the snackbar up for good.

A response to an older request never overwrites a newer one, and a request still running when its
page closes is cancelled. Each source is `loading`, `loaded`, `out-of-date` (the last refresh
failed; the previous response is kept) or `failed`. A rules cycle pushed over the socket counts as
loaded, because each one is complete; pushed readings do not, because each covers one sensor.
Calibrations come through `injectLiveCalibrations`, and a pushed set counts as loaded for the same
reason as a rules cycle.

The client keeps the newest push **per device**, with when it arrived (`RealtimeService.devicePushes`).
`injectLiveDevices` applies every push received after its request was sent, so two devices switched
back to back both show, and a response never overwrites a newer push. A push for a device the list
does not have yet (one just added elsewhere) is not shown from the push alone: it fetches the list
again, once per push. `injectLiveReadings` keeps
whichever reading per sensor is newer by `createdAt`, so a push cached before the socket dropped
never hides a fresher fetch.

Nodes work the same way, through `RealtimeService.nodePushes` and `injectLiveNodes`, and so do
zones, through `RealtimeService.zonePushes` and `injectLiveZones`; both merge with
`applyNewerPushes`. One addition: a node pushed after the request was sent but missing from its
response is added, which is how a node announcing itself as pending appears without a reload. A push
from before the request that the response does not contain is dropped, because that node has since
been deleted. A zone created in another browser appears the same way.

## `system:status` is a safety feature

Layer 1 of the safety design holds last state when readings stop, and says so out loud: _"this is
only sound if the alarm is actually visible."_ `sensorStale` is what raises that banner, which makes
this event a required part of the feature rather than telemetry — and it is why the last status is
cached and replayed, rather than waiting up to 10 s for the next tick.

See [Safety](../Safety.md).

## Ages are measured on the server's clock

Every age the browser shows (rules ran, decided, read) subtracts a server timestamp from "now".
A phone a few minutes off would otherwise show "Rules have not run for over a minute" for good
(phone ahead), or hide a real stall for that long (phone behind).

So `system:status` carries `sentAt`, the server clock as that copy left the server. The gateway
stamps it on every emit **and on every replay**: a replayed status keeps its old `at`, and
measuring skew from that would mistake a stalled server for a browser clock running ahead, which
is exactly the case that hides staleness. `RealtimeService.serverClockOffsetMilliseconds` is
`sentAt` minus the browser's receive time, re-measured on every status, and `injectServerNow`
adds it to the browser clock. Until the first status arrives the offset is zero.

Network delay makes the offset read low by that delay, so an age can be milliseconds short. The
stale-sensor banner itself is unaffected either way: `sensorStale` is decided on the server.

## Patterns to follow

### ✅ Publish after the durable write

```ts
await this.devices.save(device);
const dto = this.toDto(device);
this.realtime.publishDeviceState(dto);
```

### ❌ Don't publish an intention

```ts
this.realtime.publishDeviceState({ ...dto, isOn: true });   // ❌ before the relay confirmed
await this.hardware.setPin(...);
```

### ✅ A socket failure never reaches the caller

Every publisher is mid-way through something that matters more than the dashboard — an ingest, a
relay write, a rules evaluation. `emit` is wrapped and logs at warn; none of those callers should
fail because a browser went away.

### ❌ Don't put a decision in the gateway

It holds no repository and makes no decision. Its only state is the last-value cache that exists
for replay.

## Pitfalls

- **Everything is broadcast.** There is one namespace and no rooms, so every client sees every
  node's readings. That is correct for a LAN dashboard and would not be for anything multi-tenant.
- **CORS is set on the gateway separately from the HTTP app.** Both allow `localhost:*` and
  `192.168.*`; changing one does not change the other.
- **The reading cache is keyed by `node/sensor`**, so a renamed slug or probe would orphan an entry
  until the next sample. Slugs are immutable after admission, which is why that is safe.
- **`system:status` can arrive before any reading** on a fresh boot, and correctly says
  `sensorStale: true` until fresh samples land — the last readings in the table may be from a
  previous run.

## When to update this file

- An event is added, renamed, or its payload changes (change `realtime.model.ts` first — this doc
  describes it)
- The replay-on-connect behaviour changes
- Rooms, namespaces or per-client filtering are introduced
