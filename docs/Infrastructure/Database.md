# Database

## What it is

Postgres 17 with TypeORM 0.3. Entities live beside the feature that owns them as
`app/<feature>/models.ts`; services own the queries. `synchronize` is **never** true — every schema
change goes through a reviewed migration.

Local development runs Postgres in Docker on port **5433**. Production on the Pi runs Postgres
**natively from apt** — see the pitfalls, this one has already cost 386 MB of history once.

## Key files

- [../../apps/server/src/app/zones/models.ts](../../apps/server/src/app/zones/models.ts)
- [../../apps/server/src/app/nodes/models.ts](../../apps/server/src/app/nodes/models.ts)
- [../../apps/server/src/app/devices/models.ts](../../apps/server/src/app/devices/models.ts)
- [../../apps/server/src/app/readings/models.ts](../../apps/server/src/app/readings/models.ts)
- [../../apps/server/src/app/app.module.ts](../../apps/server/src/app/app.module.ts) — the explicit entity list
- [../../apps/server/src/typeorm.config.ts](../../apps/server/src/typeorm.config.ts) — the standalone DataSource for the CLI

## The schema

```
zones ──┬── nodes ──┬── devices                     UNIQUE (node_id, gpio)
        │           ├── sensor_readings             UNIQUE (node_id, sensor_id, boot_id, node_seq)
        │           ├── sensor_calibrations         UNIQUE (node_id, sensor_id, metric)
        │           └── sensor_calibration_changes
        ├── devices (zone_id)
        └── zone_rule_changes
waiting_machines                                    UNIQUE (name), UNIQUE (code_hash)
```

FK creation order is `zones → nodes → devices → sensor_readings`.

### `zones`

