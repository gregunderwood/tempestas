# Site Snapshots

## What it is

One file that holds what a real site runs: its zones with their `rules_config`, its nodes with
their capabilities and admission state, its devices with pins, roles and polarity, each sensor's
calibration offsets with every change to them, and the last 14 days of sensor readings and pin
transitions. A virtual environment starts from one, so it is built from the site
rather than from hand-kept SQL and wiring files that drift.

A snapshot holds real site data. It is written to `snapshots/` at the repo root, which is
gitignored, and is never committed. The one snapshot in the repo,
[../../tools/sandbox/sample-site.jsonl.gz](../../tools/sandbox/sample-site.jsonl.gz), is made up:
three invented nodes and generated readings, written by
[../../apps/sim/src/tempestas_sim/sample_site.py](../../apps/sim/src/tempestas_sim/sample_site.py).

## Key files

- [../../tools/site-snapshot.sh](../../tools/site-snapshot.sh) — restores a backup into a throwaway Postgres and writes the snapshot
- [../../apps/server/src/site-snapshot/snapshot-tables.ts](../../apps/server/src/site-snapshot/snapshot-tables.ts) — every table and column a snapshot reads, and every one it leaves out
- [../../apps/server/src/site-snapshot/site-snapshot.ts](../../apps/server/src/site-snapshot/site-snapshot.ts) — the read-only export
- [../../apps/server/src/site-snapshot/site-snapshot.postgres.ts](../../apps/server/src/site-snapshot/site-snapshot.postgres.ts) — the export and the secret-column check against real Postgres
- [../../apps/server/src/site-snapshot/load-site-snapshot.ts](../../apps/server/src/site-snapshot/load-site-snapshot.ts) — loads one into a virtual environment's fresh database
- [../../apps/sim/src/tempestas_sim/environment_plan.py](../../apps/sim/src/tempestas_sim/environment_plan.py) — the world's fixtures and sensor positions, and one agent per node, from one

## Taking one

```bash
ssh elantris sudo cat /var/backups/tempestas/tempestas-<time>.dump > snapshots/tempestas-<time>.dump
tools/site-snapshot.sh snapshots/tempestas-<time>.dump elantris --server-version "$(ssh elantris cat <release>/product-version)"
rm snapshots/tempestas-<time>.dump
```

The script starts a `postgres:17` container on this machine, restores the dump with `--no-owner`,
writes `snapshots/<controller>-<UTC time>.jsonl.gz` and removes the container. It never connects to the
controller. `--days` changes the window (default 14). `--server-version` is optional: a backup does not
record which release wrote it, so without it the header says `null`; a release's
`backup-before-migrations` and `product-version` files pair the two up.

The backups live in `/var/backups/tempestas`, mode 0700 and owned by `postgres`, so copying one
needs sudo on the controller; streaming it through `sudo cat` keeps it from ever sitting anywhere
readable on the controller. Delete the copy once the snapshot is written: unlike the snapshot, the dump
holds every column of every table.

## Why from a backup and not the live server

- **It cannot slow the server.** All the reading, JSON building and compression happens on the
  laptop. The only load on the controller is the `pg_dump` that `tempestas-backup.service` already runs
  before every migration, or one run by hand.
- **No new endpoint.** A read-only export behind the write token would work without SSH, but it
  would serialise half a million rows inside the process that runs the burner's rules, and it would
  put the site's whole recent history one token away from the LAN.
- **The cost:** it needs SSH and sudo on the controller, and the snapshot is as old as the backup.
  There is no backup timer yet, so the newest dump is the last deploy's unless one is taken by hand
  with `sudo systemctl start tempestas-backup.service`.

The window ends at the newest reading in the database, not at the time of export, so an older
backup still gives a full 14 days.

## The file

Gzipped JSON Lines. The first line is a header, then one line per row, then an end line:

```json
{"kind":"header","schemaVersion":2,"sourceController":"elantris","serverVersion":"0.4.0","schemaMigration":"AddStaleSensorPeriods1795905221325","takenAt":"…","historyDays":14,"historyFrom":"…","historyTo":"…"}
{"kind":"row","table":"zones","row":{"id":"…","slug":"greenhouse","rules_config":{…},…}}
{"kind":"end","rowCounts":{"zones":2,"nodes":3,"devices":3,"sensor_readings":483844,"pin_transitions":12096},"durationMs":19578}
```

- **`schemaVersion`** is the file format's version. A reader refuses one it does not know.
  Version 1 differs only in the header, which called `sourceController` `sourceBox`, and both the
  server and the simulator still read it.
- **`schemaMigration`** is the newest migration the source database had applied, which is the
  shape of every `row`. Rows keep the database's own column names.
- **The end line** is written last, so a file without one was cut short. The script also writes
  to a `.partial` file and renames it only when the export finishes.
- **Timestamps keep their microseconds**, as Postgres renders them, in UTC.
- **Calibrations go whole.** `sensor_calibrations` and `sensor_calibration_changes` are small and
  carry no history window, so every row is exported. Each reading carries its `raw_*` columns
  beside the calibrated values, so a virtual environment can tell what the sensor said from what
  the rules saw.

