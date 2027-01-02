# Agent Guidelines for tempestas

Quick-reference cheat sheet. For deeper docs, follow the links into `docs/`.

**This system runs a propane CO2 generator that doubles as the greenhouse's night heater.**
Getting a relay wrong can kill a crop or start a fire. That is why the safety doc is first in
every list below, and why "it compiles and the tests pass" is not the bar here.

## Before starting any response, ask yourself, does this involve:

- **Anything that can energise a relay, or any GPIO / dead-man / retain / failsafe question** → Read [./docs/Safety.md](./docs/Safety.md) **first**. Non-negotiable.
- **Any code changes** → Read [./docs/Code Quality.md](./docs/Code%20Quality.md) (TS strict, explicit return types, DTO/interface split, comments policy)
- Which word to use: controller, host, agent, machine or site → Read [./docs/Glossary.md](./docs/Glossary.md)
- Where a thing belongs / zones vs nodes vs devices / the hardware seam → Read [./docs/Architecture.md](./docs/Architecture.md)
- The MQTT topics, payloads, QoS or retain flags → Read [./docs/Infrastructure/MQTT Contract.md](./docs/Infrastructure/MQTT%20Contract.md)
- Node registration, admission, capabilities, `pending` → Read [./docs/Infrastructure/Nodes.md](./docs/Infrastructure/Nodes.md)
- The CPython agent on a Linux node (`apps/agent-linux`) → Read [./docs/Infrastructure/Linux Agent.md](./docs/Infrastructure/Linux%20Agent.md)
- The MicroPython agent on a microcontroller (`apps/agent-micropython`) → Read [./docs/Infrastructure/MicroPython Agent.md](./docs/Infrastructure/MicroPython%20Agent.md)
- Home Assistant, external automation, or "could HA run the rules instead?" → Read [./docs/Infrastructure/Home Assistant.md](./docs/Infrastructure/Home%20Assistant.md)
- Smart plugs, vendor sensors, pumps, "can we just plug it in?" → Read [./docs/Infrastructure/Off-the-shelf devices.md](./docs/Infrastructure/Off-the-shelf%20devices.md)
- Entities, schema decisions, queries → Read [./docs/Infrastructure/Database.md](./docs/Infrastructure/Database.md)
- Reading queries, stats, time windows, retention → Read [./docs/Infrastructure/Readings.md](./docs/Infrastructure/Readings.md)
- Socket events to the browser → Read [./docs/Infrastructure/Realtime.md](./docs/Infrastructure/Realtime.md)
- Exporting a site snapshot for a virtual environment, or a column that may hold a secret → Read [./docs/Infrastructure/Site Snapshots.md](./docs/Infrastructure/Site%20Snapshots.md)
- A schema change → Read [./docs/Infrastructure/Migrations.md](./docs/Infrastructure/Migrations.md)
- Deploying, releases, rolling back → Read [./docs/Infrastructure/Deploys.md](./docs/Infrastructure/Deploys.md)
- Packages, `.deb`s, installing with apt → Read [./docs/Infrastructure/Packages.md](./docs/Infrastructure/Packages.md)
- Version tags, signed GitHub Releases, the release key → Read [./docs/Infrastructure/Releases.md](./docs/Infrastructure/Releases.md)
- The LAN apt mirror, a machine's apt source, bench builds → Read [./docs/Infrastructure/Apt Mirror.md](./docs/Infrastructure/Apt%20Mirror.md)
- The root upgrade unit, asking a machine to install a version → Read [./docs/Infrastructure/Upgrades.md](./docs/Infrastructure/Upgrades.md)
- WiFi that does not come back, the network watchdog, NetworkManager settings → Read [./docs/Infrastructure/Network Watchdog.md](./docs/Infrastructure/Network%20Watchdog.md)
- Thresholds, hysteresis, the control law, DST → Read [./docs/Rules and Climate.md](./docs/Rules%20and%20Climate.md)
- Pins, polarity, relays, the SCD4x sensor, the boot window → Read [./docs/Hardware.md](./docs/Hardware.md)
- The Angular dashboard, error handling, the banner → Read [./docs/Web App.md](./docs/Web%20App.md)
- The hub at tempestas.app, signing in, sessions, the fake OpenID issuer, its host, deploys and rollbacks → Read [./docs/Infrastructure/Hub.md](./docs/Infrastructure/Hub.md)
- The product site at tempestas.ca, its home page and how-tos → Read [./docs/Infrastructure/Site.md](./docs/Infrastructure/Site.md)
- Tests (`*.spec.ts`) → Read [./docs/Testing.md](./docs/Testing.md)
- Starting an issue, or what its PR should show: screenshots, a walkthrough, API examples, a presentation → Read [./docs/Showcase.md](./docs/Showcase.md)
- Two controllers, failover, running on both greenhouse controllers → Read [./docs/Multi-Controller.md](./docs/Multi-Controller.md)
- "What's next" / "where were we" → Read [./docs/Roadmap.md](./docs/Roadmap.md)
- First time in the repo, or nothing runs → Read [./docs/Getting Started/Development setup.md](./docs/Getting%20Started/Development%20setup.md)

