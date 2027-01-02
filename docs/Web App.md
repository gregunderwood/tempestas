# Web App

## What it is

`apps/web` — the Angular dashboard. LAN-only, read from a phone in a greenhouse, in sunlight,
sometimes with wet hands. Angular 20 standalone components, Angular Material M3, no SSR.

> [!note] Status
> A side-rail shell with a top bar on every screen, and a dashboard of four live panels. The
> devices and hardware screens are still thin.

## Key files

- [../apps/web/src/app/app.ts](../apps/web/src/app/app.ts) / [app.html](../apps/web/src/app/app.html) — the shell: rail, top bar and banner
- [../apps/web/src/app/core/page-heading.ts](../apps/web/src/app/core/page-heading.ts) — the top bar's title and subtitle
- [../apps/web/src/app/core/api-error.interceptor.ts](../apps/web/src/app/core/api-error.interceptor.ts) — the only error handling in the app
- [../apps/web/src/app/core/api.service.ts](../apps/web/src/app/core/api.service.ts) — every call, typed from `@tempestas/domain`
- [../apps/web/src/app/core/realtime.service.ts](../apps/web/src/app/core/realtime.service.ts) — the socket feed, as signals
- [../apps/web/src/app/shared/gauge/gauge.ts](../apps/web/src/app/shared/gauge/gauge.ts) — one reading, as an arc
- [../apps/web/src/app/features/dashboard/dashboard.ts](../apps/web/src/app/features/dashboard/dashboard.ts) — the dashboard, composing its four panels
- [../apps/web/src/app/features/dashboard/activity-log.ts](../apps/web/src/app/features/dashboard/activity-log.ts) — rules decisions and relay switches, newest first
- [../apps/web/src/app/core/live-nodes.ts](../apps/web/src/app/core/live-nodes.ts) — the nodes, fetched and patched from `node:state`
- [../apps/web/src/app/features/nodes/nodes-page.ts](../apps/web/src/app/features/nodes/nodes-page.ts) — the Hardware page: every controller and agent, with admit and disable
- [../apps/web/src/app/shared/hardware-kind.ts](../apps/web/src/app/shared/hardware-kind.ts) — the word for a node on a page: Controller or Agent
- [../apps/web/src/app/features/nodes/add-hardware-panel.ts](../apps/web/src/app/features/nodes/add-hardware-panel.ts) / [add-hardware-dialog.ts](../apps/web/src/app/features/nodes/add-hardware-dialog.ts) — Add hardware, the machines waiting to join, and the one-time command
- [../apps/web/src/app/shared/pinboard/pinboard.ts](../apps/web/src/app/shared/pinboard/pinboard.ts) — the card board, with drag and drop and the move buttons
- [../apps/web/src/app/shared/arrange/card-order.ts](../apps/web/src/app/shared/arrange/card-order.ts) — card order: a drop or a move, merging a saved order, browser storage
- [../apps/web/src/app/features/nodes/node-detail.ts](../apps/web/src/app/features/nodes/node-detail.ts) — one node, with its 24-hour statistics
- [../apps/web/src/app/features/nodes/node-configuration-card.ts](../apps/web/src/app/features/nodes/node-configuration-card.ts) / [node-configuration-view.ts](../apps/web/src/app/features/nodes/node-configuration-view.ts) — a node's sensor and relay lines, the confirmed send, and its words, pure
- [../apps/web/src/app/features/nodes/hold-time-dialog.ts](../apps/web/src/app/features/nodes/hold-time-dialog.ts) / [hold-time-words.ts](../apps/web/src/app/features/nodes/hold-time-words.ts) — how long a node holds its relays after losing the server, and its words, pure
- [../apps/web/src/app/features/nodes/sensor-settings-dialog.ts](../apps/web/src/app/features/nodes/sensor-settings-dialog.ts) / [sensor-settings-form.ts](../apps/web/src/app/features/nodes/sensor-settings-form.ts) — a node's sensor settings, showing only what the chosen sensor reads
- [../apps/web/src/app/features/sensors/sensors-page.ts](../apps/web/src/app/features/sensors/sensors-page.ts) — every sensor's offsets, set by hand, cleared, and the recent changes
- [../apps/web/src/app/features/sensors/calibration-flow.ts](../apps/web/src/app/features/sensors/calibration-flow.ts) — calibrating in one medium: choose, average, review, confirm
- [../apps/web/src/app/core/live-calibrations.ts](../apps/web/src/app/core/live-calibrations.ts) — the calibrations, fetched and replaced by `calibration:changed`
- [../apps/web/src/app/features/system/system-page.ts](../apps/web/src/app/features/system/system-page.ts) / [system-words.ts](../apps/web/src/app/features/system/system-words.ts) — what the controller runs, the release its mirror offers, Upgrade and Sync now
- [../libs/upgrade-ui/](../libs/upgrade-ui/) — one upgrade followed from the socket through a restart, GitHub's markdown notes read into blocks and rendered as text, and the words both apps use; shared with hub-web
- [../libs/system-upgrade/](../libs/system-upgrade/) — the release request, the lights guard and the upgrade's progress, shared with the server and the hub
- [../apps/web/src/app/features/zones/zone-history-view.ts](../apps/web/src/app/features/zones/zone-history-view.ts) — a zone's last 24 hours as chart geometry, pure
- [../apps/web/src/app/features/reports/reports-page.ts](../apps/web/src/app/features/reports/reports-page.ts) — the reports screen: a tab per report, and the last one viewed
- [../apps/web/src/app/features/reports/reports.routes.ts](../apps/web/src/app/features/reports/reports.routes.ts) / [report-tabs.ts](../apps/web/src/app/features/reports/report-tabs.ts) — a lazily loaded route per report, and the redirect from `/reports`
- [../apps/web/src/app/features/reports/report-live-refresh.ts](../apps/web/src/app/features/reports/report-live-refresh.ts) — when a shown report fetches again, from the socket
- [../apps/web/src/styles.scss](../apps/web/src/styles.scss) — the M3 theme, the rail and hero tokens, and the gauge band colours
- [../apps/web/proxy.conf.json](../apps/web/proxy.conf.json) — `/api` and `/socket.io` to `:7000` in dev

## The shell

At **64rem and wider** the nav is a rail down the left that is always shown, and the hamburger is
not displayed. Below that the rail becomes a drawer behind a hamburger in the top bar. The switch
is **CSS media queries only**: no `BreakpointObserver`, no `mat-sidenav`. The open state is a
signal rather than a CSS trick for one reason: a closed drawer is `display: none`, so its links
leave the tab order and the accessibility tree. It closes on navigation, on Escape and on the
scrim.

Nav glyphs are inline SVG paths in a lookup table in `app.ts`, stroked in `currentColor`. The
active link is bold and carries a leading bar as well as a different fill, and it sets
`aria-current="page"`.

