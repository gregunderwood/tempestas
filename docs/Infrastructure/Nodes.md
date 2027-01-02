# Nodes

## What it is

The node registry: how a node comes to exist, what it is allowed to do before a human approves it,
and who owns which of its fields. The admission gate is a **safety feature** — a stray ESP32 on the
WiFi must not be able to inject a temperature reading that starts a combustion burner.

## Key files

- [../../apps/server/src/app/nodes/node-registry.ts](../../apps/server/src/app/nodes/node-registry.ts) — the decisions, as pure functions
- [../../apps/server/src/app/nodes/nodes.service.ts](../../apps/server/src/app/nodes/nodes.service.ts) — the subscriptions and the lifecycle
- [../../apps/server/src/app/readings/readings-ingest.service.ts](../../apps/server/src/app/readings/readings-ingest.service.ts) — where the gate is enforced on inbound data
- [../../apps/server/src/app/devices/devices.service.ts](../../apps/server/src/app/devices/devices.service.ts) — where it is enforced on outbound commands
- [../../libs/domain/src/lib/nodes/node.model.ts](../../libs/domain/src/lib/nodes/node.model.ts) — `NodeKind`, `NodeStatus`, `NodeCapabilities`
- [../../apps/server/src/app/nodes/node-update-rules.ts](../../apps/server/src/app/nodes/node-update-rules.ts) — when an update may be sent, and what a node's report does to it
- [../../apps/server/src/app/nodes/node-updates.service.ts](../../apps/server/src/app/nodes/node-updates.service.ts) — sends updates and keeps each one in `node_updates`
- [../../apps/server/src/app/nodes/node-configuration-rules.ts](../../apps/server/src/app/nodes/node-configuration-rules.ts) — what a node's configuration is, and when it may be sent
- [../../apps/server/src/app/nodes/node-configurations.service.ts](../../apps/server/src/app/nodes/node-configurations.service.ts) — sends configurations and keeps each one in `node_configurations`

## The lifecycle

```
        hello (unknown slug)
                │
                ▼
          ┌──────────┐   admit    ┌──────────┐   disable   ┌──────────┐
          │ pending  │───────────►│ admitted │────────────►│ disabled │
          └──────────┘            └──────────┘             └──────────┘
                │                       ▲                        │
             delete                     └────────admit───────────┘
                │
                ▼
           (gone; returns as pending on its next hello)
```

| Status     | Readings      | Commands |
| ---------- | ------------- | -------- |
| `pending`  | **discarded** | none     |
| `admitted` | persisted     | yes      |
| `disabled` | **discarded** | none     |

`pending` is inert in both directions. `disabled` is the terminal state for a node that should never
be believed again — and unlike deleting it, a `hello` cannot bring it back, because **a hello never
moves status**.