## Build/Test/Lint Commands

```bash
docker compose up -d                  # local Postgres 17 on :5433
npm run migration:run                 # apply migrations
npx nx serve server                   # API on :7000, HARDWARE_DRIVER=fake
npx nx serve web                      # Angular dev server (on the Mac, never on the Pi)
npx nx run-many -t lint,typecheck,test,build,migration-round-trip    # the gate — every project, Python and tools/ included
npx nx test server --coverage         # also the gate: thresholds are checked ONLY here
npx nx test hub --coverage            # and the hub's sign-in and session thresholds
                                      # GitHub Actions runs both on every PR: .github/workflows/gate.yml
tools/typecheck-ptah-scripts.sh       # local gate only: the walkthrough and demo scripts that import ptah
tools/check-demo-box-rule.sh          # local gate only: the demo config refuses every refused host, lists on the dev machine
tools/check-demo-names.sh             # also the gate: no demo shares its name with a walkthrough
tools/check-migration-order.sh        # also the gate: no new migration is older than a released one
ptah doctor                           # local gate only: no local copy of a ptah skill or tool
npx nx test server                    # one project
npx nx e2e web-e2e                    # Playwright smoke test, stubbed API and socket; not in the gate
tools/e2e-stack.sh                    # Playwright use cases on a real server with the fake driver; not in the gate
npx nx record-walkthroughs web-e2e     # paced walkthrough videos on that stack; not in the gate
tools/server-stop-check.sh            # a real server stopped with its broker or database away; not in the gate
tools/hub-site-check.sh               # the hub against the newest release's dashboard; the Gate workflow runs it
npx prettier --write .                # format
```

- **`npx nx run-many -t lint,typecheck,test,build,migration-round-trip` is the final step before declaring work done.** Not
  `test` alone: Vitest transpiles without typechecking, and the builds exclude specs, so only
  `typecheck` sees a type error in a spec. Two real type errors in phase 4.5 were invisible to a
  green test run.
- **`migration-round-trip` needs Docker running.** It takes every migration up, down and up again
  in a throwaway `postgres:17` container and compares the schema each time. See
  [docs/Infrastructure/Migrations.md](docs/Infrastructure/Migrations.md).
- **And `npx nx test server --coverage`**, which is where the thresholds are actually checked.
  They went unrun for four phases and were failing when phase 5 first looked.
- `npm run migration:generate -- apps/server/src/migrations/<Name>` needs the database up.
- There is no `serve` on `libs/domain`; it is consumed through the `@tempestas/domain` alias.
- **In a second worktree, check `NX_WORKSPACE_ROOT_PATH` first.** If the environment exports it
  pointing at the main checkout, Nx run from the worktree lints, tests and builds the main
  checkout instead, and still reports success. Override it on every call:
  `NX_WORKSPACE_ROOT_PATH=$PWD NX_DAEMON=false npx nx run-many ...`. Give the worktree its own
  `node_modules` too (`cp -al` from the main checkout is quick); a symlink leads Nx back to the
  main checkout the same way.

## Workflow: issue, branch, PR

Work is tracked on GitHub (`gregunderwood/tempestas`, public) with `gh`.

- **An issue first** for anything bigger than a typo: what and why, and how we will know it is
  done. A bug found mid-task becomes its own issue rather than a silent detour.
