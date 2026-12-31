---
title: Try it with no hardware
description: Run tempestas on your own computer with two simulated agents, and switch a simulated relay.
---

Tempestas has a simulator built in. It stands in for two agents with sensors, one of them
with relays, so you can see the whole system work before you buy anything. The simulator cannot reach real hardware.

This way of running it is for trying it out and for working on the code. It is not how you install
it on a Raspberry Pi.

## What you need

- A Mac or Linux computer
- [Git](https://git-scm.com/)
- [Node 22](https://nodejs.org/)
- [Docker](https://docs.docker.com/get-started/get-docker/), for the database

Ports 4200, 5433 and 7000 must be free.

## 1. Get the code

```bash
git clone https://github.com/gregunderwood/tempestas.git
cd tempestas
npm ci
```

## 2. Set up the database

```bash
docker compose up -d --wait
cp apps/server/.env.example apps/server/.env
npm run migration:run
```

The last command ends with `COMMIT` when the tables are ready.

## 3. Start it

Start the server:

```bash
npx nx serve server
```

In a second terminal, in the same folder, start the web app:

```bash
npx nx serve web
```

The first start takes a minute or two. Then open <http://localhost:4200>.

## 4. Make a zone and let an agent in

1. Open **Zones** and choose **New zone**. Name it `Greenhouse` and choose **Create**. Its rules
   start off, so it drives nothing.
2. Open **Hardware**. Two agents, `sim-esp32` and `sim-pi`, are **pending**. Tempestas ignores a new agent
   until you approve it.
3. Choose **Admit** on `sim-pi`, keep the Greenhouse zone, and choose **Admit** again.

Within about ten seconds, **Dashboard** shows the agent's temperature, humidity and CO₂.

## 5. Switch a relay

1. Open **Devices** and choose **Add device**.
2. Fill in:

   | Field                                          | Choose                    |
   | ---------------------------------------------- | ------------------------- |
   | **Name**                                       | `Fan`                     |
   | **Agent**                                      | `sim-pi`                  |
   | **Role**                                       | Exhaust fan               |
   | **GPIO pin**                                   | `6`                       |
   | **On level**                                   | Low (0): active-low relay |
   | **While the agent is cut off from the server** | Off                       |

3. Choose **Add device**. Saving switches nothing.
4. Choose **Turn on**. The fan shows **on** once the simulated agent confirms it. **Turn off** switches
   it back, and it then waits five minutes before it can start again.

## Stop and clean up

Press Ctrl+C in both terminals, then stop the database:

```bash
docker compose down
```

Add `--volumes` to delete what you made as well.
