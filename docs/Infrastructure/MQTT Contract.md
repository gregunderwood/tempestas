# MQTT Contract

## What it is

The wire protocol between the server and every node. It is deliberately plain JSON on plain topics
so that a 60-line Python script can speak it and a human can drive it by hand from `mosquitto_pub` —
which is why it is **not** `@nestjs/microservices`, whose envelope and pattern routing would make
both of those impossible.

The contract is code, in [../../libs/domain/src/lib/hardware/mqtt-contract.ts](../../libs/domain/src/lib/hardware/mqtt-contract.ts),
including the QoS and retain flags as a const object — so they cannot drift into folklore.

> [!note] Status
> Built, phase 7. [`MqttHardwareService`](../../apps/server/src/app/hardware/mqtt-hardware.service.ts)
> is the driver; everything decidable without a socket is in
> [`mqtt-codec.ts`](../../apps/server/src/app/hardware/mqtt-codec.ts) as pure functions. Verified
> end to end against a real Mosquitto with [`tools/virtual-node.cjs`](../../tools/virtual-node.cjs).

## Key files

- [../../libs/domain/src/lib/hardware/mqtt-contract.ts](../../libs/domain/src/lib/hardware/mqtt-contract.ts) — topics, payloads and `mqttQos`
- [../../apps/server/src/app/hardware/hardware.service.ts](../../apps/server/src/app/hardware/hardware.service.ts) — the abstract seam every consumer injects
- [../../apps/server/src/app/hardware/fake-hardware.service.ts](../../apps/server/src/app/hardware/fake-hardware.service.ts) — the simulator that implements it

## The topics

```
tempestas/v1/node/{nodeId}/hello                      node→server  QoS1  retain=false
tempestas/v1/node/{nodeId}/sensor/{sensorId}/sample   node→server  QoS0  retain=false
tempestas/v1/node/{nodeId}/gpio/set                   server→node  QoS1  retain=FALSE ← hazard
tempestas/v1/node/{nodeId}/gpio/state/{pin}           node→server  QoS1  retain=true
tempestas/v1/node/{nodeId}/gpio/result                node→server  QoS1  retain=false
tempestas/v1/node/{nodeId}/control/heartbeat          server→node  QoS0  retain=false
tempestas/v1/node/{nodeId}/alarm                      node→server  QoS1  retain=false
tempestas/v1/node/{nodeId}/update                     server→node  QoS1  retain=FALSE ← hazard (1.1)
tempestas/v1/node/{nodeId}/update/status              node→server  QoS1  retain=false  (1.1)
tempestas/v1/node/{nodeId}/config                     server→node  QoS1  retain=FALSE ← hazard (1.5)
tempestas/v1/node/{nodeId}/config/result              node→server  QoS1  retain=false  (1.5)
tempestas/v1/node/{nodeId}/reboot                     server→node  QoS1  retain=FALSE ← hazard (1.8)
tempestas/v1/node/{nodeId}/status                     node LWT     QoS1  retain=true
tempestas/v1/server/status                            server LWT   QoS1  retain=true
tempestas/v1/server/hello-request                     server→node  QoS1  retain=false  (1.3)
```

`{nodeId}` is the node's **slug**, which is also its broker ACL subject. The server subscribes to
`tempestas/v1/node/+/#` to catch every node at once.

## The four rules of the contract

These are protocol requirements, not implementation preferences, and every change to
`mqtt-contract.ts` must keep them. Full reasoning in [Safety](../Safety.md).