The **top bar** is sticky and names the screen. Its title and subtitle come from the route's
`data: { heading, subtitle }`, read from the deepest route on every `NavigationEnd`. A page that
knows more can override it with `PageHeading.showPage()`: node detail shows the node's display
name, then Controller or Agent, its slug, its kind and whether it is online. The next navigation resets it. Pages no longer
render their own `<h1>`.

The live/offline indicator shows in the rail's foot on a wide screen and in the top bar on a
narrow one. Offline is a hollow dot and the word "offline", never colour alone.

Colours come from the M3 tokens. The rail uses the **fixed** tokens
(`--mat-sys-on-primary-fixed-variant` and `--mat-sys-primary-fixed`), which keep one tone in light
and dark mode, so the rail looks the same in both. Cards are restyled once with
`mat.card-overrides` in `styles.scss`, not per screen.

## Errors happen in exactly one place

The old client had **no** error handling worth the name. The API returned `{ error: "..." }` inside
HTTP 200 bodies, so components carried four near-identical `if (res.error)` blocks, there was no
`catchError` anywhere, and a failure that did not match one of those four shapes vanished silently.

Here every request passes through `apiErrorInterceptor`, registered once in `app.config.ts`:

- It **prefers the server's own message**. Every error the API raises carries a machine-readable
  `code` and a message written for a human; inventing a friendlier one here would only hide which
  of them happened.
- `status === 0` is not a server error at all — the Pi is unreachable, which on a home LAN is the
  common case and says so plainly.
- An expected refusal (already-on, already-off, cooldown) shows for 6s; anything else for 12s. A
  cooldown message that vanishes before it is read is a bug report waiting to happen.
- It **reports and rethrows**. The interceptor never swallows, so a caller can still react.

The invariant to keep: `grep -rn "\.error\b" apps/web/src` should find nothing that looks like
checking a success body for an error field.

## The stale-sensor banner

Layer 1 of the safety design applies each role's `onStale` policy when readings stop. The default is
to hold last state, which neither fails everything off (which can freeze the greenhouse) nor forces
heat on (which can cook it). A zone can choose otherwise, as the pumphouse's fail-on does.
[Safety](Safety.md) is explicit that this is _"only sound if the alarm is actually visible"_.

**This banner is that alarm.** It lives in the shell rather than on a screen
([quiet-sensor-banner.ts](../apps/web/src/app/shared/quiet-sensors/quiet-sensor-banner.ts)). It
names each quiet sensor as `node/sensor`, linked to its node, with when it last reported. For each
zone on its stale policy it says what each device is actually doing, from the dispatch outcome:
"Pumphouse: Heater turned ON", or "Heater could not be turned ON" when the relay could not be
reached. A zone with no sensor at all for a role it owns is worded apart, since there is no node to
look at: "No sensor for heater in Pumphouse: Pumphouse heater turned ON", from each stale control's
`cause` and the status's `rolesWithNoSensor`. A sensor that is quiet while the rules still have
others to go on raises it too, because a dying probe beside a working one is otherwise invisible.

It sits in the content column, full width, under the top bar and above the page, so it is never
inside the drawer that a narrow screen hides. `app.spec.ts` checks that placement with the menu
open and closed. It is raised by `sensorStale` **or** any `quietSensors` on the `system:status`
socket event, and worded from `quietSensors` and `staleControls`. The server caches the event and
replays it on connect, so a browser opening mid-cycle sees it immediately.

Only the headline is a `role="alert"` live region. The headline changes only when the news does.
The minute counts sit outside it, so a screen reader does not reread the banner every minute. Hide
and Show are one button whose `aria-expanded` changes, so focus stays on it.

**Hide collapses it; nothing removes it.** Hidden, it is one line on every page: "3 sensors quiet ·
Pumphouse: Heater turned ON, Heat tape turned ON", with a Show button. The hidden state is kept in
the browser against a signature of what the banner says, so it opens again by itself when another
sensor goes quiet or a device starts doing something else. The signature includes each sensor's
last reading. That time stays fixed through one outage and moves with the next, so a probe that
recovers and fails again reopens the banner. It also reopens once when an outage passes a day,
since the last reading then leaves the remembered day. A status with nothing quiet forgets the hide
as well. The elapsed time is not part of the signature, so the banner does not reopen just because
a minute has passed. Nor do the reason's words: the node giving a reason reopens it, but a marginal
bus that flips between two reasons every cycle does not.

When the node says why a sensor has no reading, both the banner and the node page show it in
words under the sensor, such as "Not found on the 1-wire bus: check its wiring". The words for each
reason are one lookup table,
[refusal-words.ts](../apps/web/src/app/shared/quiet-sensors/refusal-words.ts); an unknown reason is
shown as the node gave it. A probe out since boot or for over a day has no last reading to show, so
the banner says "with no reading in the last day" and still gives the node's reason.

The node page says the same from the node's side: a callout with how many of its sensors are not
reporting, and each quiet sensor marked, its last value greyed out. A sensor the node declares in
its hello but that has nothing in the last day is listed as not reporting rather than dropped.

Treat it as a required part of the feature. A change that makes it easier to miss is a safety
change, not a styling one.

## The virtual environment banner

A virtual environment runs the real app, so its pages look exactly like production's. Every page of
one therefore carries a permanent banner at the top of the content column naming it, **"Virtual
environment: staging · no real equipment"**, sticky above the top bar, in magenta stripes: a colour
the real app uses nowhere, so a screenshot of a virtual environment cannot pass for production. A
`SiteTitleStrategy` starts every tab title with the name as well, `staging · Zones - tempestas`, so
two virtual environments open side by side are told apart by their tabs.