The airspace, and the owner of `rules_config` (jsonb): a rule per role chosen from a fixed menu of
kinds, `enabledRoles`, the `sensorPolicy` default, and the zone's `daylight` window — see
[Rules and Climate](../Rules%20and%20Climate.md#a-zones-rules). It is validated on every evaluation. Operational policy that controls a heater lives server-side as data, never as consts
in the browser bundle where a stale cache could disagree about a setpoint.

### `nodes`

A wiring and transport identity. `slug` is unique and **immutable after admission** — it is the MQTT
topic segment and the broker ACL subject, so renaming it would orphan the node's whole topic
subtree. `display_name` is the editable one.

`capabilities` (jsonb) is what makes a node data rather than code: the pins it exposes, the sensors
it carries, whether it has an RTC. Nothing in the server may branch on `kind`.

`status` (`pending | admitted | disabled`) is the admission gate — see [Nodes](Nodes.md).
`online` and `last_seen_at` are driven by the retained LWT and persisted so the list view is one
query. `boot_id` changes on every restart of a node's agent, persisted so a bounce is detectable
across a restart of the _server_ too.

`sensor_settings` (jsonb) is the sensor the leader sends the node, checked against the agent's own
limits before it is saved. `takes_config` says whether the node takes settings from the leader.
`dead_man_s` is the dead-man a person chose, null for the agent's default, and `running_dead_man_s`
the one the node's hello last reported, null from an agent before contract 1.7.
`config_revision` and `config_id` are the revision and command id of the leader's configuration
its hello last named, both null when it runs none. `config_id` is what ties the node to a row of
`node_configurations`, since each database numbers its own revisions. `settings_problem` is its
last `SETTINGS_NOT_APPLIED`. See [Nodes](Nodes.md#configuring-a-node-from-the-web).

`board` (jsonb) is what the node last reported of its board, or null for one that reports none, and
`board_settings` (jsonb) the I2C and 1-wire choice a person made for it. See
[Nodes](Nodes.md#its-board-and-rebooting-it).

### `node_configurations`

Every configuration sent to a node, keyed by the command's `id`: the revision, the sensor and lines
sent, `dead_man_s` and `board_settings` (each null when it carried none), and the outcome (`sent`, `accepted`, `refused` with its reason and `refused_pins`, or
`no-answer`) with when it was sent and answered. `UNIQUE (node_id, revision)`, and it cascades
with its node. Kept whole, never pruned: a node gains a row only when a person confirms a send.

### `node_reboots`

Every reboot ordered, keyed by the command's `id`, with when it was ordered and the kernel boot id
the node had then. How it went is read from the node's `board` rather than stored. It cascades with
its node.

### `devices`

A relay-controlled thing. **Note what is not here: there is no `is_on` column.** On/off is derived
from `on_at > off_at`, and the anti-short-cycle interlock from `off_at + on_delay_duration`. See
`device-state.ts`.

- `UNIQUE (node_id, gpio)`, deliberately **not** unique on `gpio` alone — pin 17 on a Pi and pin 17
  on an ESP32 are different pins.
- `INDEX (zone_id, role)` because rules look devices up by `(zone, role)`.
- **No unique constraint on `role`.** Roles repeat, and all devices sharing one get the same
  decision, each still filtered by its own `rules_enabled`.
- `on_level` is a per-device column, not a constant: four relays are active-LOW, one active-HIGH.
- `on_when_cut_off` is whether the load runs while its node is cut off from the leader, nullable
  on purpose with no default: a person chooses it. It is stored as on or off, not as a level, so
  editing `on_level` keeps the load's choice; the line's failsafe level follows from both.
- `input_btu_per_hour` is the burner's nameplate gas input, nullable: null means it burns no
  propane, or the rating is not known yet. Only the propane estimate in
  [Reports](Reports.md#propane-used) reads it, never the rules.

### `pin_transitions`

Every observed change of a relay line, as the **node** saw it.

`devices` carries only the current `onAt`/`offAt`, so each change erases the one
before it. That is fine for the interlock, which only ever asks "how long since
this stopped" - but it meant the climate model had to be fitted by inferring
relay state from the CO2 curve that state was supposed to explain. Gross output,
transport lag and removal then could not be separated: the fit moved gross
between 88 and 118 ppm/min depending only on how the trajectory was anchored.

| column                         | why                                                                                                                                                                                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `node_id`, `pin`               | The physical fact. **Not** a foreign key: a device row can be renamed, re-bound or deleted, and the copper it pointed at still moved.                                                                                                |
| `level`, `known`               | `null` + `known = false` is unknown, which is not off.                                                                                                                                                                               |
| `energised`                    | What the level **meant**, resolved at write time. `onLevel` is editable per device - the MH light is active-HIGH on a board whose other four channels are active-LOW - so deriving this later would let an edit rewrite old history. |
| `device_id`, `role`            | The interpretation at the time. Nullable: BCM 12 drives nothing and BCM 16 is going dark, and both still report.                                                                                                                     |
| `observed_at` vs `recorded_at` | The node's clock, then ours. Aligning relay changes to 10-second readings needs the moment the relay moved, not when we heard.                                                                                                       |

What it does deliberately:

- **Written by its own subscription**, not by reconciliation. `DevicesService`
  returns early for pins it is mid-command on, so a logger wired in there would
  miss every _commanded_ change and keep only the autonomous ones.
- **Seeded from the table before deciding.** Retained `gpio/state` is
  republished by every node on every connect; without reading the last row
  first, a restart would write a transition where no relay moved.
- **A dropped node gets a row too.** When a node's offline status arrives, every pin of it whose last
  row is known gets an unknown row with reason `node-offline`, stamped at that moment. A node going
  offline sends no `gpio/state`, so otherwise its last state would run on until it reconnected.
- **A live report is never stale.** Only a retained replay can be older than the last row. A live
  report dated before it means the node's clock is behind (a Pi has no RTC), so it is recorded and
  filed at receipt, keeping history in order. Skipping it hid patji failing safe to ON after a
  reboot on 2026-11-18.

Not covered by the readings retention job. A reading is a measurement the
greenhouse will make again tomorrow; a transition happened once.

Read it back with `GET /api/devices/transitions?from=&to=&nodeId=&limit=`, which
is what `apps/sim/fit/fit_burner.py` consumes.

### `stale_sensor_periods`

Each stretch the rules ran a role on its `onStale` policy because its sensors were stale: `zone_id`,
`role`, the `policy` applied, `started_at`, and `ended_at`, null while still stale. Written on the
transition into and out of stale, never per evaluation, and by the leader only. A partial unique
index on `(zone_id, role) WHERE ended_at IS NULL` keeps one open period per role; `ON DELETE
CASCADE` from `zones`. Like `pin_transitions`, not covered by the readings retention job. The rules
for writing it are in [Reports](Reports.md#recording-stale-sensor-periods).

### `sensor_readings`

- `INDEX (created_at)` and `INDEX (node_id, created_at)`. The old schema had **no index on
  `created_at`** across 2.87M rows while every query ordered or filtered on it.
- `UNIQUE (node_id, sensor_id, boot_id, node_seq)` with `ON CONFLICT DO NOTHING` on insert, to
  absorb MQTT QoS-1 duplicates. A duplicate sample would mean a duplicate rules evaluation.
  **Scoped to the boot, not just the node:** a node's sequence counter restarts at 1 when its agent
  does, so a `(node, sensor, seq)` key silently swallowed every sample after a reboot until the
  counter passed its previous high-water mark. The symptom was indistinguishable from a stale
  sensor. `boot_id` is copied from `nodes.boot_id` at ingest and is also useful provenance — it says
  which run of which agent produced the row.
- `created_at` is **server-stamped on receipt** and is the authoritative time axis. `node_ts` is the
  node's own clock, diagnostic only — an ESP32 has no RTC.
- `co2` is nullable, and null means **unknown, never zero**.
- `temperature`, `humidity` and `co2` are the **calibrated** values, the ones the rules and every
  screen read. `raw_temperature`, `raw_humidity` and `raw_co2` keep what the sensor said, before
  its offset. Every new row fills them; null means the row was stored before raw values were kept,
  so a reader that wants the sensor's own value takes `COALESCE(raw_x, x)`. See
  [Readings](Readings.md#raw-and-calibrated).

### `sensor_calibrations`

One row per sensor and metric that carries an offset: `node_id`, `sensor_id`, `metric`
(`temperature`, `humidity` or `co2`), `additive_offset`, `method` (`same-medium` or `by-hand`) and
`set_at`. `UNIQUE (node_id, sensor_id, metric)`; `ON DELETE CASCADE` from `nodes`. Clearing an
offset deletes its row, so no row means no offset. The column says `additive_offset` because a
`gain` column may join it one day. Bounds are checked by the service, not the table:
`CALIBRATION_OFFSET_LIMITS` in `@tempestas/domain`.

### `sensor_calibration_changes`

An append-only log of every set and clear that moved an offset (saving the stored offset again
writes nothing): `node_id`, `sensor_id`, `metric`, `old_offset` and
`new_offset` (null for none), `method` and `changed_at`, with `INDEX (changed_at)`. It is written
in the same transaction as the row it describes, which is locked `FOR UPDATE` first so two writes
to one sensor cannot both read the same old offset. `ON DELETE CASCADE` from `nodes`. Like `pin_transitions`, not covered by the
readings retention job: a change happened once.

### `zone_rule_changes`

An append-only log of every rule template applied to a zone: `zone_id`, `template`,
`rules_config_before` (as it was stored, even a config the engine refused),
`rules_config_after`, `changed_from` and `changed_at`, with
`INDEX (zone_id, changed_at)`. `changed_from` is the request's source address as the server
sees it, since the controller has no sign-in to name a person by; no client-supplied name is trusted.
An apply that comes through the hub logs the hub's tailnet address, since the hub withholds
`X-Forwarded-For` from the leader, so that address names the hub, not a person.
It is written in the same transaction as the zone's new `rules_config`, with the zone row locked
`FOR UPDATE` first, so two applies cannot log the same "before". `ON DELETE CASCADE` from
`zones`, and never pruned. See [Rules and Climate](../Rules%20and%20Climate.md#rule-templates).

### `waiting_machines`

A machine added on the leader and not joined yet: `name`, `kind`, `created_at`, `expires_at`. Its row
goes when its node first says hello, its code expires unused, its login goes 15 minutes without a hello or it is cancelled, so the table is
usually empty and has no link to `nodes`.

- `code_hash` is the SHA-256 of the one-time code, and null once the code is used. The code itself
  and the broker password are never stored; see
  [Join codes](../Safety.md#join-codes).
- `code_used_at` claims the code, `login_made_at` records that the machine has its broker login, and
  `is_login_unsettled` that an exchange failed without saying whether a login was made.

- `replaces_node` is the owner's confirmation that the machine takes the place of the node with its
  name.

`waiting_boxes` is a view of this table under the name it had before. A server from before the rename
reads and writes through it when a rollback leaves that server on the newer schema; see
[When the revert itself fails](Deploys.md#when-the-revert-itself-fails). Nothing in this code uses the
view, and it is dropped with the [older join address](Nodes.md#the-older-join-address).

## Patterns to follow

### ✅ The service owns the query; the entity file owns the shape

```ts
constructor(
  @InjectRepository(NodeEntity) private readonly nodes: Repository<NodeEntity>,
) {}
```

There is no repository layer between the two — with this few entities it would be ceremony. The
boundary that matters is that nothing outside a service touches a repository.

### ✅ Register a new entity in both places

`app.module.ts`'s `entities: [...]` **and** the feature module's `TypeOrmModule.forFeature([...])`.
The list is explicit, not a glob: a webpack bundle has no directory to scan.

### ✅ Translate slug ↔ uuid explicitly at the service boundary

```ts
// `nodeId` on the wire is the node SLUG; the FK is the node's uuid.
const node = await this.nodes.findOne({ where: { slug: dto.nodeId } });
row.nodeId = node.id;
```

This bit once — hardware calls addressed to a uuid instead of a topic segment.

### ✅ Aggregate once for a list view

```ts
const counts = await this.devices.createQueryBuilder('d').select('d.nodeId', 'nodeId').addSelect('COUNT(*)', 'count').where('d.nodeId IN (:...ids)', { ids }).groupBy('d.nodeId').getRawMany();
```

`deviceCount` and `latestReadingAt` on the nodes list are two grouped aggregates, so the endpoint
stays three round-trips regardless of node count — not one query per node.

### ✅ Absorb a duplicate in the database, not with a read

```ts
await this.readings.createQueryBuilder().insert().values({ ... }).orIgnore().execute();
```

A `SELECT` then `INSERT` has a race. `orIgnore()` emits `ON CONFLICT DO NOTHING`; an empty
`result.raw` means the row already existed.

### ❌ Don't add a derived column

```ts
@Column({ type: 'boolean' }) isOn!: boolean;   // ❌
```

`isOn` is `on_at > off_at`. A stored flag is a second source of truth that will disagree with the
hardware exactly when it matters.

### ❌ Don't use `timestamp without time zone`

`pg` parses it as **local** time. Every timestamp column is `timestamptz`.

## Pitfalls

- **Mount the Postgres volume at `/var/lib/postgresql/data`.** The reference stack's compose file
  mounts `.dbdata:/var/lib/postgres` — a path Postgres ignores — which is how 386 MB of greenhouse
  history ended up living only in a container layer where it was nearly lost. On the Pi, Postgres
  is native apt for exactly this reason: one canonical data directory, no path to typo.
- **`docker exec` without `-i` does not forward stdin.** A heredoc of SQL silently never arrives and
  the command looks like it succeeded.
- **`node_seq` is a `bigint`**, which TypeORM represents as a **string** in TS. Insert
  `String(seq)`, not the number.
- **A NULL `node_seq` or `boot_id` defeats the dedupe** — NULLs are distinct in a unique index. That
  is why the MQTT contract asks every node for a `seq`, and why the registry records a `boot_id`
  from the first `hello`.
- **Deleting a node cascades its readings away.** `sensor_readings.node_id` is `ON DELETE CASCADE`,
  which is why only a `pending` node may be deleted; `disable` is the operation that means "stop
  trusting this" and keeps the data.
- **Devices are `ON DELETE RESTRICT` against their node**, so a node with devices cannot be deleted
  out from under them.
- **Retention has to be batched.** An unbounded `DELETE` of millions of rows locks an SD card for
  minutes. The old system had the retention command written but never scheduled.
- **`sensor_readings` is deliberately NOT partitioned.** Postgres requires a unique constraint on a
  partitioned table to include every partition key column, and adding `created_at` to the dedupe key
  destroys it — a redelivered duplicate is stamped with a different `created_at` and no longer
  conflicts. The dedupe is a correctness property and partitioning is an optimisation, so the
  dedupe wins. See [Readings](Readings.md#why-sensor_readings-is-not-partitioned) for the reasoning
  and the volume maths.

## When to update this file

- An entity, index or constraint is added or changed
- A schema decision is made that the DDL alone doesn't explain
- The local database's port or container name changes