Every human change here is made on the leader. A follower's server refuses admit, disable, edit, remove
and the rest with `409 CONTROLLER_IS_FOLLOWER`; see
[Multi-Controller](../Multi-Controller.md#a-followers-server-refuses-every-change). Admission is not
copied between controllers yet, so a follower records only the nodes already admitted in its own
database.

**One kind of new node skips `pending`**: a machine added with
[Add hardware](../Web%20App.md#adding-a-machine), whose one-time code this leader exchanged for its broker
login. The person admitted it by adding it, so its first hello creates it `admitted`, with no zone
and no devices. Every other unknown slug still arrives pending. A machine that
[takes a node's place](#replacing-a-machine) is admitted by its first hello too, unless that node is
disabled. See
[Join codes](../Safety.md#join-codes).

## Replacing a machine

A machine whose card was reflashed comes back blank. [Add hardware](../Web%20App.md#adding-a-machine)
under its old name, confirmed, gives it the same node back:

| What                                                               | What happens to it                                                          |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| The old machine                                                    | Cut off from the broker when the code is used, before the new one is let in |
| `id`, zone, devices, readings, calibration, settings on the leader | Kept                                                                        |
| Relay lines                                                        | None until a person sends the configuration from the node's page            |
| `status`                                                           | `admitted` at the new machine's hello; a `disabled` node stays disabled     |

Until the code is used the old machine works as before, and cancelling leaves it as it was. Only a
hello that arrives after the new login was made finishes it, so one the old machine sent just before
it was cut off does not. The leader's own node cannot be replaced this way.

## Who owns what

This split is the whole point of `node-registry.ts`, and `patchFromHello`'s return type enforces it
by simply not having the other fields:

| Owner                 | Fields                                                                           |
| --------------------- | -------------------------------------------------------------------------------- |
| The node, via `hello` | `kind`, `capabilities`, `agentName`, `agentVersion`, `bootId`, `board`           |
| The node, via its LWT | `online`, `lastSeenAt`                                                           |
| A human, via the API  | `status`, `displayName`, `location`, `zoneId`, `sensorSettings`, `boardSettings` |

A node that re-announces itself therefore cannot admit itself, un-admit itself, undo a rejection, or
rename what an operator called it.

## How it works

`NodesService` subscribes to `hello$` and `availability$` and funnels both through **one serial
queue**. They arrive from the broker with no ordering guarantee between them, and a `hello` racing
its own status message would otherwise produce two rows for one slug. A failure in one task logs and
never breaks the chain — an unreachable database during one `hello` must not silently unsubscribe
the registry for the life of the process.

**`hello` from an unknown slug** creates a `pending` row with `displayName = slug` (the nodes list
has to render something for a node nobody has looked at yet) and logs at **WARN** — the one registry
event that needs a human.

**`hello` from a known slug** refreshes the node-owned fields and classifies the result, which is
what the log line is for:

| Outcome                | Level | Meaning                                                                                               |
| ---------------------- | ----- | ----------------------------------------------------------------------------------------------------- |
| `rebooted`             | log   | `bootId` changed. The node claimed its lines at failsafe, so its pin reports may differ from the rows |
| `capabilities-changed` | warn  | A device may now be bound to a pin the node no longer exposes                                         |
| `agent-upgraded`       | log   | Only the version moved                                                                                |
| `seen`                 | debug | Re-announced, unchanged — must stay quiet or it buries the WARNs                                      |

**Availability** sets `online`. Only an _online_ transition updates `lastSeenAt`: leaving it alone on
an LWT is what makes "offline since" answerable at all. Going offline logs at WARN and says the
thing that matters — **its pin states are now unknown, not off**.

**Availability for an unregistered slug is ignored.** Registration needs `capabilities`, and only
`hello` carries them; a retained status for a slug we have never met is either a node that has not
re-announced yet or a stale retained message.

## Capabilities

```ts
interface NodeCapabilities {
  contractVersion: 1;
  gpio?: { pins: number[]; supportsReadback: boolean }; // absent = sensor-only node
  sensors: SensorCapability[]; // empty = actuator-only node
  maxCommandRateHz?: number; // an ESP32 handles commands more slowly
  hasRtc: boolean; // an ESP32 has none: its clock is diagnostic
}
```

`gpio.pins` is the constraint the database cannot express: a device may only claim a pin the node
says it exposes. `DevicesService.assertPinAvailable` returns `409 PIN_NOT_AVAILABLE` with the
available pins in `details`.

**Nothing outside display may branch on `kind`.** The server asks "does this node expose pin N?" and
"which metrics does this sensor publish?" — both answered here. That is what makes an ESP32 a YAML
file (ESPHome has native MQTT and built-in SCD4x support) rather than a code change.

## The API

```
GET    /api/nodes                       # includes deviceCount, latestReadingAt, availableUpdate, updateSummary and configuration
GET    /api/nodes/:id
PUT    /api/nodes/:id                   # displayName, location, zoneId, sensorSettings, deadManS, boardSettings — nothing else
POST   /api/nodes/:id/admit             # optional { zoneId, displayName, location, sensorSettings }
POST   /api/nodes/:id/disable
POST   /api/nodes/:id/update            # { version }: sends the node its availableUpdate
POST   /api/nodes/:id/roll-back         # { version }: sends the node updateSummary.rollBackVersion
POST   /api/nodes/:id/configuration     # { sensor, lines, deadManS, boardSettings }: sends the node its configuration
POST   /api/nodes/:id/reboot            # orders one reboot of its board
GET    /api/nodes/:id/configurations    # every configuration sent, newest first
DELETE /api/nodes/:id                   # pending only
GET    /api/machines                    # the machines added and not joined yet, never with a code
GET    /api/machines/kinds              # what can be added now, with a reason for each that cannot
POST   /api/machines                    # { name, kind }: the machine, its one-time code and command; no-store
DELETE /api/machines/:id                # cancels it, and removes a login it was given and never used
POST   /api/machines/join               # { code }: the machine's name, kind, broker address and nodeLogin, once; no-store
```

### The older join address

`POST /api/boxes/join` answers as `POST /api/machines/join` does, for an agent whose release came
before `/api/machines`, and a guess at either counts against the same limit. Nothing else answers
under `/api/boxes`. An agent asks `/api/machines/join` first, and tries the older address only when
the leader says it has no such address, so it can also join a leader from before it. No code is ever
sent twice to a leader that may have read it.

Both the older address and the agent's fallback to it are removed two releases after the release that
first has `/api/machines`. The `waiting_boxes` view goes with them; see
[Database](Database.md#waiting_machines).

`availableUpdate` is the newer agent version the server could send the node, or `null`. The
bundles it comes from are listed at `GET /api/agent-releases`; see
[Agent release bundles](Deploys.md#agent-release-bundles).

## Updating a node from the web

`POST /api/nodes/:id/update` sends the node an
[`update` command](MQTT%20Contract.md#the-update-command) for its `availableUpdate`, and answers
`202` once the broker has it. The node does the rest and reports each step on `update/status`.

What is offered depends on how the node's `hello` says it updates:

- **An agent installed from the package** (`updatesThrough: apt`) is offered the
  `tempestas-agent` versions the leader's LAN mirror serves, read from its `Packages` index every
  five minutes. `AGENT_PACKAGE_INDEXES` lists the mirror folders to read, separated by commas, and
  defaults to the controller's own mirror, `http://127.0.0.1:8642/release/`. Add its `bench/` folder to
  offer bench builds. A bench build, `1.6.3~dev+abc1234` to apt, is offered as the agent writes
  it, `1.6.3-dev+abc1234`, and a release sorts above a bench build with the same numbers. The node
  installs it through the root upgrade unit ([Upgrades](Upgrades.md)), and the order carries only
  the version.
- **An agent updated by hand** (`updatesThrough: hand`) is offered nothing, and its card says so.
  A git checkout says this, and so does a packaged agent on a systemd older than 254, where a
  version that cannot start would not roll back.
- **Any other agent** (`bundle`, or one before contract 1.6 that does not say) is offered the
  bundles the server holds, as below, and downloads one from `AGENT_RELEASES_URL`.
- **A missing or unreadable mirror** is logged once until it clears, and the server's start does
  not wait for it.

- **The request names the version the operator confirmed.** What is offered can change while the
  confirmation is open, through another browser or a deploy's new bundles. A version that no longer
  matches is refused with `409 UPDATE_NOT_AVAILABLE`, rather than sending one nobody saw.
- **Never while the broker is disconnected**, and a publish the broker does not acknowledge within
  5 s is a `503`. mqtt.js would otherwise keep the command and send it after reconnecting, past its
  expiry, while the request hung.
- **Published first, saved once the broker has it**, so a failed send leaves no row behind to
  block the other nodes. If the save itself fails, the node is already updating: the server logs
  the update's id as an error.
- **One node at a time.** The server refuses with `409 UPDATE_IN_PROGRESS` while any node's update
  is still in progress, so a bad release cannot take out every node at once. Two quick presses are
  queued, so the second sees the first.
- **Only an admitted, online node, from the leader**, and only once its update source can send:
  for a bundle, `AGENT_RELEASES_URL` set to a plain http(s) server address, with no path, query or
  user name, the address the node downloads the bundle from as the node sees the server; for apt,
  a mirror index the leader could read. Otherwise it is `409 UPDATES_NOT_CONFIGURED`, naming
  which. Online is the derived `online` the page shows, not the stored flag, so a
  node whose agent hung is not sent an update. `updateSummary.blockedBecause` says which of these
  stands in the way, so the page disables the button and says why before anyone presses it.
- **A node that can never take an update from here says why** in
  `updateSummary.notUpdatableBecause`: an agent too old to name itself, one that is not an agent
  this server bundles, or one before contract 1.1. The page shows that instead of "Up to date."
- **Every update is a row in `node_updates`**, keyed by the command's `id`: from and to versions,
  whether it was a roll back, the last state the node reported, the outcome and its reason. A
  status is matched by `id` and by the node it came from, so a node cannot report on another's
  update. `updateSummary.lastUpdate` is the newest row.
- **Five minutes without a word from the node is `timed-out`**, counted from the last status, with
  the last state heard as the reason, and frees the next update. Each step the node reports
  (downloading, verifying, installing, restarting) gets its own five minutes. The agent sends
  nothing during the download itself, so a download slower than that still times out. The node
  may still finish: a final state it sends later replaces the
  time-out, since the node knows what happened and the server only stopped waiting.
- **Roll back** sends the version the node ran before its last healthy update, while that bundle,
  or for apt that package on the mirror, is still offered. The mirror keeps the newest release
  and the two before it. It is offered only straight after that update: once the node has moved on, or
  for a roll back itself, there is nothing to undo. It is an ordinary update to an older version,
  with the same checks and the same automatic rollback on the node.

Each change republishes every node over `node:state`, because one node starting an update blocks
the others.

## Configuring a node from the web

A node whose hello says `takesConfig` (a Linux agent from contract 1.5 with no `agent.toml`) takes
its sensor and relay lines from the leader, in a
[`config` command](MQTT%20Contract.md#the-config-command). Its lines live on its devices, so no
line is claimed without a name:

- **A device's line is its pin and its failsafe level.** The level is worked out from the device's
  `onLevel` and `isOnWhenCutOff`, whether the load runs while the node is cut off. That choice has
  no default, and a device without it cannot be sent: a heater or a fan failing on or off is a real
  choice in winter. Stored as on or off rather than as a level, so editing `onLevel` keeps the
  load's choice.
- **A device may name any header pin (BCM 2–27) on such a node**, not only the pins its hello lists,
  since a bare node lists none. The node refuses the ones it will not claim, and says why.
- **A zone change on an admitted node is checked against what it leaves.** `PUT /api/nodes/:id`, or
  an admit that moves an admitted node, is refused with `ZONE_MOVE_LEAVES_ROLES_WITHOUT_SENSOR`
  (409) when the zone it leaves has owned roles, each with a relay under rules, that only this
  node's readings feed, unless `acknowledgedRolesLeftWithNoSensor` names that zone and at least
  those roles. The refusal's `details` carry `zoneId`, `zoneName` and `roles`. A follower refuses
  the change first with `CONTROLLER_IS_FOLLOWER`.
- **The node's `sensorSettings`** are set with `PUT /api/nodes/:id` and checked against the agent's
  own fields, types and limits there, including repeated probes. The server cannot see whether the
  agent runs `--simulated`, so a `simulated` sensor on a real node, or a real one in a virtual
  environment, is saved and then refused by the node, and that refusal is recorded.
- **The node's dead-man** is `deadManS` on `PUT /api/nodes/:id`: how long it holds its lines after losing the
  controller, a whole number of seconds from 30 to 900, or `null` for the agent's default of 30. Saving
  sends nothing. It is refused with a `409` on a follower, or for a node that takes no settings or is
  on a contract before 1.7. One saved before a node went back to an older agent is kept, left out of
  every send, and does not block one. `configuration.deadMan` carries the three things to tell
  apart: `chosenS`, `runningS` as the hello last reported it, and `isSettable`. See
  [Safety](../Safety.md#layer-2--node-side-dead-man).
- **Every device on the node becomes a line, whatever `enabledRoles` says.** Role ownership
  decides what the rules engine drives, not which pins a node claims: once sent, a device whose
  role tempestas does not own has its pin claimed and held at its failsafe level. Keep a device
  row for a relay another system still drives off a node until that system has let it go.
- **`POST /api/nodes/:id/configuration` names what the operator confirmed.** If the server would
  now send something else, changed through another browser or a device edit, it is refused with
  `409 CONFIGURATION_CHANGED`. The same settings written in another order count as the same.
- **Only an admitted, online node that takes settings, from the leader**, and only once every
  device on it has a failsafe choice. Otherwise it is a `409` naming the reason, with the codes an
  update uses (`CONTROLLER_IS_FOLLOWER`, `NODE_NOT_ADMITTED`, `NODE_OFFLINE`), or
  `CONFIGURATION_NOT_SENDABLE` for a node that takes no settings or a device with no choice.
  `configuration.cannotSendBecause` says it before anyone presses the button.
- **Every send is a row in `node_configurations`**, keyed by the command's `id`, with the next
  revision for that node, above both the last one sent and the one the node reports, the sensor,
  lines, dead-man and board settings sent, and the outcome: `sent`, then `accepted` or `refused` (with the reason and each
  refused pin) from the node's `config/result`, or `no-answer` after 60 s, which a late answer
  still replaces. A result is matched by `id`, by its revision and by the node it came from. Saved before it is
  published, so a claim the node takes is always recorded. A send the broker does not confirm is
  kept as `no-answer` with that reason, since a publish that timed out may still reach the node,
  and its revision is never reused.
- **`configuration.isUpToDate`** is true once the node's hello names one of this server's sends by
  its `configId`, every device has a failsafe choice, the devices, sensor, dead-man and board settings still match that
  send, and the hello reports the dead-man sent. Adding or removing a device, changing a device's pin, `onLevel` or cut-off choice, or
  changing `sensorSettings`, `deadManS` or `boardSettings` makes it false again; a rename does not. Each database numbers its own sends, so after a
  failover and back the node may run another leader's send under the same revision; the `id` tells
  them apart, and a send whose answer was lost still counts once the node names it.
  `configuration.runningSend` is that send, so the web app can say what a new one changes.
- **`SETTINGS_NOT_APPLIED`** is kept on the node as `configuration.settingsProblem`. Only a hello
  that reports a revision, or one from a restarted agent (a new `bootId`), clears it. The node
  says hello with no revision while it runs on a fallback, and raises the alarm again straight
  after every hello, so a leader that was away when the node connected still hears it.

Each change republishes that node over `node:state`, and so does any device added, edited or
removed on it.

## Its board, and rebooting it

A Linux agent from contract 1.8 reports its `board` in its hello: model, header pins, I2C, 1-wire
and its pin, boot levels, and the probes it found. One installed from the package also takes
settings for it and can be rebooted.

- **`boardSettings` is what a person chose**, `{ isI2cOn, oneWirePin }`, set with
  `PUT /api/nodes/:id`. It goes out with the next configuration and comes into force at a reboot.
  `node.board` is what is running, so the two differ in between.
- **A bus and a relay never share a pin, whichever comes second.** Choosing a bus pin a device uses
  is refused with `409 PIN_NOT_AVAILABLE`, naming the device, and so is putting a device on a pin a
  bus holds: one chosen here, set by hand, or still running. A pin off this board's header, or
  1-wire on an I2C pin, is a `400`.
- **A node that takes none is never sent any.** An older agent, a MicroPython one, one run from
  `agent.toml` or deployed by hand reports no `takesSettings`; saving settings for it is a
  `409 CONFIGURATION_NOT_SENDABLE`, and `configuration.boardSettings` is `null`.
- **Every send asks for the boot levels to be written**, so a node whose lines were claimed before
  this gets them from one more send. Until then `isUpToDate` is false. A send that changes nothing in
  the boot file, such as one for a new dead-man alone, leaves the file as it is and needs no reboot.
- **On an agent rolled back to before contract 1.8** the choice is kept but left out of every send,
  as a dead-man is before 1.7, and does not make the node out of date. The boot file keeps the last
  block written. `configuration.strandedBootLevels` lists its levels, from the newest send with board
  settings that the node accepted or names in its hello, and is empty for a node that can write them
  or was never sent any. The node page warns from it, so see
  [Safety](../Safety.md#rebooting-a-node-from-the-web) before changing its lines.
- **`POST /api/nodes/:id/reboot` answers `202`** once the order is on its way. Its body is the
  `hostBootId` the page showed, `null` when the board named none; without one it answers `400`, and
  one from an earlier boot is refused with `NODE_NOT_REBOOTABLE`. It is refused too with
  `CONTROLLER_IS_FOLLOWER`, `NODE_NOT_ADMITTED`, `NODE_OFFLINE`, or `NODE_NOT_REBOOTABLE` for a node
  whose agent takes no reboot or that has not come back from the last. Each order is a row in
  `node_reboots`, and `node.lastReboot` says how it went: `ordered`, then `rebooted` once a hello
  names a new kernel boot, `refused` with the node's reason, or `no-answer` after 5 minutes. A late
  boot still turns that into `rebooted`. An order that never left the server, because it has no
  broker connection, is deleted; one the broker did not confirm is kept, since the node may still
  act on it.

**There is no `POST /api/nodes`.** A node comes into existence by announcing itself; the only thing a
human does is admit it. That asymmetry keeps the registry a record of what is actually on the
network rather than a wish list somebody typed.

`admit` is **idempotent** — a double-clicked button must not raise a 409 at an operator — and it is
also where the node gets its zone, because a node with no zone has nowhere to put its devices and no
`rules_config` to be evaluated against.

## Patterns to follow

### ✅ Ask the registry, don't re-derive the rule

```ts
if (!canAcceptCommands(device.node.status)) {
  throw new ConflictException({ code: ApiErrorCode.NodeNotAdmitted, ... });
}
```

### ✅ Return a reason, not a boolean, when the caller has to log it

```ts
type SampleResolution = { accepted: true; node: NodeEntity } | { accepted: false; reason: 'unknown-node' | 'pending' | 'disabled' };
```

Narrow it with `resolution.accepted === false`, not `!resolution.accepted` — the equality comparison
against the literal is what narrows the union under this TS config.

### ❌ Don't let a `hello` write a human-owned field

```ts
Object.assign(existing, { ...patch, status: NodeStatus.Admitted }); // ❌ the gate is now theatre
```

### ❌ Don't delete a node to reject it

Deleting cascades its readings away and it returns as `pending` on its next hello. `disable` is the
reject operation, and it keeps the history.

## Pitfalls

- **`hello` is not retained**, so subscribe before anything announces. The fake driver announces
  from `onApplicationBootstrap` because Nest runs every `onModuleInit` first — get this wrong and
  every hello is silently lost.
- **Postgres reorders `jsonb` keys**, so comparing `capabilities` with `JSON.stringify` reports a
  capability change on every restart. `node-registry.ts` compares key sets.
- **`board.hostBootId` is not `bootId`.** The first is the kernel's and changes when the board
  restarts; the second changes whenever the agent does.
- **A `null` `bootId`** is a row first seen before the column existed. Do not report a reboot you
  cannot prove — a lie in the log used to diagnose the next outage is worse than a missing line.
- **Discarded readings are logged once, then rate-limited.** A pending node produces ~8,640 discards
  a day; logging each would bury the WARN saying it needs admitting.
- **A node's `online` stays `true` after the server stops** in `fake` mode — there is no broker and
  no LWT. With a real broker the retained status resolves it on reconnect.

## `online` is derived, not just stored

The stored flag is set by a node's retained status and cleared by its last will. That is not
enough on its own: **a node that vanishes while the controller is down is never corrected**,
because nobody is connected to receive the will. Observed with three nodes still reported online
28 hours after they were last heard from.

So the flag is ANDed with evidence of life — `isNodeOnline` in
[../../apps/server/src/app/nodes/node-registry.ts](../../apps/server/src/app/nodes/node-registry.ts):

```
online = stored.online AND max(lastSeenAt, latestReadingAt) is within 5 minutes
```

Two things about it are easy to get wrong:

- **`lastSeenAt` alone will not do.** It only advances on an ONLINE transition, so for a node that
  has been connected all day it is the time it _connected_, not the time it was last heard. An age
  check on it alone marks a perfectly healthy node offline. A reading is the per-sample evidence,
  and unlike an in-memory timestamp it survives a restart.
- **It only ever narrows.** A node the registry already believes offline stays offline. Stale is
  not online.

`NodesService.countNodes()` applies the same rule in SQL, with `EXISTS` over the
`(node_id, created_at)` index rather than a `MAX()` across the table. The two must agree or the
health endpoint contradicts the nodes screen.

The window is 5 minutes: generous next to a 10 s sample interval and a ~45 s broker will, so a
WiFi blip does not flap the dashboard, while a node that genuinely vanished shows as gone within
minutes.

> [!note] Wanted: a retire / decommission flow
> `DELETE /api/nodes/:id` refuses anything that is not `pending`, and disabling does not make a
> node deletable either, so there is no supported way to take a node out of service. The guard
> itself is right — deleting an admitted node would take its devices with it, and one of those
> could be driving a relay.
>
> Agreed as wanted, deliberately deferred (2026-09-10). It is a design question rather than a
> missing endpoint, and the questions to answer first are:
>
> - What happens to the node's **devices**? Deleted, or orphaned and hidden? A device row is what
>   the interlock and the rules engine read.
> - What happens to its **readings**? They are the history behind every average on the node screen,
>   and retention already expires them on its own schedule.
> - Does retiring **drive its pins to their failsafe first**? Retiring a node that is holding a
>   burner on is the case that decides the whole shape.
> - Is it reversible? A node that re-announces after being retired should probably return as
>   `pending` rather than silently resuming.

## When to update this file

- The rule for deriving `online` changes, or its window does

- A status is added, or a transition changes
- `NodeCapabilities` gains a field
- The nodes API gains or loses an endpoint
- The ownership table above changes