A virtual environment replaying a snapshot's recorded readings adds a second line to the banner,
**"Replay: readings are recorded, not simulated"**, from `isReplay` on the same event, so a recovery
curve in a replay is not read as caused by its virtual heater. See
[the sandbox](../tools/sandbox/README.md#replaying-a-snapshots-recorded-readings).

Both are driven by `site:environment`, which the server sends each browser as it connects, and the
value is kept through a disconnect. No banner shows until the server has said, and none in
production. A virtual environment whose socket never connects therefore looks like production, but
it shows no live data either, and `GET /api/health` still names its environment. The PR screenshot
stack is not a virtual environment, so its shots carry no banner unless `TEMPESTAS_ENVIRONMENT` is
set for it, e.g. to `staging`. See [Safety](Safety.md#only-production-reaches-real-equipment).

## No icon font, and why

**`mat-icon` is not used anywhere, and adding it back is a regression.** Angular Material renders an
icon as a _ligature_, so without the Material Symbols font loaded it prints the ligature name as
plain text — the stale-sensor banner showed the word "warning" clipped by the icon's 24 px square to
"wa", and the connection indicator showed "wi". It had been that way since the shell was built.

Icons are Unicode glyphs and CSS shapes instead. That fixes it offline too, which matters: this is a
LAN-only app and a Google Fonts link is a network fetch that a greenhouse Pi cannot always make.
Dropping `MatIconModule` also took **19 kB off the initial bundle** — more than the whole gauge
feature added.

## The tab icon

**The icon files in `apps/web/public` and `apps/hub-web/public` are generated, so never edit one by
hand.** Both apps show one mark, a storm cloud with a lightning bolt: on a dark azure tile for a
controller, and on a light azure tile for the hub, so the two can be told apart in a row of tabs.
The mark and the two palettes live in [../tools/lib/favicon-mark.mjs](../tools/lib/favicon-mark.mjs). After
changing either, run `node tools/build-favicons.mjs` and commit what it writes: `favicon.svg`,
`favicon.ico` for browsers that take no SVG icon, and `apple-touch-icon.png` for a phone home screen.

## The gauge

Ranges, bands and `pickGaugeColor` come from `@tempestas/domain`, not from the component, because the
rules engine and the gauge have to agree about what "orange" means. What each band _looks_ like is
this app's business and lives as `--temp-gauge-*` custom properties in `styles.scss`, picked darker
and more saturated than Material's defaults — a pale amber and a pale green are the same colour on a
washed-out phone screen in sunlight.

Three properties are load-bearing rather than cosmetic:

- **A null value renders an em-dash and the word "unknown", and draws no arc at all.** Never a zero.
  "0 ppm" reads as extremely low, which is the one direction that runs the burner.
- **Nothing is conveyed by colour alone.** Unknown says "unknown"; an energised relay says "ON".
- **The arc is clamped**, so a reading outside the configured range fills or empties it rather than
  drawing past the track.

`:host` sets `display: block; min-width: 0` because the grid item is the host element, not the
figure inside it, and an inline host will not shrink below its content.

## The hardware screen

`/nodes`, headed **Hardware**, lists every node as a controller or an agent, with its status, whether it is online, its device count and agent. It
follows `node:state` over the socket: a node going offline, coming back, announcing itself as
pending, being admitted elsewhere or upgrading its agent shows without a reload. Admit and disable
also refetch the list after they succeed, so the button still works with the socket down. See
[Realtime](Infrastructure/Realtime.md).

Once a zone exists, **Admit** first asks which zone the node goes in. A node already in a zone
starts on that one, and is not offered "No zone yet", since the server cannot take a node out of a
zone. A node in none is offered "No zone yet", and with exactly one zone it starts on that one. With
no zones it admits straight away. Admit waits until the zones have loaded, so an empty list on the
way in never reads as "no zone exists". A follower offers no Admit, no Disable and no zone, since
the system changes on the leader only; see [On a follower](#on-a-follower).

### Controller or agent

No page says node, which is a word for the code; the words a page uses are in the
[Glossary](Glossary.md). A node's `isController` says which of the two its card names, and the server
answers it from what it already knows (`common/controller-names.ts`): the node named after its own
host is a controller, and on a follower so is the one named after its leader. Everything else is an
agent. So a leader lists its followers as agents, since nothing tells it that they run a server, and
so does any server for a controller whose agent is not named after its host, or a follower for a
leader it reaches by IP address.

### Adding a machine

**Add hardware** first asks whether this is a **Controller** or an **Agent**, then for its name and
kind, and answers with one command to paste on it. Under Controller is Agent and web app; under Agent
are the Linux agent and the Pico. The choice only sorts the kinds: the request carries the name and
the kind, as `AddMachinePayload` says. The
command carries a one-time code that works for 15 minutes. The dialog then follows the machine: the
command goes as soon as its code is used, and a machine that says hello is admitted, in no zone and
with no relay lines. The code is shown only there, so losing it means cancelling the machine and adding
it again.

- **Machines waiting to join** are listed above the nodes, with their name, kind and when their code
  stops working, never the code. The list follows `machines:waiting` over the socket. **Cancel** takes
  the code out of use at once, and removes the broker login of a machine that used its code but never
  said hello. A machine that shows its code as used when nobody ran the command means someone else used
  it: cancel it.
- **A name a node has asks first.** A machine whose card was reflashed can take its old node's place.
  The dialog says what is cut off, what is kept, and that the new machine holds no relay lines until
  its configuration is sent, and makes no command until **Replace … with this machine** is ticked. A
  disabled node stays disabled, and the dialog says so. The leader's own node cannot be replaced.
- **A machine that uses its code and never connects** is taken off the list after 15 minutes, with its
  broker login. The list shows when. Add it again for a new code.
- **A login left on the broker under a name no node has** is
  taken over when the code is used; see [Join codes](Safety.md#join-codes).
- **A kind that cannot be added says why.** An agent needs this leader's own mirror to serve
  [`/join`](Infrastructure/Apt%20Mirror.md#the-join-command); the server asks the mirror each time.
  An agent with its own web app waits for
  [#428](https://github.com/gregunderwood/tempestas/issues/428), and a Pico for
  [#224](https://github.com/gregunderwood/tempestas/issues/224). With no kind of either to add, the button is
  disabled beside the reason, and no code is ever made.
- **The command names the leader as `<host name>.local`**, never the address in the browser, which
  can be a tunnel or the hub.
- **On a follower, and through the hub**, there is no button. A follower's page says that hardware is
  added on its leader, by name; the hub's says that it is added on the leader's own dashboard. The server and the hub refuse the request too.

What the command does on the new machine is in
[Joining with one command](Infrastructure/Packages.md#joining-with-one-command).

⚠ The code and the machine's broker password cross the LAN in clear; see
[Join codes](Safety.md#join-codes).

## The sensors screen

`/sensors` lists every sensor that has reported or that a node declares, each metric with its
latest value and its calibration offset, how it was set and when. It stays live over
`calibration:changed`, so an offset set in another browser shows without a reload, and so does the
**Recent changes** card, which fetches the log again on each push. The steps for a person are in
[Calibrating sensors](Calibrating%20sensors.md); what an offset does is in
[Readings](Infrastructure/Readings.md#raw-and-calibrated).

**Calibrate in one medium** walks four steps. **Choosing**: a metric, a window of 1, 2, 5 or 10
minutes, at least two sensors and a reference, the mean or one trusted sensor. **Averaging**: a
countdown and a progress bar while the window fills, because the server averages the readings
_already stored_ over the window, so the page waits for the window to pass before it asks.
**Reviewing**: each sensor's average, current offset and proposed offset, with any warning under
its row. **Confirmed**: the offsets are saved, from the next reading on.

Every step that writes says the same thing first: _This changes the readings the heater and CO₂
rules act on, from the next reading on._ The proposal's **Confirm offsets** sends exactly the
offsets shown, and stays off while any is beyond its limit, so the server's
`400 CALIBRATION_BEYOND_LIMIT` is a backstop. **Set by hand** checks the typed offset against the
same bound before it can be saved, and **Clear** asks before it sends. A follower offers none of
these, since only the leader writes calibrations.

The [node screen](#the-node-screen) shows each sensor's offsets too, under its sensor, with a link
here.

## The system screen

`/system` says what the controller runs and what its own apt source offers, from the `release` in
`system:status`, so it is live with no polling: a newer release's version, when its index was
signed and its notes, or that the controller is up to date. Below it, the mirror's last sync and
outcome with **Sync now**. How the server reads these is in
[Upgrades](Infrastructure/Upgrades.md#what-a-machine-can-upgrade-to).

When the source offers a newer release, **Upgrade to X** asks once more, then sends
`POST /api/system/upgrade` and follows that one request with the shared progress from
`@tempestas/system-upgrade`:

1. **upgrading the unit first**, "Upgrading the upgrade unit first, so it takes the request for
   0.5.0", only on a controller whose `tempestas-upgrade` predates release requests, until the server
   leaves the release request after the unit step installs (see
   [Upgrades](Infrastructure/Upgrades.md#a-machine-whose-unit-predates-release-requests));
2. **requested** until the upgrade unit takes it, which `release.pendingUpgrade` shows;
3. **installing** once the unit's `status.json` names the request;
4. **restarting** when the socket drops, as apt restarts the server;
5. **reconnecting** when the socket is back, until the first status after it;
6. **installed**, "Installed 0.5.0, was 0.4.0", or **refused** or **failed** with the unit's or
   apt's reason and the version the controller still runs, naming the unit step when that was the one
   refused or failed, or **held** when the server did not go on to the release after the unit
   step, as when lights came on in between. A request no `status.json` names within two minutes of
   the press, or of the server leaving the release request, by the browser's own clock, fails as
   never taken.

A page opened part-way picks up a request that waits or a release the unit is installing from the
same status, taking the server's `isUpgradeRunning` for whether an `installing` is still live, so
the controller's clock and the browser's are never compared. While an upgrade runs, the button is gone,
so the progress is never under a button that would start another.

- **An old upgrade unit.** When the server knows the controller's unit predates release requests, the
  page says the upgrade upgrades the unit first. When one refused a release request anyway, with
  v0.4.0's "Only a tempestas package can be upgraded.", as when the server could not read the
  unit's version, the page says the unit is older than release requests and nothing changed, and
  its one button becomes **Upgrade the upgrade unit, then X**, which sends
  `shouldUpgradeUnitFirst`.
- **The notes** are rendered from GitHub's markdown: headings, lists, bold, emphasis, code and
  links. They are read into blocks and rendered as text, never as HTML, since the mirror's notes
  are unsigned, and only an `http` or `https` address becomes a link.
- **Lights.** While any `lights` device is on, the button is off and the page names each light
  and why: an HPS lamp that drops out during the restart needs about 15 minutes to restrike. The
  server refuses the request too, so a page that missed a push cannot drop a lamp.
- **The leader's warning.** On the leader the page says, before anything is asked, that its rules
  stop while the server restarts, that a node's relays go to their fail-safe levels if the restart
  outlasts its dead-man, and that this controller's own agent's relays do while it restarts.
- **Through the hub** the page shows the version and the release read-only, with no Upgrade and no
  Sync now, since the hub's proxy refuses every write.
- **No rollback button.** A failed apt run leaves what was installed. Taking the server back is
  by hand, because its migrations must be reverted first, so the page links the steps in
  [Packages](Infrastructure/Packages.md#updating-it), and the Hardware page for each node's agent.

## The node screen

`/nodes/:slug` is the drill-in: live gauges, then min, max and average per metric across the last
three **day and night periods**, most recent first, so the one still running is at the top — with
**the clock time of each extreme**. The API returns them chronologically, which is the sane order
for any other caller; reversing them is a presentation choice made in the component. A 38 °C peak at 14:00 is the greenhouse working; the same peak at 03:00 is
a fault, and the value alone cannot tell them apart.

Under the gauges, **Software** shows the agent the node runs. With a newer release offered, it
has an **Update to X** button. Pressing it first says what will happen: the node restarts, its
relays go to their fail-safe levels for a few seconds, and it goes back to what it runs now if the
new version does not come up healthy. The confirmation goes away if the offer changes, the update
becomes blocked or the page moves to another node, and the request carries the version confirmed,
so a version nobody saw is never sent. While the request is on its way the card says "Sending…"
instead of offering the button again. Then progress follows the node's own reports over
`node:state`, and the result and its reason stay on the card. **Roll back to Y** appears straight
after a healthy update. When the server would refuse, the buttons are disabled and the card says
why. A node that cannot update from here, such as a MicroPython agent before contract 1.1, says so
instead of "Up to date." See [Nodes](Infrastructure/Nodes.md#updating-a-node-from-the-web).

Under Software, **Configuration** shows a node's sensor and each device's relay line: its pin,
whether it is active-low, and what the load does while the agent is cut off, from the server's
`configuration` summary. **Edit sensor** opens a dialog that saves `sensorSettings` with
`PUT /api/nodes/:id`, checked first against the agent's own limits from `@tempestas/domain`,
and shows only the settings the chosen sensor reads; saving sends nothing. **Send to agent** first
lists what the send changes against the send the node runs (`configuration.runningSend`), each
line claimed, changed, kept or released, and warns:

- a load whose on level is the level its pin rests at from power-on, low on BCM 9–27 and high on
  BCM 2–8, runs until the agent claims the pin;
- a released line is driven to its old cut-off level by the restart that applies the send, and is
  held there until the board restarts, then at its power-on level, with no device left to switch it;
- a node running a revision this server did not send cannot be compared, so the confirmation says
  so;
- applying any change restarts the agent, so every claimed line goes to its cut-off state, on or off
  as chosen, and a load turned off waits out its on delay. Each device with rules off is named with
  the state the restart leaves it in, since nothing switches it back.

**Hold time**, beside the relay lines, is the node's dead-man: how long it keeps each relay as it is
after losing the server. The time shown is only ever the one the node reports, or the 30 s an agent
too old to report one is known to run. Under it the card says when nobody has chosen a time, when
one is chosen but not sent, and when one was sent but the node refused it, did not answer or does
not report it yet. When no time is chosen here and the node reports another, it says the next send
puts the node back to the default. **Set hold time** opens a dialog in minutes and seconds, both
blank for the default, and saves `deadManS` without sending. The confirmation gives the new time and
the old one, names what each load then does, and the restart warning above still applies: any send,
this one too, passes every line through its cut-off level. A follower cannot set it, and an agent
before contract 1.7 is offered no button, only what it will really do and that it needs updating.
Each send in the list says the time it carried.

The request carries exactly what the card showed, and the confirmation goes away if that changes,
so the server's `409 CONFIGURATION_CHANGED` is a backstop, not the usual path. Then the card says
"Sending…", then waits for the node's answer. Below, the newest five sends show their revision,
outcome and time, and a refusal's reason and each refused pin, fetched again from
`GET /api/nodes/:id/configurations` whenever `node:state` brings a new send or outcome. When the
server would refuse, the button is disabled and `cannotSendBecause` says why; on a follower the card
is read-only. A node configured on the node itself says so instead. See
[Nodes](Infrastructure/Nodes.md#configuring-a-node-from-the-web).

Under Configuration, **Board** shows what the Pi is and has on: its model, I2C, 1-wire and its pin,
the probes found with their temperatures, and for each relay whether the Pi holds its cut-off level
while it boots, will from the next reboot, or does not. **Edit board** opens a dialog that saves
`boardSettings`, offering the pins this board's header has, with a pin a relay or I2C holds shown
but not selectable; a bus set by hand in `config.txt` cannot be changed there. Saving sends nothing.
The Configuration card's confirmation then lists each change to the boot settings, and warns that a
released line loses its boot level. A level set by hand is never taken out, so it is not listed, and
a send that changes only the hold time lists none and needs no reboot. When the node reports that its new settings are written, the card
says a reboot is needed. **Reboot** asks first: the relays are unsupervised until the agent is back
and puts each at its cut-off state, the hold time does not cover a reboot, and each load whose boot
level is not in place is named. For the machine tempestas itself runs on, it says every other node
holds its relays as they are for its own hold time, up to 15 minutes, and then cuts them off. When the node's helper refused, the card
says why and does not say a reboot is needed. On a node that takes none of this, such as a MicroPython
one or an older agent, it says so. When such a node was given boot levels before, as after a roll back
of its agent, this card and the send's confirmation warn that the Pi keeps them, and name each line
that differs from them. See [Nodes](Infrastructure/Nodes.md#its-board-and-rebooting-it).

For DS18B20 probes the sensor dialog lists the probes the node found, by id and with a live
temperature, to be named: warming one in the hand shows which it is. One left with no name is not
read, and a named one that is no longer on the bus is kept and said to be missing. A node that
reports no board still asks for ids, one a line.

**Zone** says which zone the node is in, and so whose rules its readings count for. For a pending or
disabled node it says instead that its readings are dropped, so they count for no zone's rules.
**Change zone** opens a dialog that saves `zoneId` with `PUT /api/nodes/:id`, and before saving says
whose rules lose the node's readings and whose gain them, from their next run, or for a pending or
disabled node that they count only once it is admitted. With no zones it points at the zones page
instead, and it waits until the zones, nodes and relays are all current, saying so if any has fallen
behind. A node cannot be taken out of every zone from here.

The dialog also says what the move leaves behind (`features/nodes/zone-departure.ts`). The node's
relays do not move with it: each keeps its own zone. When the node is the only one its zone's owned
roles could read, and the zone has a relay with that role under rules, the dialog names those roles
and says they will be left with no sensor, doing what their "If its sensors go quiet" setting says,
with the banner up until the zone has a sensor again, since the engine decides an owned role with no
candidate sensor by its `onStale`. Save stays disabled until a person ticks that they accept it. The dialog
reads the page's live zones, nodes and relays, so a push while it is open, such as a relay put under
rules or this node moved elsewhere, changes the warning; a change in the zone or roles it names
clears the tick, and if any of those sources falls behind, Save waits and the dialog says why. The
engine reads the newest reading of each admitted node in the zone however old, and the web's copy of
a node can lag its readings, so the check errs towards warning: the moving node counts as a
candidate once admitted, for any source that could read it, including any `sensor:` key under its
slug, while a staying node counts only once it has reported and matches the role's source. This is a
preview: the server makes the same check against its own readings and relays, and refuses a move
whose acknowledgement does not name that zone and every role it finds
(`ZONE_MOVE_LEAVES_ROLES_WITHOUT_SENSOR`, 409). An acknowledgement naming more roles is enough. The
dialog then shows the server's zone and roles, clears the tick and asks again, sending that
acknowledgement. The sources count as current only while the socket is connected.

A follower shows no Change zone, and its server refuses every change to a node, its name, location
and sensor settings included, with `CONTROLLER_IS_FOLLOWER`.

There is no combined 24-hour row, deliberately: the burner is enrichment by day and heat by night,
so a figure spanning both describes neither. See
[Readings](Infrastructure/Readings.md#day-and-night-not-24-hours).

### These figures are a query, not a push

The gauges arrive over the socket; the statistics do not. Left alone the table freezes while the
gauges keep moving — and the running period is by definition still accumulating, so it drifts
further the longer the page is open. So a new `reading:latest` from **this node** re-queries
them, **throttled to once a minute**: the first new reading opens a 60 s window and the query runs
at its end. A reading no newer than the newest one the page held when it asked is already in
them, so the readings the page opens with, and the one the socket replays on connect, start no
window. It also re-queries **the moment the running period ends**, when every row shifts.

There is no timer. A node that has gone quiet adds nothing to its statistics, so they are not
re-queried until it speaks again.

Slow on purpose: a min or max a minute old is not misleading, and each refresh is three periods of
aggregate queries against the readings table on an SD card. Refreshing on every `reading:latest`
would be a round trip every 10 s per open browser.

The node itself, which feeds the top bar's "online" or "offline", comes from `injectLiveNodes`
and follows `node:state`, so a reboot shows offline and then online without a reload, and so does
a node that stays connected but stops sending readings.

**The boundary instant comes from the server** as `nextBoundary`. A client that worked it out
itself would be a second definition of night, free to disagree with the one driving the relay.

Rows are labelled by **kind** — "Day", "Night", "Day so far" — and identified by a dated span, not
by "last night". Which night is "last" depends on whether it is currently night, and a label that
is right half the time is worse than one that never claims it.

Two mechanics worth knowing:

- **The route must be declared before `nodes`.** Angular matches in order and `nodes` is a prefix
  match, so it swallows `/nodes/elantris` if it comes first.
- **A required `input()` has no value in the constructor.** The stats query is driven off
  `toObservable(this.slug)` rather than read once, which also handles moving between two nodes —
  the router reuses the component instead of building a new one.

Every figure on it can legitimately be absent and renders as an em-dash. A window with no valid CO2
has no CO2 average. A metric the node never measures, such as humidity on a pipe-probe node, gets
no gauge and no block at all: a block of dashes would read as a broken sensor rather than one that
was never there.

Each relay on the node is listed with three things beyond its name and pin:

- **Its state in words**, "ON" or "off", because colour is not readable on a phone in sunlight and
  an energised relay here can mean a propane burner is alight.
- **Whether anything is driving it**, "automatic" or "manual". An idle relay under manual control
  and one the rules engine is deciding about look identical otherwise.
- **The minimum-off hold while one is in force**, "held off until 14:05 (300s minimum off)". The
  interlock is invisible otherwise, and "why is it not coming on?" is the question it produces.

## The dashboard

Four panels, every one of them fed by the socket. None of them polls, and none of them switches
anything: there are no relay buttons here, and never `force-on`.

- **Hero.** One line of system state, with the worst problem first: offline, then following,
  failing rules, quiet sensors, warnings, and finally "All zones running normally". Under it are
  when the rules last ran and how many nodes are online. Below that is a tile for each zone and
  role that tempestas drives, with the reading that role is controlled on, the decision in words
  ("ON · below setpoint") and how long ago it was made.
- **Stat cards**, one per node:
  - each metric as a large figure, with a trend chip and a bar showing where the figure sits in
    the gauge's range, in the band colour;
  - an age line;
  - each relay's state in words, "ON since 14:02" or "off", with the date when it switched on
    before today.
- **Needs attention**, read-only:
  - the socket being down;
  - a follower that is not leading;
  - nodes waiting to be admitted, or on a follower, nodes whose readings it does not record;
  - probes quiet for over two minutes;
  - zones whose rules failed;
  - decisions that warn.

  Each one links to the screen that deals with it. When the list is empty it says "Nothing needs
  you."

- **Activity**: relay switches, rules decisions that changed since the previous cycle, newly
  failing zones and failed dispatches, newest first, each with its clock time. The panel shows
  when the rules last ran.

A server that stops leading forgets its rules cycle without saying so on the socket, so the
client drops its cycle as soon as a status says `isLeading: false`. The tiles, the warnings and
"Rules ran" then show nothing rather than a follower's stale decisions, and the activity log treats
the next cycle as its first. The zones page shows the
[follower's notice](#on-a-follower) above its cards instead, so an ageing cycle never reads as
stalled rules there.

## On a follower

A follower's pages show the system without the controls that would change it. On a controller that
follows elantris the dashboard's headline says "Following elantris: rules run, and changes are made,
there". The Devices, Nodes, node, Zones and Sensors pages each open with the shared notice
`<temp-follower-notice />` (`shared/follower-notice.ts`): "This controller is a follower: rules run,
and changes are made, on elantris."

- **The leader's name comes from `SystemStatus.leaderName`**, which the follower's server reads from
  the host in its `MQTT_URL`. When that is missing, an address by number or the follower itself, the
  pages say "the leader".
- **Devices** shows no Add device and no Turn on, Turn off or Edit, and its Automation
  switch is disabled, so it still says whether the rules drive the device.
- **Hardware** shows no Admit, Disable or Add hardware, and no Cancel on a machine waiting to join. **A node's
  page** shows no Change zone, Edit board, Reboot or Set hold time, and its configuration and update
  cards cannot send. Its Hold time says only what the node reports, since the time chosen on the
  leader is not copied.
- **A node pending on a follower may be admitted on the leader**, since admission is not copied
  between them. So the Hardware page, the node's page and the dashboard's "Needs attention" say only
  that this controller does not record its readings, never that it receives no commands or waits to
  be admitted.
- **Zones** shows no New zone or Apply a template, and **Sensors** no calibration.
- **The server is what protects.** A page does not know its role until the first `system:status`
  arrives, and a refused request shows the server's message. See
  [Multi-Controller](Multi-Controller.md#a-followers-server-refuses-every-change).
- **A page that gains a control that changes the system hides it on a follower**, with `isFollowing`
  from `shared/leadership.ts`. The server refuses the request without being told.

Every figure that can be unknown renders an **em-dash**: a tile's reading, a stat's value, its
trend and its range bar, and the count of agents online before the first status arrives.

### The trend is since the period began, not since some minutes ago

The trend chip shows the change since the **start of the day or night now running**, because the
burner does enrichment by day and heat by night, and a change that straddles dusk describes
neither. The baseline is each sensor's first reading in that period. The client asks each node's
`day-night` stats for the period's `from`. Once a sensor's live reading falls inside that period,
it asks for that one sensor's first reading since `from` (`nodeId` with `sensorId`, `order=oldest-first`,
`limit=1`). A probe that was quiet at the boundary gets its baseline as soon as it speaks again,
and a probe that has been quiet all period is never asked about. Per sensor matters: a node's
readings are interleaved, so one chatty probe would otherwise push a quieter one off the end of
any row limit.

The period is fetched again at the server's `nextBoundary`, never at a boundary the client works
out for itself. A failed request, or a sensor whose first reading has not landed yet, is tried
again after a minute, and nothing is asked faster than that, even when a phone's clock runs ahead
of the server's and the boundary looks already past. A period that has ended is dropped rather
than shown under the wrong label. Both requests are background requests,
so a failure leaves an em-dash and raises no snackbar.

### The activity log outlives the page

`ActivityLog` is a root service, so leaving the dashboard and coming back keeps its history. The
shell starts it when the app opens, and it keeps the newest 30 entries. It reads
`recentDevicePushes`, every push in arrival order and numbered, rather than the latest push per
device, so a relay switched on and off between two reads logs both. A failed dispatch is logged when it first fails, not again on every cycle while it
keeps failing. When it starts it loads the device list once, so each relay's first push is
compared with a known state rather than with the clock. The controller stamps `onAt` and the phone
stamps the push, and the two can be minutes apart. Only a device missing from that list falls
back to counting as a switch when its `onAt` or `offAt` is within a minute of the push, so opening
the page does not replay every relay as news. Rules decisions are compared with the
previous cycle, so the first cycle after the app opens is the baseline for decisions and records
none. Failures are different: a zone already failing, or a dispatch already failing, is logged
from that first cycle, because it is happening now.

### Cards are pinned, not gridded

The dashboard's node cards, the zones page's zone cards and every report's cards sit on a shared pinboard
(`shared/pinboard/`). Each card goes into whichever column is shortest, so a short card leaves no
gap the way a grid row would. The pinboard measures each card's real height. Every column has
the same width, so a card's height holds wherever it moves. Empty columns are kept, so a lone card
is one column wide rather than stretched across the page. Once cards are placed and measured,
they stay in their columns as their contents change. A new card goes under the shortest column and
a removed card leaves its gap, so neither moves the others. The whole board repacks only while it
is first being measured and when the column count changes. After a column change it measures
every card once the new columns are drawn and packs again from those heights, because a card that
did not change size reports nothing on its own. Moving a card rebuilds it, which would drop
keyboard focus inside it. A change of card order also repacks the whole board, in the new order.

### Arrange mode

The order of the cards is a person's choice, not alphabetical. On the dashboard and the zones
page the top bar has an **Arrange** button. Only while it is pressed does each card show a
labelled **Drag** handle and **Move earlier** and **Move later** buttons, so a scroll on a phone is
never taken as a drag. The board says it is arranging in words as well, and the pressed button
carries a tick, so the mode is never shown by colour alone. Every handle and button is at least
3rem tall. **Reset order** sits beside Arrange while it is on.

- **Dragging** uses `@angular/cdk/drag-drop`, one drop list per pinboard column, joined by
  `cdkDropListGroup`. A drop becomes a position in the card order: just before the card the dragged
  one landed above, or just after the last card of the column it landed at the foot of.
- **The move buttons** are the keyboard and screen reader route, since CDK dragging is pointer
  only. Each step swaps a card with its neighbour in the order, and focus follows the card to the
  same button even when it changes column.
- **The order is kept in `localStorage`**, under `tempestas.card-order.dashboard` and
  `tempestas.card-order.zones`, so each browser has its own arrangement and nothing is written to
  the server. A card missing from the saved order, such as a newly admitted node, goes at the end.
  A saved entry for a card that no longer exists is ignored. Storage that is blocked, full or holds
  anything but a list of strings falls back to the default order without an error.

The order logic is plain functions in `shared/arrange/card-order.ts`, specced there.
`injectCardArrangement` binds a page's order to the top bar's buttons through the root
`ArrangeMode` service, and leaving the page withdraws it and turns Arrange off.

### Each card still shows a reading's age

The shell banner fires only when an **owned role** goes stale or has no sensor. A node can go quiet without that, so
each card carries its own age and marks itself after two minutes. A confident number with nothing
saying how old it is is how somebody trusts a reading from an hour ago.

## The last 24 hours on a zone card

Each zone card shows the last 24 hours: a line per probe, with the probes the rules are deciding
on in blue, the low and high and roughly when, and under it a strip per device in the zone,
coloured on, off or unknown. When the rules act on a value worked out from several probes (`mean`,
`min`, `max` or `node:`), that value gets its own thick blue line, worked out bucket by bucket
from the probes that reported, and its probes are drawn plain, unless another role reads one of
them on its own through `sensor:`. It answers "how often did the heater run last night, and how
cold did it get?".

- **One request for every zone**, `GET /api/zone-history`. Readings come as five-minute buckets
  (see [Readings](Infrastructure/Readings.md)); each device's runs come as contiguous spans built by
  the same `relay-spans.ts` as the equipment runtime report, so the two agree on what unknown means.
- **Unknown is drawn apart from off**: hatched, where off is a plain fill. No history, an
  `energised = null` row and a node that was offline are all unknown. Time before a device was
  added is left empty rather than unknown, as on the reports screen.
- **A start follows a known off**, as in the report, so a node reappearing with the relay on is
  not counted.
- **Live, with no polling.** A pushed reading is added in the browser to the bucket the server
  would put it in. Each probe keeps raw readings only for its newest bucket and folds the rest, no
  further back than the window, so a page left open for days with nothing switching stays small.
  A device switch or a node change fetches the history again, and a pushed switch is drawn on its
  strip at once, from its `onAt` or `offAt`, in case the refetch reads the table before the
  transition log has written it. The last span of each strip runs on to now, and the
  window moves every 30 seconds.
- The chart is inline SVG from a pure geometry function (`zone-history-view.ts`), with no charting
  package. The text and strips are HTML, so they stay sharp at any width. Time labels are whole
  local quarter-days in the zone's own timezone.
- A history that fails to load says so on each card and leaves the rest of the card alone; it is
  not one of the sources that hold the page back.

## The reports screen

`/reports` answers the questions a list of raw rows never did: was it a good night, is the heater
working harder, did the pumphouse get close to freezing. It shows one report at a time, under a
`mat-tab-nav-bar` of five tabs, each with its own URL so a report can be bookmarked and the back
button moves between them: `/reports/runtime`, `/reports/freeze-margin`, `/reports/time-in-range`,
`/reports/node-health` and `/reports/co2-enrichment`. On a phone the tab bar scrolls sideways
behind Material's pagination arrows. The page title names the report, such as `Freeze margin -
Reports - tempestas`. `/reports` itself opens the report viewed last, remembered in browser
storage, or runtime when there is none or the storage is blocked.

Each report is its own lazily loaded component that owns its request and its socket refreshes, so
only the shown report fetches and listens. Leaving a tab destroys it, which stops both; coming back
fetches fresh. The five share `ReportSection` for the heading, the loading and failure lines, the
empty line and the pinboard its cards pack into, and `report-live-refresh.ts` for the refreshes below.
Reports pack their cards but offer no arranging. A report's first load shows a spinner, announced
politely as "Loading …", and blank placeholder cards roughly the size of its cards, so the page does
not jump when the figures arrive. A refresh of a report already shown keeps its cards, and a failed
refresh keeps them under the out-of-date line.

Equipment runtime is the first report: a card per device with its hours on, starts, shortest run and
unknown hours, a bar per day, and a day-by-day table. Freeze margin follows: a card per zone with a
heater or heat tape, a row per night with the coldest reading, the heat at that moment and the hours
below the warning, and a red line under any night where the heat was off, unknown, or on and not
keeping up. The latest week shows; earlier nights fold away. Time in range comes next: a card per
zone with a node, naming the rules that bound it (or saying there is no lower or upper bound), the
share of read hours in range for nights and for days apart, and a row per daylight and night period
with the night's lowest temperature and humidity or the day's highest temperature, humidity and CO2,
the hours below, in range and above (a side with no bound has no column), and the share with no
readings. The latest fourteen periods show; earlier ones fold away. Agent health comes after it: a
card per zone listing the periods its sensors were stale, each with its start, its end (or "Still
stale") and what the rules did — held its last state, turned on or turned off — then a card per
admitted node listing its gaps in readings, reboots and agent updates in one timeline, newest first,
with the latest seven showing. CO2 enrichment is last: a card per zone with a CO2 probe and a CO2
generator, naming the burner rule's target (or saying there is none), the average CO2 over the month
and the share of read hours below the target, the generator's hours and the exhaust fan's hours
while it ran, and a row per day with the same figures and the share with no readings. Unknown relay
hours show beside the hours on, never folded into off. A zone with no target has no hours-below
column, and one with no exhaust fan no exhaust column. The latest week shows; earlier days fold
away.

While its tab is shown, each report follows the socket. Equipment runtime and freeze margin are
fetched once and fetched again whenever a device switches or a node goes offline or comes back, so
they follow the relays without polling. Freeze margin is also fetched again when a heated zone's
reading arrives at least one 10-minute bucket past what it last covered, because tonight's row
drifts colder without any heat switching. Time in range follows readings only, fetched again once a
zone's reading is 15 minutes past what it last covered: it reads 30 days of readings, which is a
heavy query on the Pi. CO2 enrichment follows readings the same way, on the same 15 minutes, since
it reads the same 30 days. Agent health is fetched again on any node push, since a node going quiet,
coming back or rebooting is what changes it, and whenever the set of zones and roles running on a
stale policy in the `rules:cycle` changes, which is when a stale-sensor period opens or closes. The
leader writes the period before it publishes that cycle, so the refetch finds it; if that write
fails, the next node push brings the period in. The server side, and the rules for unknown spans,
midnight and offline nodes, are in [Reports](Infrastructure/Reports.md).

It replaced a Readings screen that listed the latest hundred rows, newest first. `/readings` still
redirects here so an old bookmark does not land on the dashboard by way of the catch-all. The
`/api/readings` endpoints stay: the dashboard and the node screen read them.

## Realtime is a patch, never the source

`GET /api/devices` is authoritative — the server derives `isOn` from `onAt`/`offAt`, and a socket
message can always be missed. So the socket feed _patches_ what the API established:

```ts
this.devices.update((all) => all.map((d) => (d.id === pushed.id ? pushed : d)));
```

Nodes follow the same rule: `GET /api/nodes` is authoritative and `node:state` patches it, and so do
zones, with `GET /api/zones` and `zone:state`.
Device, node and zone state are deliberately **not** cached or replayed by the server for the same
reason. Readings and system status are, because for those a stale-but-present value beats an empty
screen.

## Creating a zone

The zones page's **New zone** opens a dialog (`features/zones/new-zone-dialog.ts`) that saves
through `POST /api/zones`. It asks for a name, a slug made from the name until the slug is typed
over, and a timezone that starts as the server's own, from `GET /api/zones/defaults`. The new zone
has every rule off: no owned role, no rule, the default sensor policy (`mean`, two minutes) and the
chosen timezone, so it drives nothing, and its card says so. The server refuses a slug taken
(`ZONE_SLUG_TAKEN`), a slug that is not kebab-case (`ZONE_SLUG_INVALID`) and a timezone that is not
an IANA name (`TIMEZONE_UNKNOWN`), and a follower refuses with `CONTROLLER_IS_FOLLOWER`, so a
follower shows no New zone. Its rules then come from a reviewed template, below.

The created zone arrives in every open zones page over `zone:state`. See
[Realtime](Infrastructure/Realtime.md).

## Applying a rule template

Each zone card on the leader has **Apply a template**, which opens
`features/zones/apply-template-dialog.ts`. It lists the templates from `GET /api/zones/templates`
and, for the one chosen, shows every role with its setpoints and what it does when its sensors go
quiet, the sensor policy, the daylight window, the timezone it keeps, and any role the zone drives
now that the template would stop driving. For each such role it names every relay, whether it is on
right now, read live from the zones page, and what applying would do to it: switched off, left on or
switched on for heat, or left alone because it is held by hand. It says when the burner it switches
off is also the zone's night heat. While a zones page source is loading or has failed, or the
zone's card cannot be drawn, it says the role's relay state is unknown rather than that it has
no relay. Nothing is saved until
**Apply**, which posts `POST /api/zones/:id/template`. Cancel changes nothing.

When the template stopped driving any device, the dialog stays open after Apply and says what
happened to each, a device not confirmed off with the reason. When heat could not be confirmed on,
it says nothing was applied, and names the heat, why, and when it may come on. When no answer comes
back, it says the template may have been applied, and offers only to close.

A zone's card names each device in the zone that no rule on the card covers and that is on, or whose
agent is offline so it is not known to be off. So a device a template left running is still named after
the dialog has closed.

What a template switches, and in what order, is in [Rules and Climate](Rules%20and%20Climate.md#rule-templates).

The new rules reach every open zones page over `zone:state`. Each card lists its last three rule
changes from `GET /api/zones/:id/rule-changes`, naming the template and the address it came from,
and reads them again whenever a push moves the zone's `updatedAt` on. A follower offers no template
and says rules are changed on the leader. There is no free rule editor (#5): a template is the only
way a zone's rules change from the web app. See
[Rules and Climate](Rules%20and%20Climate.md#rule-templates).

## Adding and editing a device

`/devices` adds and edits devices in a dialog (`features/devices/device-form-dialog.ts`) that saves
through `POST /api/devices` and `PUT /api/devices/:id`. Saving switches nothing. Its limits are the
server's: a whole, positive BTU/hr rating up to `MAX_INPUT_BTU_PER_HOUR` (blank means none), a whole
on delay of 0 or more, and only the pins the node exposes that no other device uses. On a node that
takes its settings from the leader, which exposes no pins until it is sent some, that is any pin on
its board's header, BCM 2–27 on most, with one that carries I2C or 1-wire shown but not selectable.

It also asks what the load does **while the agent is cut off from the server**, off or on, with no
default. A device can be saved without it, but its node's configuration cannot be sent until every
device on it has one.

The pin and the on level decide which relay a device drives and what "on" means, so:

- a new device has no on level until one is chosen;
- an edit that changes either says what it does before saving;
- a device that is **on** cannot change either. The dialog locks both fields, and the server
  refuses with `DEVICE_ALREADY_ON`, because moving an energised device would leave its old relay
  running with nothing tracking it. Turn it off first. See [Safety](Safety.md) 3d.

After a remap the server reads the pin's last reported level under the new mapping straight away,
so a device whose on level flipped may show as on without anything having switched.

## Patterns to follow

### ✅ Type every call from the shared library

```ts
import type { Device, Node, Reading } from '@tempestas/domain';
```

The old client hand-duplicated its types and declared `Reading.id` as `number` when it is a UUID.
That mistake cannot compile now.

### ✅ Render an unknown CO2 as an em-dash

```html
{{ reading.co2 === null ? '—' : (reading.co2 | number: '1.0-0') }} ppm
```

Null means the sensor had no answer. Showing `0 ppm` reads as "extremely low", which is the one
direction that runs the burner.

### ❌ Don't put `force-on` next to an ordinary toggle

It bypasses the anti-short-cycle interlock on a propane burner. If it is exposed at all it wants a
confirmation, not a button beside "Turn on".

### ❌ Don't add a second place that handles HTTP errors

That is how the old client ended up with four of them and no coverage.

## Pitfalls

- **`nx serve web` needs the API.** The proxy sends `/api` and `/socket.io` to `:7000`; without the
  server running every screen is empty and the snackbar says the controller is unreachable — which
  is correct, and confusing the first time.
- **Never run `nx serve web` on the Pi.** 1.5–2.5 GiB of dev server on a 3.7 GiB machine puts Postgres
  and the sidecar in reach of the OOM killer. See [Development setup](Getting%20Started/Development%20setup.md).
- **Angular Material 20 is M3** and dropped `deeppurple-amber`, which the old app used. The theme is
  declared with `mat.theme()` in `styles.scss` rather than taking a prebuilt.
- **The budget is 1 MB initial / 2 MB error, and it is a tripwire, not a target.** The app is
  served over the LAN, so a few hundred kB more costs nothing anybody would notice, even on one
  bar of Wi-Fi in the pumphouse. The budget is there to flag a library pulled in by mistake, such
  as an icon font or a charting package; a warning means look at what was added, not squeeze the
  code to fit.

## When to update this file

- A screen moves out of placeholder status
- The shell's breakpoint, or how a page sets its heading, changes
- A dashboard panel gains or loses a source
- The error-handling contract changes
- The banner's trigger or wording changes
- A second realtime consumer appears
