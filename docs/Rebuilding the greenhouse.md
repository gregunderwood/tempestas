# Rebuilding the greenhouse

The greenhouse is being set up again from scratch, machine by machine, the way a new user would, on
the new install: packages, "start a new system" or "join", and everything done from the web app
apart from the first `apt install` and the one command that brings in each further machine. It is
also the acceptance test for that install. This page is its running record: the plan, where every
machine stands, what each stage did and showed, and what is left. The plan and its gaps are tracked in
[#221](https://github.com/gregunderwood/tempestas/issues/221); the steps a new user follows are
being written as a guide in [#312](https://github.com/gregunderwood/tempestas/issues/312).

## Where every machine stands

As of 2026-12-26, except taldain's relay lines, which are as of 2026-12-28:

| Machine  | Runs today                                                                             | System today             | State                                                                                                                                                                         | Becomes, and how                                                                                   |
| -------- | -------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| taldain  | v0.5.0 packages: server, broker, mirror, network watchdog; agent 1.6.1                 | **new**, its own leader  | Stage 1 in progress: upgraded from its own System page, its SCD4x in the Greenhouse zone, health `ok`. Its four relay lines were claimed by 2026-12-28; no load is connected. | The leader, unchanged                                                                              |
| patji    | agent 1.5.9                                                                            | old, led by elantris     | **On the test bench**, offline, last reading 2026-12-24.                                                                                                                      | **Agent only** in taldain's system: **reflashed**, then joins from Add hardware                    |
| elantris | server `0.4.0+4.g28e5576` (a `tools/deploy.sh` release), broker, its own agent `1.5.9` | **old**, the live leader | Mounted in the greenhouse; reads its SCD4x. Health `degraded`: the pumphouse and crawlspace heater and heat tape have stale sensors, because their nodes are off.             | **Agent and a follower web app** in taldain's system: **purged in place**, joins from Add hardware |
| braize   | agent-micropython 1.4.3                                                                | old, led by elantris     | **On the test bench**, offline since 2026-12-22, with a probe fault since its RJ9 rewiring.                                                                                   | **Agent** (MicroPython) in taldain's system: joins from Add hardware over USB                      |

> [!warning] Nothing protects the pipes yet
> patji and braize are on the bench and offline, not installed in the pumphouse or the
> crawlspace, so neither place has freeze protection from tempestas. When installed, their relays
> fail on.

**Nothing drives the greenhouse CO₂ either.** elantris's CO2 Generator device has its rules
turned off and was last switched on 2026-10-10, so neither system runs CO₂ enrichment today.

**Two systems, two buses, never one node on both.** elantris's old system keeps running on its
own broker while the new one grows on taldain's. A node moves to the new system only at its own
stage. Two separate buses are safe; two leaders on one bus are not. On elantris, taldain's old
agent is kept as a `disabled` node, last seen 2026-12-08, from before taldain left that system.

Both controllers can be looked at, read-only, through the hub at `taldain.tempestas.app` and
`elantris.tempestas.app` (see [[Hub]]).

## The stages

The order since 2026-12-26 is patji, then elantris, then braize; before, elantris came first. The
steps and what to build for them are in
[the plan on #221](https://github.com/gregunderwood/tempestas/issues/221#issuecomment-8109097367),
which, like #221's description, still calls patji stage 3 and elantris stage 2.

| Stage                            | State           | Needs before it can finish                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. taldain, the first controller | **in progress** | Its zone (done 2026-12-21); its relay lines from the web app (claimed by 2026-12-28, [#225](https://github.com/gregunderwood/tempestas/issues/225)); each failsafe tested ([#253](https://github.com/gregunderwood/tempestas/issues/253)); boot-window levels ([#234](https://github.com/gregunderwood/tempestas/issues/234))                                                                                                                                                                                                                                                                                                                                                                               |
| 2. patji joins: the pumphouse    | not started     | Broker logins ([#422](https://github.com/gregunderwood/tempestas/issues/422)), Add hardware ([#219](https://github.com/gregunderwood/tempestas/issues/219)) and the join command ([#187](https://github.com/gregunderwood/tempestas/issues/187)); board settings ([#234](https://github.com/gregunderwood/tempestas/issues/234)); relay lines and the dead-man ([#225](https://github.com/gregunderwood/tempestas/issues/225), [#245](https://github.com/gregunderwood/tempestas/issues/245), [#423](https://github.com/gregunderwood/tempestas/issues/423)); rule templates ([#424](https://github.com/gregunderwood/tempestas/issues/424), [#350](https://github.com/gregunderwood/tempestas/issues/350)) |
| 3. elantris joins and starts CO₂ | not started     | What stage 2 builds; removing a site from the hub ([#421](https://github.com/gregunderwood/tempestas/issues/421)); purging a hand-deployed controller ([#425](https://github.com/gregunderwood/tempestas/issues/425)); a follower that cannot change the system ([#426](https://github.com/gregunderwood/tempestas/issues/426)), takes its nodes from the leader ([#427](https://github.com/gregunderwood/tempestas/issues/427)) and joins with a code ([#428](https://github.com/gregunderwood/tempestas/issues/428)); elantris's database dumped                                                                                                                                                          |
| 4. braize joins: the crawlspace  | not started     | The Pico from Add hardware ([#224](https://github.com/gregunderwood/tempestas/issues/224)); its probe fault fixed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 5. Swap the leader, and back     | not started     | Epoch fencing first ([#222](https://github.com/gregunderwood/tempestas/issues/222)); the broker follows the leader ([#220](https://github.com/gregunderwood/tempestas/issues/220)); the sanity check ([#217](https://github.com/gregunderwood/tempestas/issues/217))                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Each stage is done only when it works through the new install paths. A new user's only hand-run
shell steps are:

- the first `apt install` on the first controller, taldain
- pasting the command from "Add hardware" on each joining Pi
- for a Pico, which has no apt, one command that writes its credential over USB
  ([#224](https://github.com/gregunderwood/tempestas/issues/224))

This rebuild also has one-off migration and bench steps, which that rule does not cover:

- reflashing patji, and reading its calibration offsets from elantris's API
- dumping elantris's database, copying its `/etc/tempestas` files off the machine, removing it from
  the hub on the hub's host ([#421](https://github.com/gregunderwood/tempestas/issues/421)) and
  purging it in place
- stopping an agent with `sudo`, or cutting the leader, to test each failsafe

Each stage's "done when" is in the description of
[#221](https://github.com/gregunderwood/tempestas/issues/221), under the old numbers: its stage 2
is elantris and its stage 3 patji. Its elantris "Needs" line is also out of date: it lists moving the
CO₂ device between nodes ([#223](https://github.com/gregunderwood/tempestas/issues/223)), which is
no longer needed (see 2026-12-21 under stage 1).

## Stage 1: taldain, the first controller

taldain is the old greenhouse Pi 5, now at 192.168.10.50. It becomes "start a new system": broker,
leader server and agent on one Pi. [[Hardware]] lists its loads: the two HPS lights through a
contactor (BCM 21), the MH light on its own relay (BCM 26), the exhaust fans (BCM 20), and CO₂
(BCM 16, claimed dark from stage 1). It has no heater: [#221](https://github.com/gregunderwood/tempestas/issues/221) and
[#253](https://github.com/gregunderwood/tempestas/issues/253) named one, and the owner confirmed
on 2026-12-21 that taldain drives only fans and lights; its CO₂ channel stays wired but dark.

> [!warning] Unclaimed lines sit energised
> taldain's agent claims BCM 16, 20, 21 and 26, but an unclaimed line on its active-low four-channel
> board (BCM 12, 16, 20 and 21) commands its relay **on**: BCM 12 always, and the others whenever the
> agent has not claimed them, as during a boot, the boot-window hazard in [[Safety]]. The MH
> light's own relay on BCM 26 is active-high and rests off. Its loads are not connected, so nothing is
> driven today. **No load is reconnected until its line is claimed with a chosen failsafe level and
> the boot-window levels from [#234](https://github.com/gregunderwood/tempestas/issues/234) are applied.**

With its loads disconnected, taldain is a test bed that may be purged and reinstalled.

### Done so far

- **2026-11-22: reimaged.** The legacy Flask app's Pi was flashed with Raspberry Pi OS 64-bit
  trixie and renamed taldain. The legacy readings were not exported and are gone.
- **2026-11-30: the plan changed.** Instead of installing taldain as a follower of elantris
  ([#111](https://github.com/gregunderwood/tempestas/issues/111), superseded and since closed),
  every install either starts a new system or joins one
  ([#219](https://github.com/gregunderwood/tempestas/issues/219)), and the greenhouse is rebuilt
  from scratch as the test ([#221](https://github.com/gregunderwood/tempestas/issues/221)).
- **2026-12-08: a new system.** taldain was purged in place, keeping the OS, network and SSH, and
  installed from the v0.1.0 packages as **Start a new system**: its own Mosquitto, PostgreSQL,
  leader server on port 7000, mirror on port 8642, and a bare agent. The hand-written agent
  settings from before were kept in `/root/tempestas-config-before-new-system`. It stopped
  being a follower of elantris.
- **2026-12-09: v0.2.0.** Reinstalled from v0.1.1, then upgraded by apt to v0.2.0. The agent was
  admitted from the Hardware page, and the SCD4x sent from its node page as revision 1, accepted.
  apt was pointed at taldain's own mirror by hand. Since
  [#355](https://github.com/gregunderwood/tempestas/issues/355) the install does it, and an
  update writes it on a leader that never had one.
- **2026-12-21: checked.** All four services active, readings current, health `degraded` only
  because no zone exists, so the rules have never evaluated. It rebooted that day and came back
  on its own.
- **2026-12-21: CO₂ waits for elantris.** taldain runs no CO₂ at all. The burner is wired to
  elantris's relay, BCM 5, not taldain's, so the new system's CO₂ device is created on elantris at
  its stage rather than moved there, and that stage no longer needs moving a device between nodes
  ([#223](https://github.com/gregunderwood/tempestas/issues/223)). Until then neither system enriches CO₂ or heats the greenhouse at night, since
  the burner is also its night heater ([[Safety]]): the old system has the burner's rules off, and
  taldain has neither a heater nor the burner.
- **2026-12-21: v0.3.0 released, with the network watchdog.** taldain had run the watchdog from
  its branch build; v0.3.0 is the first release to carry `tempestas-network-watchdog`, and its
  agent recommends it. The install demo records v0.3.0 instead of v0.2.0, so what it installed
  is all released. The browser demos now record with `ptah walkthrough --local --box`
  ([#369](https://github.com/gregunderwood/tempestas/issues/369)).
- **2026-12-21: one command purges a dev machine.** `tools/demo-box/purge-box.sh taldain` lists what
  it would take away and changes nothing; with `--yes` it purges and then checks the machine is blank
  ([#384](https://github.com/gregunderwood/tempestas/issues/384)). See [[Showcase#A demo on the dev machine]].
- **2026-12-21: taldain purged to a blank Pi.** With every load disconnected from its relays,
  `purge-box.sh --yes taldain` purged 15 packages and their data, users and groups, and found the
  machine blank; a second run found nothing to do. WiFi, Tailscale, SSH and I²C came through. taldain
  runs no tempestas until the install demo's recording reinstalls it from v0.3.0.
- **2026-12-21: installed from v0.3.0 and recorded.** The install demo's typed session installed
  v0.3.0 on the blank machine as a new system: all five services active, every package from the
  release, the network watchdog's timer running. Then `admit-the-box` admitted its agent and sent
  revision 1 with the SCD4x; readings started. The two chapters are joined into a 2:20 narrated
  video, kept local until the relays and zones chapters exist
  ([#334](https://github.com/gregunderwood/tempestas/issues/334)).
- **2026-12-21: the Greenhouse zone.** Two recorded demos created the zone, `greenhouse` like
  elantris's, with every rule off, and put taldain in it. Health turned `ok`. The demos' captions
  are written to be spoken; voicing them at their cues is
  [ptah#46](https://github.com/gregunderwood/ptah/issues/46).
- **2026-12-22: the install demo published.** The install, admit-the-box and the two zone demos
  are joined into one 3:37 narrated video in three chapters, every caption spoken, and published
  with `ptah demo install` ([#334](https://github.com/gregunderwood/tempestas/issues/334)). It
  sits under the PR media root, which deletes it on 2027-06-20, until demos get a root that does
  not expire ([ptah#33](https://github.com/gregunderwood/ptah/issues/33)).
- **2026-12-22: v0.4.0.** A release request, to an upgrade unit built from the branch that added
  such requests, moved taldain from v0.3.0 to v0.4.0 from its own mirror
  ([#407](https://github.com/gregunderwood/tempestas/pull/407)).
- **2026-12-23: the v0.5.0 pre-releases.** v0.4.0 has no System page, so taldain reached
  v0.5.0-rc.1 by two requests, the upgrade unit first and then the release. It then upgraded to
  rc.2 from its own System page.
- **2026-12-26: v0.5.0, from its own System page.** All its packages moved to v0.5.0 (the agent
  stayed 1.6.1) and health is `ok`. It still has no devices or relay lines.
- **By 2026-12-28: its relay lines claimed.** BCM 16, 20, 21 and 26 were claimed from the web app, each
  with its cut-off level off and no rule driving it. Every load is still disconnected.

### Next, in this order

1. **Test each failsafe** ([#253](https://github.com/gregunderwood/tempestas/issues/253)): its relay
   lines are claimed, a device per load, so what is left is to check each level by stopping the agent,
   and to make a refusal happen and see the node page name each refused pin.
   Stopping the agent needs `sudo` and someone at the machine. The CO₂ channel, BCM 16, is claimed
   too: a device whose cut-off level is off (the relay de-energised, its active-low pin high) with
   its rules turned off, so no zone CO₂ rule can drive it. It gets the same stop-the-agent test as
   the other lines, and its boot-window level is set with theirs
   ([#234](https://github.com/gregunderwood/tempestas/issues/234)). Do it through demo scripts
   recorded on taldain, like the zone, so it joins the install demo without another purge. Until
   then, every load stays disconnected.
2. **Finish the guide.** The first-controller guide
   ([#312](https://github.com/gregunderwood/tempestas/issues/312)), written during the
   2026-12-08 install on the branch `312-first-controller-guide` with no PR yet, gains the zone and relay steps as they are done here.

## Stage 2: patji, the pumphouse

patji is the "Pi I just built": it is reflashed with Raspberry Pi OS, then joins taldain's system as
only an agent, with no server, from the command "Add hardware" shows. Its heater, heat tape and three
probes are set up from the web app, and the pumphouse zone runs under the new leader. It joins on
the bench with its loads disconnected. Its relays fail on: each device has on level 1 and failsafe
level 1, the node has a 600 s dead-man
([#423](https://github.com/gregunderwood/tempestas/issues/423)), and the zone's rule for each load
is on when stale. All of it is checked on the bench before the agent goes on site. [[Pumphouse]] has
the wiring and the bench tests still to do. If patji must go on site before its move, it stays on
elantris's system until then.

**Before it starts:** read its three probe calibration offsets from elantris's API, which is the
only place they are stored, to set again on taldain.

## Stage 3: elantris joins, and starts CO₂

elantris is mounted in the greenhouse, so its card stays in and it is purged in place, keeping
the OS, network and SSH. It then joins taldain's system from "Add hardware" with an agent and a
follower web app, which keeps a copy of the history and shows the system but cannot change rules,
zones, devices or admissions. Its SCD4x joins the zone, and the CO₂ generator is created on its
relay, BCM 5, under taldain's rules: the first time the rebuilt system runs CO₂ enrichment, and
the greenhouse's night heat. taldain's CO₂ channel, BCM 16, dark since stage 1, stays wired, as
[[Multi-Controller]] plans.

**Before it starts:** elantris's database holds readings since September 2025. The new system
starts with a clean history, and a dump of the old database is kept on the laptop and in S3.
Copy its `/etc/tempestas` files off the machine too, and remove it from the hub. Importing the grow's
history is for later.

### Purging elantris in place

The purge ([#425](https://github.com/gregunderwood/tempestas/issues/425)) leaves the machine where a
freshly flashed card would, and still reachable. It has been rehearsed only on a container; nothing
has run on elantris yet. What it takes, keeps and refuses is in
[[Showcase#Purging a hand-deployed controller]]. In order:

1. **Disconnect the loads, or see that they are off.** The purge refuses while a relay is on.
2. **Remove elantris from the hub** ([#421](https://github.com/gregunderwood/tempestas/issues/421)).
3. **Take a fresh backup:** `ssh elantris sudo -n systemctl start tempestas-backup.service`.
4. **Copy it to the laptop.** Only root can read it on the machine, so it goes through the login's
   `backups` folder, which the purge deletes:

   ```bash
   ssh -t elantris 'sudo sh -c "cat \$(ls /var/backups/tempestas/*.dump | tail -n 1) > backups/newest.dump"'
   scp elantris:backups/newest.dump elantris.dump
   ```

5. **Copy it to S3**, to a private bucket and never the PR media's, which is public:
   `aws s3 cp elantris.dump s3://<bucket>/<key>`.
6. **Copy `/etc/tempestas` off the machine.** Its files hold credentials, so keep them private and out
   of the repository:

   ```bash
   ssh -t elantris 'sudo sh -c "umask 077 && tar -C /etc -cf backups/settings.tar tempestas && chown gunderwood: backups/settings.tar"'
   scp elantris:backups/settings.tar .
   ```

   Copy `~/tempestas/soak` too if its sensor logs matter: they are not in the database dump.

7. **Read the plain run's list:** `tools/demo-machine/purge-machine.sh --hand-deployed elantris`.
8. **Purge it**, within a day of the backup:
   `tools/demo-machine/purge-machine.sh --hand-deployed --yes --dump elantris.dump --dump-in-s3 s3://<bucket>/<key> elantris`.
   If the connection drops part-way, run the same command again: it finishes what is left.
9. **Restart it** with `ssh -t elantris sudo reboot`, and check that it answers over SSH.

> [!warning] Nothing drives elantris's relays from step 8 until it joins taldain
> When the agent stops, BCM 4, 5 and 6 hold their last level, which the purge has checked is off.
> From the restart they are inputs resting pulled up, which on this active-low board is off too, but
> only by the Pi's weak internal pull-up ([[Hardware]]). The CO₂ burner on BCM 5 is also the night
> heater, so the greenhouse has neither CO₂ nor that heat until elantris joins. Any node still on
> elantris's system loses its leader and broker, and fails to its failsafe level.

## Stage 4: braize, the crawlspace

braize cannot install from apt, so its credential from "Add hardware" is carried to the Pico over USB.
The crawlspace zone then runs under the new leader. Its probe fault must be fixed first, and it
needs installing under the house: [[Crawlspace]] has the lamp tests and the install still to do.

## Stage 5: swap the leader, and back

Promote elantris from its own web app, then taldain again. Each time the leader, the broker and
its address move, nodes reconnect with no configuration change, and at no point do two controllers
command. Epoch fencing on the nodes comes first: [[Multi-Controller]] calls it the one thing that
must be built before any promotion.

## When to update this file

- A stage starts, a step in it is done, or it finishes: add a dated entry under its stage, saying
  what was done and what it showed, and update both tables
- A machine changes version, system or place, or a node moves between systems
- A decision changes the order or the plan, with its date
- Anything leaves the pumphouse or the crawlspace without freeze protection, or gives it back
