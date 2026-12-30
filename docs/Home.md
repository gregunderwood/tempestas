# tempestas Docs

Documentation for tempestas — the greenhouse control system: an Nx monorepo (Angular + NestJS) with
a thin Python agent per node and MQTT in between, replacing the Flask/Angular-16 pair that ran
the greenhouse for three years.

> [!info] About the name
> _Tempestas_ is the Roman goddess of storms and weather. Aulus Atilius Calatinus dedicated a temple
> to her after his fleet survived a storm off Corsica in 259 BC — a name for the thing you appease
> when the weather is what stands between you and losing everything.
>
> Nodes are named after cities from Brandon Sanderson's Cosmere. The first is `elantris`.

> [!warning] This system runs a combustion appliance
> The CO2 generator is a propane burner and it is also the greenhouse's night heater. Read
> [[Safety]] before changing anything that can energise a relay.

## Sections

- [[Development setup|Getting Started]]
- [[Safety]] — the invariants, the failure modes, the dead-man
- [[Glossary]] — controller, host, agent, machine and site: what each word means here
- [[Architecture]] — zones, nodes, devices, and where code belongs
- [[Code Quality]]
- [[Testing]]
- [[Rules and Climate]] — the control law, thresholds, DST
- [[Hardware]] — pins, polarity, relays, the SCD4x
- [[Calibrating sensors]] — bring probes into agreement in one glass of water
- [[Crawlspace]] — braize, the Pico W keeping the pipes under the house from freezing
- [[Rebuilding the greenhouse]] — moving every controller and agent from elantris's old system to the new install, stage by stage
- [[Roadmap]] — phases, what is done, open questions
- [[Web App]] — the dashboard, error handling, the stale-sensor banner

### Infrastructure

- [[Database]]
- [[Deploys]] — releases, backup, migrate, health check, rollback
- [[Home Assistant]] — the observer/controller boundary, and why the rules stay here
- [[Migrations]]
- [[MQTT Contract]]
- [[Linux Agent]] — the CPython agent on each Linux machine: guards, dead-man, the sensor driver
- [[Nodes]]
- [[MicroPython Agent]] — the agent on a microcontroller: braize, the crawlspace node
- [[Off-the-shelf devices]] — smart plugs and vendor sensors: the bridge, and what `off` decides
- [[Readings]] — the query surface, window semantics, retention
- [[Realtime]] — the socket.io contract to the browser
- [[Site]] — the product site at tempestas.ca: writing for it, and how it publishes
- [[Site Snapshots]] — a site's config and recent history in one file, without secrets, to build a virtual environment from

## See also

- `apps/server/.env.example` — the local defaults template, including `HARDWARE_DRIVER` (`.env` itself is gitignored)
- The old system, for reference only: `~/personal-workspace/environment-controller-api`