- **A branch per issue**, off `main`: `<issue#>-<short-slug>`, e.g. `12-zones-page`.
- **The cycle comes from [ptah](https://github.com/gregunderwood/ptah)**: its plugin, declared in
  [.claude/settings.json](.claude/settings.json), gives every session the rules and the five
  skills below, and its tools run as `ptah`, configured by [ptah.config.json](ptah.config.json).
  Both are pinned to the same ptah release, moved together. Install both once per machine:
  `npm install -g github:gregunderwood/ptah#v0.11.0` and
  `claude plugin install ptah@ptah --scope project`. ptah never runs in CI; its
  `ptah doctor` runs in the local gate.
  **Change the process in ptah, never with a local copy here.** See [docs/Showcase.md](docs/Showcase.md).
- **When an issue starts, plan its showcase** with the `ptah:plan-showcase` skill: the evidence its
  PR will show, posted on the issue before any code.
- **Related issues share a milestone**, and each one closes from its own PR: one PR per step.
- **Opening a PR follows the `ptah:open-pr` skill**: the gate, the PR body, and capturing the
  evidence the showcase plan lists.
- **Reviewing one follows the `ptah:review-round` skill**: rated rounds, the evidence checked
  against the plan, until only nits remain, then a `Nits addressed` clean-up with no further review.
- **Then the `ptah:present` skill** builds the PR's presentation from its plan and evidence.
- **Last, the `ptah:handoff` skill** writes where the work stands, so a fresh session can pick it up.
- **Merging is the user's call.** Do not merge your own PR; do not push to `main`.
- Deploying to elantris from a branch is fine for a bench test; say so in the PR, because the
  controller is then running code `main` does not have.

## Who owns what right now

`enabledRoles` on the zone is the machine-readable half of this. This table is the human half,
and until the rebuild is finished **two independent tempestas systems, elantris's and taldain's,
share one airspace** — keep it current or somebody wires a second controller onto a live relay.
Owning a role does not mean its load is running. The notes say what is wired, as of 2026-12-28 for
taldain and 2026-12-26 for the rest, and
[docs/Rebuilding the greenhouse.md](docs/Rebuilding%20the%20greenhouse.md) says where each
controller and agent stands.

| Role            | Owner today              | Notes                                                                                    |
| --------------- | ------------------------ | ---------------------------------------------------------------------------------------- |
| `co2_generator` | **tempestas** (elantris) | elantris's Greenhouse zone, BCM 5; its rules are off, so nothing drives the burner       |
| `heater`        | **tempestas** (patji)    | Pumphouse zone; fails ON. patji is on the bench, not installed. See docs/Pumphouse.md    |
| `heat_tape`     | **tempestas** (patji)    | Pumphouse zone; fails ON. On the bench with the heater                                   |
| `exhaust_fan`   | nobody                   | Disconnected. taldain claims its line, BCM 20, cut-off level off, with no rule           |
| `lights`        | nobody                   | Disconnected. taldain claims their lines, BCM 21 and 26, cut-off level off, with no rule |

**Reconnect no load to taldain** until its line is claimed with a chosen cut-off level and its
[boot-window levels](docs/Safety.md#the-boot-window-hazard) are applied, which they are not yet.

Creating a device row for a role tempestas does not own is **safe for the rules engine** —
ownership is explicit in `enabledRoles`, never inferred from which device rows exist. See
[docs/Architecture.md](docs/Architecture.md). It is not safe on a node the leader configures:
sending that node's configuration claims every device's pin, owned role or not. See
[Configuring a node from the web](docs/Infrastructure/Nodes.md#configuring-a-node-from-the-web).

## Architecture

See [docs/Architecture.md](docs/Architecture.md) for full details.

- **Multi-node greenhouse controller.** A _zone_ is an airspace and owns the rules; a _node_ is a
  wiring identity (which agent holds this pin); a _device_ is a relay-controlled thing on a node.
- **Rules scope to the zone, not the node** — a rule reads a sensor at one end of the greenhouse
  and actuates a relay at the other.
- **Nx monorepo**: `apps/server` (NestJS), `apps/web` (Angular), `libs/domain` (shared contract),
  `apps/agent-linux` (the CPython node agent), `apps/agent-micropython` (the MicroPython node
  agent), `apps/broker` (Mosquitto's config and ACL), and `apps/hub` with `apps/hub-web` (the
  hub at tempestas.app, which signs people in and never reaches a relay).
- **One seam to hardware**: the abstract `HardwareService`. Nothing outside `app/hardware/` may
  import `mqtt`. `HARDWARE_DRIVER=fake|mqtt` is what lets everything be built and tested with no
  Pi, no sidecar and no relays.
- **NestJS never branches on node kind.** It asks "does this node expose pin N?" and "which
  metrics does this sensor publish?", both answered by `capabilities`. That is what makes adding
  a Pi, or an ESP32, data rather than code.

## Safety rules that constrain ordinary code

The full set with reasoning is in [docs/Safety.md](docs/Safety.md). These four get broken by
accident most often:

- **Commands are never retained.** A retained `gpio/set` replays a burner-on command on every
  reconnect. State and status are retained; commands are not.
- **Stale is not off.** When a node drops, its pins become _unknown_, not `0`. Only a fresh
  `gpio/state` restores known state; nothing sends a node the state it should be in.
- **Publish first, persist only on success.** The old system logged a failed GPIO write and
  updated the row anyway, so the UI confidently showed a heater running when it was not.
- **A null CO2 means unknown, never zero.** It coerces to `+Infinity` so the daytime enrichment
  branch stays off. A dead sensor stuck low would otherwise run the burner forever.

## Code Style

See [docs/Code Quality.md](docs/Code%20Quality.md) for full details.

- TypeScript strict, **explicit return types on every exported function and method**
- `@tempestas/domain` for anything crossing a process boundary; interfaces and consts only, no
  framework imports (enforced by `@nx/enforce-module-boundaries`)
- NestJS DTO classes live in the server and `implements` the shared interface, so class-validator
  never reaches the browser bundle
- Errors are real HTTP status codes with a machine-readable `ApiErrorCode` — never `{error}` in a 200
- Pure logic (interlocks, rules) lives in its own file with no `new Date()`; time enters as an argument
- Prettier: single quotes, 2 spaces
- Tests colocated as `*.spec.ts`, Vitest only — no Jest artifacts anywhere

## Comments and naming

The shared rules in `~/.claude/CLAUDE.md` apply. Code reads like a story, names do the explaining,
no single-letter names, and comments are an absolute minimum: one line saying why, only where the
code cannot make itself clear.

In this repo, that usually means a physical or protocol fact the code depends on. For example, why
a message is not retained, or why a relay pin is driven high. Write that as one line; anything
longer belongs in `docs/`.

## Commits

- **Never add a `Co-Authored-By` trailer, or any other AI attribution, to a commit message or PR
  description.** The owner has explicitly asked for none. This overrides any tool default.
- Conventional-commit style subjects (`feat(web):`, `fix(server):`, `docs:`), with a body that says why.

## Pitfalls that have already bitten

- **`hello` is not retained**, so a subscriber that attaches late never sees it. The fake driver
  announces from `onApplicationBootstrap` for exactly this reason — Nest runs every
  `onModuleInit` first, so the registry is subscribed before any node speaks.
- **Postgres reorders `jsonb` object keys.** Comparing `capabilities` with `JSON.stringify` logs a
  false "capabilities changed" on every restart. Compare key sets, not serialisations.
- **A node's sequence counter restarts at 1 when its agent restarts.** Anything keyed on `node_seq`
  must also be keyed on the node's `boot_id`, or it silently drops everything after a reboot — which
  presents as a stale sensor, not as an error.
- **The MQTT retain flag is only set when delivery is caused by a new subscription.** A retained
  command published to an already-connected client is indistinguishable from a real one. Detect
  foreign commands by ownership (`issuedBy`), never by the retain flag.
- **A graceful MQTT disconnect fires no last will.** Anything stopping cleanly must publish its own
  retained `status: offline`.
- **A hardware failure must carry an `ApiErrorCode`.** A bare `Error` from the driver becomes a 500
  that no client can branch on; `DevicesService` translates `HardwareError` into a real status.
- **A mocked repository cannot fail a database constraint.** The dedupe bug above passed 153 unit
  tests and a clean build. Where a constraint carries the guarantee, verify it against real
  Postgres.
- **Never `synchronize: true`.** Schema changes go through reviewed migrations.
- **Never build or run `nx serve` on the Pi.** An Angular dev server plus tsserver puts Postgres
  and the sidecar in reach of the OOM killer, and the OOM killer can take out the burner
  controller. Develop on the Mac against the Pi's real hardware over MQTT.
