# Rebuilding the greenhouse

The greenhouse is being set up again from scratch, box by box, the way a new user would, on the
new install: packages, "start a new system" or "join", and everything after the first
`apt install` done from the web app. It is also the acceptance test for that install. This page
is its running record: the plan, where every box stands, what each stage did and showed, and
what is left. The plan and its gaps are tracked in
[#221](https://github.com/gregunderwood/tempestas/issues/221); the steps a new user follows are
being written as a guide in [#312](https://github.com/gregunderwood/tempestas/issues/312).

## Where every box stands

As of 2026-12-21:

| Box      | Runs                                                                           | System                   | State                                                                                                                                  |
| -------- | ------------------------------------------------------------------------------ | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| elantris | server `0.1.1+9.gcc640fa` (a `tools/deploy.sh` release), broker, its own agent | **old**, the live leader | Leads the pumphouse and crawlspace zones, and reads the greenhouse's SCD4x. Health `ok`.                                               |
| taldain  | v0.3.0 packages: server, broker, mirror, network watchdog, agent 1.6.1         | **new**, its own leader  | Stage 1 in progress: reinstalled 2026-12-21, admitted, SCD4x sent, in the Greenhouse zone, health `ok`. No devices or relay lines yet. |
| patji    | agent 1.5.9                                                                    | old, led by elantris     | **On the test bench**, not installed in the pumphouse. Its readings are bench readings.                                                |
| braize   | agent-micropython 1.4.3                                                        | old, led by elantris     | **On the test bench**, not installed in the crawlspace. Its readings are bench readings.                                               |

> [!warning] Nothing protects the pipes yet
> patji and braize run their zones under elantris's rules with their relays failing on, but both
> are still on the bench. Until each is installed on site, the pumphouse and the crawlspace have
> no freeze protection from tempestas.

**Nothing drives the greenhouse CO₂ either.** elantris's CO2 Generator device has its rules
turned off and was last switched on 2026-10-10, so neither system runs CO₂ enrichment today.

**Two systems, two buses, never one node on both.** elantris's old system keeps running on its
own broker while the new one grows on taldain's. A node moves to the new system only at its own
stage. Two separate buses are safe; two leaders on one bus are not. On elantris, taldain's old
agent is kept as a `disabled` node, last seen 2026-12-08, from before taldain left that system.

Both boxes can be looked at, read-only, through the hub at `taldain.tempestas.app` and
`elantris.tempestas.app` (see [[Hub]]).

## The stages

| Stage                            | State           | Needs before it can finish                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. taldain, the first box        | **in progress** | Its zone (done 2026-12-21); its relay lines from the web app ([#225](https://github.com/gregunderwood/tempestas/issues/225), whose last open piece is [#245](https://github.com/gregunderwood/tempestas/issues/245)) and each failsafe tested ([#253](https://github.com/gregunderwood/tempestas/issues/253)); boot-window levels ([#234](https://github.com/gregunderwood/tempestas/issues/234)) |
| 2. elantris joins and starts CO₂ | not started     | Join with a code ([#219](https://github.com/gregunderwood/tempestas/issues/219), [#187](https://github.com/gregunderwood/tempestas/issues/187)); elantris's history backed up first                                                                                                                                                                                                               |
| 3. patji joins: the pumphouse    | not started     | The agent-only join ([#219](https://github.com/gregunderwood/tempestas/issues/219)); patji installed in the pumphouse                                                                                                                                                                                                                                                                             |
| 4. braize joins: the crawlspace  | not started     | The Pico's credential from "Add box" ([#224](https://github.com/gregunderwood/tempestas/issues/224)); braize installed in the crawlspace                                                                                                                                                                                                                                                          |
| 5. Swap the leader, and back     | not started     | Epoch fencing first ([#222](https://github.com/gregunderwood/tempestas/issues/222)); the broker follows the leader ([#220](https://github.com/gregunderwood/tempestas/issues/220)); the sanity check ([#217](https://github.com/gregunderwood/tempestas/issues/217))                                                                                                                              |

Each stage is done only when it works through the new install paths, with no hand-run `sudo` or
`ssh` beyond the first `apt install` on each box. Its "done when" is on
[#221](https://github.com/gregunderwood/tempestas/issues/221).

## Stage 1: taldain, the first box

taldain is the old greenhouse Pi 5 at 192.168.2.50. It becomes "start a new system": broker,
leader server and agent on one Pi. [[Hardware]] lists its loads: the two HPS lights through a
contactor (BCM 21), the MH light on its own relay (BCM 26), the exhaust fans (BCM 20), and CO₂
(BCM 16, claimed dark from stage 1). It has no heater: [#221](https://github.com/gregunderwood/tempestas/issues/221) and
[#253](https://github.com/gregunderwood/tempestas/issues/253) named one, and the owner confirmed
on 2026-12-21 that taldain drives only fans and lights; its CO₂ channel stays wired but dark.

> [!warning] Unclaimed lines sit energised
> taldain's agent claims no line yet, and an unclaimed line on its active-low four-channel board
> (BCM 12, 16, 20 and 21) commands its relay **on**, the boot-window hazard in [[Safety]]. The MH
> light's own relay on BCM 26 is active-high and rests off. Its loads are not connected, so nothing is
> driven today. **No load is reconnected until its line is claimed with a chosen failsafe level and
> the boot-window levels from [#234](https://github.com/gregunderwood/tempestas/issues/234) are applied.**

With its loads disconnected, taldain is a test bed that may be purged and reinstalled.

### Done so far

- **2026-11-22: reimaged.** The legacy Flask app's Pi was flashed with Raspberry Pi OS 64-bit
  trixie and renamed taldain. The legacy readings were not exported and are gone.
- **2026-11-30: the plan changed.** Instead of installing taldain as a follower of elantris
  ([#111](https://github.com/gregunderwood/tempestas/issues/111), superseded but still open), every install either starts a
  new system or joins one ([#219](https://github.com/gregunderwood/tempestas/issues/219)), and
  the greenhouse is rebuilt from scratch as the test
  ([#221](https://github.com/gregunderwood/tempestas/issues/221)).
- **2026-12-08: a new system.** taldain was purged in place, keeping the OS, network and SSH, and
  installed from the v0.1.0 packages as **Start a new system**: its own Mosquitto, PostgreSQL,
  leader server on port 7000, mirror on port 8642, and a bare agent. The hand-written agent
  settings from before were kept in `/root/tempestas-config-before-new-system`. It stopped
  being a follower of elantris.
- **2026-12-09: v0.2.0.** Reinstalled from v0.1.1, then upgraded by apt to v0.2.0. The agent was
  admitted from the Nodes page, and the SCD4x sent from its node page as revision 1, accepted.
  apt was pointed at taldain's own mirror by hand. Since
  [#355](https://github.com/gregunderwood/tempestas/issues/355) the install does it, and an
  update writes it on a leader that never had one, so no box is pointed by hand.
- **2026-12-21: checked.** All four services active, readings current, health `degraded` only
  because no zone exists, so the rules have never evaluated. It rebooted that day and came back
  on its own.
- **2026-12-21: CO₂ waits for elantris.** taldain runs no CO₂ at all. The burner is wired to
  elantris's relay, BCM 5, not taldain's, so the new system's CO₂ device is created on elantris at
  stage 2 rather than moved there, and stage 2 no longer needs moving a device between nodes
  ([#223](https://github.com/gregunderwood/tempestas/issues/223)). Until then neither system enriches CO₂ or heats the greenhouse at night, since
  the burner is also its night heater ([[Safety]]): the old system has the burner's rules off, and
  taldain has neither a heater nor the burner.
- **2026-12-21: v0.3.0 released, with the network watchdog.** taldain had run the watchdog from
  its branch build; v0.3.0 is the first release to carry `tempestas-network-watchdog`, and its
  agent recommends it. The install demo records v0.3.0 instead of v0.2.0, so what it installed
  is all released. The browser demos now record with `ptah walkthrough --local --box`
  ([#369](https://github.com/gregunderwood/tempestas/issues/369)).
- **2026-12-21: one command purges a dev box.** `tools/demo-box/purge-box.sh taldain` lists what
  it would take away and changes nothing; with `--yes` it purges and then checks the box is blank
  ([#384](https://github.com/gregunderwood/tempestas/issues/384)). See [[Showcase#A demo on the dev box]].
- **2026-12-21: taldain purged to a blank Pi.** With every load disconnected from its relays,
  `purge-box.sh --yes taldain` purged 15 packages and their data, users and groups, and found the
  box blank; a second run found nothing to do. WiFi, Tailscale, SSH and I²C came through. taldain
  runs no tempestas until the install demo's recording reinstalls it from v0.3.0.
- **2026-12-21: installed from v0.3.0 and recorded.** The install demo's typed session installed
  v0.3.0 on the blank box as a new system: all five services active, every package from the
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

### Next, in this order

1. **Claim its relay lines and test each failsafe**
   ([#253](https://github.com/gregunderwood/tempestas/issues/253)): a device per load, each with
   its failsafe level, sent from the node page, then each level checked by stopping the agent.
   Stopping the agent needs `sudo` and someone at the box. The CO₂ channel, BCM 16, is claimed
   too: a device whose cut-off level is off (the relay de-energised, its active-low pin high) with
   its rules turned off, so no zone CO₂ rule can drive it. It gets the same stop-the-agent test as
   the other lines, and its boot-window level is set with theirs
   ([#234](https://github.com/gregunderwood/tempestas/issues/234)). Do it through demo scripts
   recorded on taldain, like the zone, so it joins the install demo without another purge. Until
   then, every load stays disconnected.
2. **Finish the guide.** The first-controller guide
   ([#312](https://github.com/gregunderwood/tempestas/issues/312)), written during the
   2026-12-08 install on the branch `312-first-controller-guide` with no PR yet, gains the zone and relay steps as they are done here.

## Stage 2: elantris joins, and starts CO₂

elantris joins taldain's system with one install and a code from "Add box". Its sensor joins the
zone, and the CO₂ generator is created on elantris's relay, BCM 5, under taldain's rules: the
first time the rebuilt system runs CO₂ enrichment, and the greenhouse's night heat. taldain's CO₂
channel, BCM 16, dark since stage 1, stays wired: [[Multi-Controller]] keeps it dark but wired,
though there it goes dark only at this stage.

**Before it starts:** elantris's database holds readings since September 2025. Back it up, and
decide whether the new system imports it or keeps it as an archive.

## Stage 3: patji, the pumphouse

patji joins as an agent-only box, with no server, and the pumphouse zone runs its heater and heat
tape under the new leader, relays failing on as today. It needs patji installed in the pumphouse
first: [[Pumphouse]] has the wiring and the bench tests still to do.

## Stage 4: braize, the crawlspace

braize cannot install from apt, so its credential from "Add box" is carried to the Pico over USB.
The crawlspace zone then runs under the new leader. It needs braize installed under the house
first: [[Crawlspace]] has the lamp tests and the install still to do.

## Stage 5: swap the leader, and back

Promote elantris from its own web app, then taldain again. Each time the leader, the broker and
its address move, nodes reconnect with no configuration change, and at no point do two boxes
command. Epoch fencing on the nodes comes first: [[Multi-Controller]] calls it the one thing that
must be built before any promotion.

## When to update this file

- A stage starts, a step in it is done, or it finishes: add a dated entry under its stage, saying
  what was done and what it showed, and update both tables
- A box changes version, system or place, or a node moves between systems
- A decision changes the order or the plan, with its date
- Anything leaves the pumphouse or the crawlspace without freeze protection, or gives it back