Measured on a seeded database of 3 nodes and 4 probes, one sample per probe every 10 s for 20 days,
and a relay change every 5 minutes on three lines: the 14-day window is 483,844 readings and 12,096
transitions, **17.5 MB** gzipped (183 MB uncompressed), exported in 20 s. `xz -6` makes it 14.3 MB
but takes 24 s more on its own, and Node ships no reader for it, so gzip stays.

## What keeps secrets out

- **Columns are listed, never `*`.** A column added to an exported table later is not exported
  until someone adds it to [snapshot-tables.ts](../../apps/server/src/site-snapshot/snapshot-tables.ts).
- **The spec reads the real schema.** It takes every column of every table from
  `information_schema` after all migrations and fails when:
  - a table is neither exported nor in `TABLES_LEFT_OUT`;
  - a column of an exported table is neither exported nor in that table's `columnsLeftOut`;
  - an exported column's name looks secret: a token, password, secret, credential, enrolment
    code, key, salt or hash.

  So a new secret column, such as enrolment codes, breaks the spec rather than leaking. It goes in
  `columnsLeftOut` with the reason.

- The one secret-looking value in the database is the digest of an unused join code, in
  `waiting_machines` and its view `waiting_boxes`, both in `TABLES_LEFT_OUT`. The write token and broker credentials live in the server's
  environment and the broker's password file, which a snapshot never reads.

## How it reads

- **One read-only transaction**, `REPEATABLE READ READ ONLY`, so every page agrees with the header
  and nothing in it can write. It takes only `ACCESS SHARE` locks, which never block an insert.
- **Keyset pages of 5,000 rows**, ordered by the time column and then `id`, each a range scan of
  the time index. That bounds each query's rows and memory however long the history is, and each
  statement has a 30 s timeout.
- The same command can read any database named by the `DATABASE_*` settings. Pointing it at a live
  one is safe in that it cannot write, but a migration waits behind its transaction, and ingest
  waits behind the migration. The script does not offer that route.

## Loading one into a virtual environment

```bash
tools/sandbox/up.sh --from snapshots/elantris-<time>.jsonl.gz
```

`up.sh` builds the virtual environment from the snapshot, and from the sample site without
`--from`. Its name stays the sandbox's own (`sandbox`, or `TEMPESTAS_ENVIRONMENT`), whatever
controller the snapshot came from: a snapshot carries no environment, and the loader refuses
`production`.

- **A fresh database for each controller**, loaded in three steps: migrations up to the snapshot's
  `schemaMigration`, then its rows, then every newer migration. So a snapshot from an older server
  migrates forward on real rows, as a deploy would, and a migration that breaks on them fails here
  first. A snapshot newer than the checkout, a database that already has tables, a file without
  its end line or a row count that disagrees with it is refused, and so is a second header, a line
  after the end, a table a snapshot never exports or a column the schema lacks. The rows go in one
  transaction.
- **History moves to now.** Every timestamp shifts by the same amount, so the newest reading lands
  on the moment of loading by the environment's clock (the world's, so a sandbox with `START` set
  ends its history at that moment) and the reports show the snapshot's 14 days. The shift is not whole
  days, so history moves to a different time of day while daylight windows and light schedules
  stay put. A snapshot loaded soon after it was taken barely moves; an older one shows burner runs
  and day-night swings out of step with the daylight window.
- **Nodes arrive as the site had them**, admitted or pending, but offline until their simulated
  agent says hello, so nothing hangs on catching a hello that is not retained.
- **One simulated agent per node** that is not disabled, with its slug, kind, pins and sensors.
  Each pin claims at the level that releases its relay: `1 - onLevel`, except a heater or heat
  tape, which hangs off an NC contact and so fails on at its `onLevel`. A pin with no device drives
  nothing in the world. A node id that is not a plain slug is refused. A node the production ACL
  does not name gets the same block a production node has, in the virtual broker only.
- **The world is wired from the devices and sensors.** A sensor the world's model was measured on,
  named by `sensor` in `greenhouse-model.json` or `heated-zones-model.json`, keeps its measured
  place; any other gets a place of its own with no offset. A device or sensor in a zone the world
  does not model is said out loud: the device switches nothing and the sensor reads the greenhouse
  air. The sim and `tempestas-agent-configs` each plan the environment, so every such `warning:`
  prints twice, once in `run/sim.log` and once on `up.sh`'s terminal; read the terminal. Every
  light is modelled as HPS, since a snapshot does not say which lamp a relay drives.
- **The world starts from the last real reading** of each zone, with the model's site offsets taken
  back out, so its first minute reads like the site's last.
- **Calibrations come along** and ingest applies them, as on the site. The simulated agents
  report the world's air with no sensor error, so a calibrated sensor in a virtual environment
  reads its offset away from the others. Taking the offsets back out of the simulated readings is
  not done yet.
- **`--replay` plays the recorded readings back** instead of simulating the air, from the
  snapshot's coldest night or the night holding `START`, with gaps kept as gaps; see
  [the sandbox](../../tools/sandbox/README.md#replaying-a-snapshots-recorded-readings). Each is
  played as its sensor said it, from `raw_*` where the row has one, so ingest does not apply its
  offset twice.

## When to update this file

- A table or column is added to, or left out of, a snapshot
- The file format changes (bump `SITE_SNAPSHOT_SCHEMA_VERSION` too)
- The source of a snapshot changes, for example a backup timer or an export endpoint