1. **Commands are never retained** — and the retain flag alone does **not** enforce it. See
   [the retained-command trap](#the-retained-command-trap) below, which is the most important thing
   on this page.
2. **Stale is not off.** A node's LWT makes its pins `unknown`, not `0`.
3. **The server has an LWT too**, so every node knows when the brain dies. Nodes log it and hold:
   a deploy restarts the server, and the dead-man fails them safe if it does not come back.
4. **Levels, not on/off.** The wire carries electrical levels only; the server owns the
   active-high/active-low translation. The single exception is a node's configured **failsafe
   level**, which must live on the node — when the server is gone there is nobody to ask what
   "safe" means.

## Versions

The contract is versioned `major.minor`, declared once as `MQTT_CONTRACT_MAJOR` and
`MQTT_CONTRACT_MINOR` in `mqtt-contract.ts` and mirrored by both agents' `contract.py`; the
contract-match tests fail if they drift.

| Bump      | Means                                          | A node on a different one                   |
| --------- | ---------------------------------------------- | ------------------------------------------- |
| **Major** | Something removed, renamed or reshaped         | Refused, as `contractVersion` always was    |
| **Minor** | Additions only: an optional field, a new topic | Works; the newer side's additions go unused |
| **Patch** | A fix inside one agent, no contract change     | Works                                       |

Removing `gpio/sync` took no bump. No server ever published it and no agent ever acted on it, so
no node on any version sees a change on the wire.

**A minor bump never makes a field required.** The side that receives an addition must behave
sensibly without it, because a node on the previous minor will not send it. That is the whole
promise of a minor; break it and the bump was a major.

Each agent reports `agentName` (`agent-linux`, `agent-micropython`) and an `agentVersion` of
`<major>.<minor>.<patch>`, and declares `contractMinor` in its capabilities. The Hardware page shows a
node whose minor differs from the server's as behind or ahead; it does not degrade health.

An agent's minor says what it accepts, not what its mirror knows. It raises its minor only once it
handles that minor's commands, so it may sit behind `MQTT_CONTRACT_MINOR` but never ahead, and the
contract-match tests allow exactly that. A node on minor 1 or later takes `update`, and one on
minor 5 or later takes `config`. One on minor 7 or later takes a dead-man in it. `boardSettings` and
`reboot` came with minor 8, but the minor is not enough for those: the server believes a hello's
`board` only from minor 8, and sends them only when that `board` says the node takes them.

The patch counts that agent's commits since the contract version last changed, including its list
of files to ship, `agent-files.sh`, so every change to what an agent runs raises it, in order,
without bumping it by hand. That only holds for released code, so
anything else is marked: [tools/describe-agent-version.sh](../../tools/describe-agent-version.sh)
builds the version, and the deploy scripts stamp it.

| Deployed from            | Reports                   |
| ------------------------ | ------------------------- |
| `origin/main`, clean     | `1.0.4`                   |
| A `vX.Y.Z` tag on `main` | `1.0.4`                   |
| Any other commit         | `1.0.4-dev+ecdbbe7`       |
| With uncommitted changes | `1.0.4-dev+ecdbbe7.dirty` |

A `-dev` version is never released code, and its commit is how to find what is on the node.

An agent older than contract 1.0 sends neither field: it shows the bare version, and an absent
`contractMinor` reads as 0.

## Payloads

Every payload extends `MqttEnvelope`:

```ts
interface MqttEnvelope {
  schema: string; // "name/major" — consumers reject an unknown major loudly
  node: NodeId;
  ts: string; // ISO-8601 with offset
  seq?: number;
}
```

- **`hello`** — `kind`, `agentName`, `agentVersion`, `capabilities`, `bootId`, and from 1.4
  `environment`, the name of the environment the node belongs to (absent means `production`). A
  server refuses a node whose environment is not its own, readings and all; see
  [Safety](../Safety.md#only-production-reaches-real-equipment). The only channel that carries
  capabilities, which is why an unknown slug can register from a `hello` but not from a status
  message. From 1.5 it also carries `configRevision` and `configId`, the revision and command `id`
  of the leader's configuration the node runs, both `null` when it runs from `agent.toml`, bare,
  or on saved settings it could not wholly apply. Each leader numbers its own revisions, so only
  the `id` says whose they are. It carries `takesConfig` too, true when the node takes its
  settings from the leader, so the leader offers its pins only to a node that will claim them.
  See [Nodes](Nodes.md). From 1.6 it carries `updatesThrough`: `apt` for an agent installed from
  the package, `bundle` for one on a release layout, `hand` for neither. An agent before 1.6 says
  nothing, and is offered bundles as before. From 1.7 it carries `deadManS`, the seconds without a
  controller heartbeat after which the node fails its lines safe, `null` when it runs none that ends.
  From 1.8 a Linux node's hello carries `board`: its
  model and header pins, whether it takes settings and a reboot (`takesSettings`, `takesReboot`),
  the kernel's boot id, which buses are on and which were set by hand, the boot levels in force,
  those for the next boot and the pins of those set by hand (`bootLevelPinsSetByHand`), whether a
  reboot is needed, why its boot file was not written, the 1-wire probes it found with their
  temperatures, and its answer to the last `reboot`. All of it is optional, and it says hello again
  when any of it changes, a probe by half a degree.
- **`sample`** — per-measurement `{ value, valid, unit, reason? }` plus a `sensorStatus`. A node
  reports `valid: false, value: null` and **never** substitutes a last-known-good value.
- **`gpio/set`** — `id`, `issuedBy`, `expiresAt`, and `lines: [{ pin, level, label? }]`.
- **`gpio/sync`** — removed. It was to carry a node's full desired state, but the server never
  sent one and neither agent applied one. Nothing sends a node the state it should be in; known
  state comes back through `gpio/state`, as
  [Level-triggered, not edge-triggered](#level-triggered-not-edge-triggered) describes. An agent
  from before the removal still subscribes to it, which is harmless: nothing publishes there.
- **`gpio/state/{pin}`** — `level` and a `known` flag. Retained, so a reconnecting server learns the
  world without commanding it. A node clears it, with an empty retained message, for a line its
  new settings no longer claim; the server then forgets that pin's last level, and never warns
  about the empty payload, which arrives without the retain flag to a subscriber already connected.
- **`gpio/result`** — per-line `requested` / `readback` / `ok`. A `setPin` resolves only on a
  successful readback; the caller must not persist a state change otherwise.
- **`control/heartbeat`** — `controller` and `epoch`, every 5 s from the leader to every node it
  has heard from. A node binds to the controller that heartbeats at it and counts heartbeats for
  its dead-man. From 1.2 it also carries `agentVersion`: the version in the last `hello` the server
  accepted from that node, or `null` if it has accepted none. Accepted means the node registry has
  stored it, not just that it arrived. A Linux agent's update gate passes only on its own version,
  so a release whose `hello` the server refuses is rolled back. A heartbeat without the field comes
  from a server before 1.2, and the gate takes it only until some heartbeat has carried the field.
  The field names a version, not a particular `hello`, and the server keeps it in memory: it is
  `null` again after a restart until each node says `hello`, and stays after a node is deleted.
- **`alarm`** — an `AlarmCode` plus severity. Never retained: a retained alarm resurrects a cleared
  fault.
- **`update`** (1.1) — `id`, `issuedBy`, `expiresAt`, `app`, `version`, and either
  `manifestUrl` and `manifestSha256` for a bundle, or from 1.6 `through: "apt"`. Tells a node to
  install a version of its own agent. See [the update command](#the-update-command).
- **`update/status`** (1.1) — the command's `id`, a `state` and an optional `reason`. Not retained:
  the server keeps the history, and a retained `healthy` would describe an update long gone.
- **`config`** (1.5) — `id`, `issuedBy`, `expiresAt`, the leader's `revision`, a `sensor` and the
  `lines` with their failsafe levels, from 1.7 an optional `deadManS` and from 1.8 an optional
  `boardSettings`. The node's whole configuration, replacing the last. See
  [the config command](#the-config-command).
- **`reboot`** (1.8) — `id`, `issuedBy`, `expiresAt`. Restarts the node's board, once per `id`. See
  [the reboot command](#the-reboot-command).
- **`config/result`** (1.5) — the command's `id` and `revision`, `accepted`, and when refused a
  `reason` and `refusedPins: [{ pin, reason }]`. Saved settings the node could not wholly apply
  at start are raised as `SETTINGS_NOT_APPLIED` straight after every hello.
- **`server/hello-request`** (1.3) — `requestedBy`, the asking server's controller id, for whoever
  watches the bus. Every node answers a live one with its `hello`, followed only by
  `SETTINGS_NOT_APPLIED` while it runs on a fallback: no line moves, no binding changes. A
  follower publishes it once its subscribe is acknowledged, on every connect, because it may not
  speak on `server/status`. The leader never needs it: its `online` already draws the hellos. A
  node ignores a retained one, which is the broker's replay on its own connect and already
  answered by its announce, and an empty one. There is no rate limit: only a server
  credential may publish it, and a server asks once per broker connect, so the worst case is one
  hello per node per reconnect, every 2 s. A node before 1.3 never subscribes, so a follower learns
  of it as before, only when it reconnects or the leader next announces `online`.

## The update command

Added in contract 1.1, so a 1.0 node never subscribes to it and simply never answers. It can replace
the code on a node that drives a burner relay, so it is a command in every sense `gpio/set` is: the
server is its only legitimate publisher, it expires, and it is never retained.

```ts
interface UpdateCommandFields extends MqttEnvelope {
  id: string;
  issuedBy: string;
  expiresAt: string;
  app: AgentApp; // 'agent-linux' | 'agent-micropython'
  version: string; // <contract major>.<contract minor>.<patch>, with -dev+<commit> for a bench build
}

interface BundleUpdateCommandPayload extends UpdateCommandFields {
  through?: 'bundle'; // absent before 1.6
  manifestUrl: string; // http(s)
  manifestSha256: string; // 64 lowercase hex digits
}

// 1.6: the version only; apt checks the mirror's signed index and each package's hash.
interface AptUpdateCommandPayload extends UpdateCommandFields {
  through: 'apt';
}
```

A node judges it in the same order as `gpio/set`, and answers a refusal in one of three ways.
[`judgeUpdateCommand`](../../libs/domain/src/lib/hardware/update-command.ts) is the reference, and
each agent's own judge must agree with its spec.

| Refusal                                        | Answer                                  |
| ---------------------------------------------- | --------------------------------------- |
| empty payload (a retained clear)               | logged only                             |
| retain flag set                                | alarm `RETAINED_COMMAND_DROPPED`        |
| not JSON, or an unknown schema major           | logged only                             |
| no controller bound yet                        | logged only                             |
| `issuedBy` ≠ bound controller                  | alarm `CONTROLLER_CONFLICT`             |
| clock not set yet (the Pico, before NTP)       | logged only                             |
| past `expiresAt`                               | alarm `COMMAND_EXPIRED`                 |
| missing or unparseable `expiresAt`, or no `id` | logged only                             |
| `app` is not the agent this node runs          | `update/status` `failed`, with a reason |
| `version` is for another contract major        | `update/status` `failed`, with a reason |
| a non-http(s) `manifestUrl`, a malformed hash  | `update/status` `failed`, with a reason |
| an unknown `through`                           | `update/status` `failed`, with a reason |

These are the `gpio/set` rules with one difference: a node with no bound controller yet takes
`gpio/set` from any issuer, but refuses every `update`. Replacing code can wait the few seconds until
the first heartbeat binds the node, and in that window the broker ACL would otherwise be the only
guard. The unset-clock row is the Pico's own guard, checked before expiry: the reference judge
always has a time, so it has no such case. The last three come from the server, which needs to
hear why its update went nowhere. A node never crosses a contract major on its own: that needs
the server to move first.

Integrity rests on two hashes: `manifestSha256` arrives in a command only the server can publish,
and the manifest it pins carries a sha256 for every file. The bundles are not signed. How the server
builds and serves them is in [Deploys](Deploys.md#agent-release-bundles).

An apt update carries no hash: the node asks its root upgrade unit for that version of
`tempestas-agent`, and apt installs it only from an index signed by the release key, with every
package matching its hash ([Upgrades](Upgrades.md)). Whether a node can take each kind is its own
call once the order is judged: an agent installed from the package refuses a bundle, and one that
was not refuses an apt update, each with `failed` and a reason. The server sends each node only the
kind its `hello` names.

Once accepted, the node reports its progress on `update/status`, keyed by the command's `id`:

```
downloading → verifying → installing → restarting → healthy
                                                  ↘ rolled-back
                       any step                   → failed
```

`rolled-back` means the new version was installed and did not come up healthy, so the previous one
is running again. `failed` means it never got that far and nothing changed. Both carry a `reason`.

`healthy`, `rolled-back` and `failed` are final: a node sends one of them per `id`, and never acts
on that `id` again, even after a refusal that would pass later, such as another update in progress;
the server retries with a new `id`. A node may repeat the same final state when it could not tell
whether the broker took it, and the server ignores any status for an update it already holds as
final.

The server sends an `update` only when someone presses the button on the node page, and keeps
every status it hears against that `id`. How it decides when to send one, and what it shows, is in
[Nodes](Nodes.md#updating-a-node-from-the-web).

A node installs every file the manifest lists at its path, with one exception. A MicroPython bundle
carries every board under `boards/`, and the node also installs `boards/<its board>.py` as
`board.py`, which is what the code imports, as the hand deploy does. Without it, a fix to a board
file would report the new version while the old pins still run.

## The config command

Added in 1.5, so a node's sensor and relay lines can be set from the leader rather than by editing
a root-owned file on the machine. It claims pins, so it is guarded like `gpio/set` and `update`, with
refusals of its own:

```typescript
interface NodeConfigPayload extends MqttEnvelope {
  id: string;
  issuedBy: string; // the bound controller, or the node refuses it
  expiresAt: string;
  revision: number; // the leader's count, reported back in hello with this id; the node does not order by it
  sensor: { kind: 'none' | 'scd4x' | 'ds18b20' | 'simulated'; sensorId?; sampleIntervalS?; temperatureOffsetC?; altitudeM?; probes? };
  lines: { pin: number; failsafe: 0 | 1 }[]; // no default level: the person chooses it
  deadManS?: number; // 1.7: 30 to 900 whole seconds; absent for the agent's default
  boardSettings?: { isI2cOn: boolean; oneWirePin: number | null }; // 1.8, only to a node that takes it
}
```

| The node receives                                                                                                                                        | It answers                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| a retained one, an expired one, a foreign `issuedBy`                                                                                                     | the alarm `gpio/set` would raise                               |
| one with no `id` or `expiresAt`, or a revision that is not a positive whole number                                                                       | nothing: it is logged and dropped                              |
| one before any controller is bound                                                                                                                       | nothing: it waits, like `update`                               |
| one while `agent.toml` configures it                                                                                                                     | `config/result` refused: `agent.toml` wins                     |
| a pin off the header (BCM 2–27), BCM 2 or 3 while I2C is on or for an SCD4x, the 1-wire pin while 1-wire is on or for a DS18B20, a pin twice             | `config/result` refused, naming each pin                       |
| a line with no failsafe level, an unknown field in the sensor, a probe or a line, a value `agent.toml` would refuse                                      | `config/result` refused, with a reason                         |
| `boardSettings` on a node with no helper, with an unknown field, or a 1-wire pin off the header, on I2C's pins or on a claimed line                      | `config/result` refused, with a reason                         |
| one it accepts                                                                                                                                           | saves it, `config/result` accepted, restarts                   |
| settings it already runs, whatever their revision                                                                                                        | `config/result` accepted, revision and id recorded, no restart |
| a change within 75 s of its last restart into the leader's settings                                                                                      | `config/result` refused: send it again later                   |
| a `deadManS` that is not a whole number from 30 to 900                                                                                                   | `config/result` refused, with a reason                         |
| a sample interval outside 5–15 s, an offset or altitude out of bounds, a `sensorId` that is not a topic segment, a simulated sensor on a production node | `config/result` refused, with a reason                         |

⚠ **An unknown field at the top level is ignored, not refused.** Only the fields inside the sensor, its
probes, each line and `boardSettings` are checked for ones the agent does not know. So an agent on 1.5 or 1.6 sent a
`deadManS` answers `accepted` and goes on failing safe after 30 s. Nothing it sends would show that,
so the leader sends the field only to a node whose `contractMinor` is 7 or more, and any later
addition at the top level needs the same gate. `boardSettings` has it: one on 1.7 would answer
`accepted` and write no boot file.

The Linux agent saves an accepted configuration in `/var/lib/tempestas/agent/node-config.json`,
whole or not at all, and restarts to apply it. At every start it reads `agent.toml` if there is
one, else the saved configuration, else starts bare, so with the server down a reboot still claims
the saved lines at their failsafe levels. A node deployed by hand runs with `--config`, which
refuses the leader's configuration outright.

With `boardSettings` in it, an accepted configuration also has the node's root helper write the
buses and each line's failsafe level into the boot file, even when the node already runs those
settings. When the file already says all of it, as when only the dead-man changed, the helper writes
nothing and no reboot is needed. Accepted means saved: whether the boot file was written comes in the hello's `board`.
Without the field, as from an older leader, the boot file is left alone.

## The reboot command

Added in 1.8, since a bus or a boot level comes into force only when the board starts:

```typescript
interface RebootCommandPayload extends MqttEnvelope {
  id: string; // carried out once, however often it arrives
  issuedBy: string; // the bound controller, or the node refuses it
  expiresAt: string;
}
```

A retained, expired or foreign one raises the alarm `gpio/set` would, and one before any controller
is bound is dropped. The node answers in the hello's `board.rebootAnswer`, `{ id, accepted, reason? }`,
and it is the boot id in the next hello that shows it rebooted. What it refuses, and why, is in
[Safety](../Safety.md#rebooting-a-node-from-the-web). A MicroPython node never subscribes.

## The retained-command trap

⚠ **Found by testing phase 7 against a real broker, not by reading the spec.** A retained
`gpio/set` was published while the server and the node were both already connected. Both received
it with **`retain=0`**, the node obeyed it, and it stayed retained on the broker to replay on every
future reconnect.

The cause is in the MQTT specification: a delivered PUBLISH carries the retain flag **only when it
is delivered because of a new subscription**. Published to an existing subscriber it is
indistinguishable from a legitimate command. So "drop anything with the retain flag" catches the
replay-on-reconnect case and nothing else.

What actually defends the burner, in order of strength:

| Layer                                                       | Stops                      | Status                              |
| ----------------------------------------------------------- | -------------------------- | ----------------------------------- |
| Broker ACL — only the server may publish commands           | delivery at all            | **phase 12**                        |
| Ownership check — `issuedBy` must be the current controller | obeying a foreign command  | node: **phase 8**; server: **done** |
| `expiresAt` on every command                                | a late or replayed command | done                                |
| `cleanStart` on both ends                                   | a queued session replaying | done                                |
| Retain-flag drop                                            | replay on reconnect        | done                                |

The server now treats **any** command it did not issue as `CONTROLLER_CONFLICT`, whatever the retain
flag says, logs it at ERROR, and **clears the retained slot** by publishing a zero-length retained
payload. It cannot stop the delivery — that is the ACL's job — but it stops the message lurking.

## Required agent behaviour

A node is not free to interpret this contract loosely. These are obligations, and the virtual node
in `tools/` implements all of them as a reference:

- **Refuse a command whose `issuedBy` is not the controller you are bound to**, and alarm
  `CONTROLLER_CONFLICT`. This is the layer that stops a foreign command being obeyed.
- **Drop any inbound command carrying the retain flag** and alarm `RETAINED_COMMAND_DROPPED`.
- **Refuse a command past its `expiresAt`** and alarm `COMMAND_EXPIRED`.
- **Apply all three to `update` as well** (1.1), refuse every update until a controller is bound,
  and refuse an update for another `app` or another contract major with an `update/status` of
  `failed`.
- **Say `hello` on a live `server/hello-request`** (1.3), and ignore a retained or empty one.
- **Apply the same three checks to `config`** (1.5), refuse it until a controller is bound, and
  refuse any pin the board may not give up, as [the config command](#the-config-command) lists.
- **Ignore an empty command payload.** A zero-length payload is how a retained command is cleared;
  parsing it throws, and reacting to it creates a publish loop.
- **Publish `status: offline` (retained) before a clean shutdown.** MQTT **suppresses the will on a
  graceful DISCONNECT**, so the LWT covers a crash or a network drop but _not_ an orderly stop. A
  node that exits cleanly without doing this is left looking online forever. (Also verified the hard
  way: a `client.end()` in testing fired no will at all.)
- **Enforce your own dead-man locally**, counting server heartbeats. It has to work when the brain
  is gone entirely.

## Level-triggered, not edge-triggered

The rules engine is level-triggered against the device row. Every **10 s** it decides each role and
drives any rules-enabled device whose row disagrees with the decision; a device already where the
rule wants it gets no command. The row follows the hardware, because every `gpio/state` a node
reports corrects it ([Safety](../Safety.md#3c-the-hardware-wins-and-the-disagreement-alarms)). Each
agent republishes every managed line as it connects, and a restarting server reads the retained
ones. So a failed command is tried again on the next tick, and a line a node changed on its own, by
a reboot or a dead-man trip, is driven again on the first tick after its report lands if the rule
still wants it otherwise and its cooldown allows. It is the rule deciding again from the truth, not
the hardware being made to match an old row. This is what eliminates both the old system's ~43,000
loopback HTTP POSTs a day _and_ its silent DB↔hardware divergence.

Nothing drives a device again when the rule has no say: a device with `rulesEnabled` off, or a
decision in the dead band. After a node reboot or a dead-man trip it stays at the failsafe level the
node chose, its row says so, and only a person or the next decisive rule changes it.

The 5 s heartbeat carries no pin state: it names the controller a node obeys and feeds the node's
dead-man. Only one controller may hold it — `epoch` is how a second controller takes over cleanly.

## Patterns to follow

### ✅ Build a topic from `mqttTopics`, never a template literal

```ts
import { mqttTopics, mqttQos } from '@tempestas/domain';
client.publish(mqttTopics.gpioSet(slug), payload, mqttQos.gpioSet);
```

Passing `mqttQos.gpioSet` rather than `{ qos: 1, retain: false }` is what keeps the retain flag from
being retyped wrongly at a call site.

### ❌ Don't import `mqtt` outside `app/hardware/`

The whole application is buildable and testable without a broker because of that one rule.

### ❌ Don't change a field without bumping the version

An optional addition is a contract minor. Removing, renaming or reshaping a field, or making one
required, is a major, and bumps the payload's `schema` with it: consumers reject an unknown major
loudly. A silently-changed payload is how a Python agent and a TypeScript server end up disagreeing
at 2 a.m.

## Verifying it by hand

The highest-value single check in the plan (phase 7):

```bash
mosquitto_sub -v -t 'tempestas/v1/node/+/#'          # watch the whole bus

# toggle a device in the API, confirm a NON-retained gpio/set appears
# hand-publish a sample, watch it persist → evaluate → push over the socket

mosquitto_pub -r -t 'tempestas/v1/node/elantris/gpio/set' -m '{...}'   # MUST be dropped + alarmed
```

## Pitfalls

- **`hello` is not retained.** A late subscriber never sees it, so the server cannot assume it has
  met every node — nodes re-announce on their own connect, whenever `server/status` turns
  `online` (a live publish, not the retained replay), and on a live `server/hello-request`. The
  fake driver deliberately reproduces this by announcing from `onApplicationBootstrap` rather than
  at construction. The leader announces `online`, and a follower asks for hellos, only after the
  broker acknowledges its subscribe to `tempestas/v1/node/#`, so the answering hellos cannot reach
  the broker ahead of it. The leader announces `online` again, once per node per connect, for a
  node it has known for 60 s without a hello, as no command goes to a node before its hello.
- **A retained `status` for an unknown slug arrives before that node's `hello`.** Ignore it; do not
  half-create a node from it.
- **Per-node credentials and ACLs are not optional.** Any MQTT client can otherwise publish as any
  node, and an MQTT write goes straight to a GPIO pin and a propane burner. Restrict each node to
  `tempestas/v1/node/{its own slug}/#`.
- **QoS 0 for the heartbeat is deliberate.** A missed heartbeat must _look_ missed, not be
  redelivered late.

## Broker credentials and ACLs

The broker refuses anonymous clients and scopes every credential to its own topics. The files are
[../../apps/broker/mosquitto/tempestas.conf](../../apps/broker/mosquitto/tempestas.conf) and
[../../apps/broker/mosquitto/tempestas.acl](../../apps/broker/mosquitto/tempestas.acl); the
reasoning and the identity table are in
[Safety](../Safety.md#authentication-is-an-interlock-not-security).

What this means for anything speaking the contract:

- **A node may not publish another node's topics**, so `node` in a payload can be trusted to match
  the topic it arrived on. That is an ACL guarantee, not a parsing one.
- **A node may not publish `gpio/set`, `update`, `config` or `reboot` at all**, including to itself. The `issuedBy`
  ownership check still runs, because the ACL is one broker's configuration and the check is the
  contract.
- **Only `tempestas-server` may publish `update`, `config` or `reboot`**, and a node may publish only its own
  `update/status` and `config/result`.
- **Only `tempestas-server` may publish `server/status`**, so another node cannot fake the server's
  LWT. Of the servers, only the leader does: a follower publishes neither the will nor an explicit
  `online` or `offline`. See [Multi-Controller](../Multi-Controller.md).
- **Only a server credential may publish `server/hello-request`**, the follower's included, and
  every client may read it. The read is a `pattern` line, so a new node block need not repeat it:
  the request commands nothing, and the answer is a `hello` the node may send anyway.
- **Read and write are separate grants.** A credential that publishes samples cannot subscribe to
  them - which is why a logger needs its own read-only identity rather than borrowing a node's.

> [!warning] Verifying an ACL
> A publish denied by an ACL is **silent at QoS 0** - no error, no disconnect, indistinguishable
> from success. Test with `mosquitto_pub -q 1 -V 5 -d` and read the `PUBACK` reason code: `RC:0` or
> `RC:16` is accepted, `RC:135` is Not authorized.

Reload after an ACL edit with `sudo systemctl reload mosquitto`; a restart is not needed.

### The environment marker

`tempestas/v1/broker/environment` is not a node topic. A virtual environment's broker carries it
retained, naming that environment, `{"schema":"brokerEnvironment/1","environment":"staging"}`. It
is written by an identity only that broker has, `tempestas-<name>-broker`, and a virtual server
will not start on a broker whose marker does not name its own environment. No production identity
may write that topic, so a real broker can never carry a marker. Some may read it
(`tempestas-observer`, and on a packaged system `tempestas-follower-server`, read `tempestas/v1/#`),
so a virtual server given their copied credentials subscribes on a real broker and is refused when
no marker arrives. Never grant `write` or `readwrite` on a pattern that covers it in
`tempestas.acl`; a spec fails if one does. The grants live in
[../../tools/sandbox/conf/virtual-environment.acl](../../tools/sandbox/conf/virtual-environment.acl),
which the sandbox fills in with its name and appends to the production ACL; never copy them into
`tempestas.acl`.

## When to update this file

- A topic, payload field or QoS/retain flag changes (change `mqtt-contract.ts` first — this doc
  describes it, not the other way round)
- An MQTT identity is added, or an ACL grant changes
- A new alarm code is added
- The contract major version moves
