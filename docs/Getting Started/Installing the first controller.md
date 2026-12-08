# Installing the first controller

The first Pi you install is the controller. It runs the broker, the database, the server and web
app, and its own agent, and for most greenhouses it is the only box there is. More boxes can join
it later.

This page takes a freshly flashed Pi to readings on its own dashboard. It was written while taldain
was rebuilt this way, so each step says what taldain showed.

## What you need

- A Raspberry Pi 4 or 5 running Raspberry Pi OS 64-bit, trixie or bookworm, on your network.
- Its sensor wired, if it has one: an SCD4x on I2C for CO₂, temperature and humidity, or DS18B20
  probes on 1-wire.
- Nothing wired to its relays yet. A bare agent claims no pin, and lines are claimed later from
  the web app, each with the level it falls back to when the box loses its controller.

## 1. Prepare the Pi

Turn on the bus the sensor uses, then reboot:

```bash
sudo raspi-config nonint do_i2c 0        # an SCD4x
sudo raspi-config nonint do_onewire 0    # DS18B20 probes
sudo reboot
```

`ls /dev/i2c-1` shows the I2C bus once it is on.

## 2. Download the release

Each release on GitHub holds the packages and a signed list of their checksums. Download the
packages for a 64-bit Pi, and check them against the list:

```bash
version=v0.1.0
base=https://github.com/gregunderwood/tempestas/releases/download/$version
mkdir ~/tempestas-$version && cd ~/tempestas-$version
curl -fsSLO "$base/SHA256SUMS"
for file in $(awk '/_(all|arm64)\.deb$/ {print $2}' SHA256SUMS); do curl -fsSLO "$base/$file"; done
sha256sum -c --ignore-missing SHA256SUMS
```

Every package should say `OK`. That proves the download is whole. To prove the list itself was
signed by the release key, check it as [[Releases#Checking one on a box|Releases]] describes. Once
the box runs its own mirror, apt checks every later package's signature itself.

## 3. Install as a new system

```bash
sudo apt install ./tempestas-*.deb
```

It asks one question: **start a new system, or join an existing one?** Choose **Start a new
system**. Choose it only on this first box: every later box joins.

apt also installs PostgreSQL and Mosquitto. The install then:

- sets up Mosquitto with logins only, and makes a login for the server and one for this box's
  agent,
- creates the database and runs its migrations,
- starts the server as the leader, and says where:

  ```
  Backing up and migrating the database
  The server is up as leader: http://taldain:7000/
  ```

- starts the agent bare: no sensor and no pin, connected to this box's broker,
- starts the mirror, which fetches the newest signed release from GitHub every few hours and
  serves it to the boxes on your network, this one included.

To check that everything runs:

```bash
systemctl is-active tempestas-server tempestas-agent mosquitto postgresql tempestas-mirror-http
curl -s localhost:7000/api/health
```

Health says `degraded` at this point and names why: no readings yet, the rules have not run, and
one node awaits admission. The next steps clear each of these.

## 4. Admit the box

Open the web app at `http://<the box's name>:7000/` and go to **Nodes**. The box's own agent is
there, `pending` and `online`, with the warning that its readings are discarded until it is
admitted. Press **Admit**. It turns `admitted`.

A node is never admitted automatically, not even the controller's own: every box that commands or
reports is let in by a person.

## 5. Choose its sensor

Open the node from the Nodes page. Its **Configuration** card says it runs no settings from this
server yet.

1. Press **Edit sensor**, choose the sensor, such as **SCD4x (CO₂, temperature, humidity)**, and
   save. Saving sends nothing yet.
2. Press **Send to node**. The card asks you to confirm and says what will change: here, that it
   sets the sensor. Press **Send**.
3. The agent restarts to apply it, so the node shows offline for a few seconds. The card then
   reads `Revision 1: accepted`.

Readings start within seconds, and health's `no readings` problem clears. The agent's log, with
`journalctl -u tempestas-agent`, names the sensor it found:

```
sensor=scd4x @ i2c-1:0x62 serial=… gpio=no gpio (sensor-only node)
```

## 6. Point apt at the box's own mirror

The packages you downloaded in step 2 are the last ones you fetch by hand. Point apt at the box's
mirror, so later releases arrive signed and checked, both for this box and for every box that
joins it:

```bash
sudo tee /etc/apt/sources.list.d/tempestas.sources >/dev/null <<EOF
Types: deb
URIs: http://$(hostname):8642/release/
Suites: ./
Signed-By: /usr/share/keyrings/tempestas-archive-keyring.gpg
EOF
sudo apt update
apt policy tempestas-server
```

`apt policy` should list the installed version from `http://<the box's name>:8642/release`. How
the mirror works is in [[Apt Mirror]].

## Still to write

These steps are added as taldain's rebuild reaches them:

- a zone, and its rules,
- devices on the box's relay lines, each with its fail-safe level, tested by stopping the agent,
- updating the box and its agent from the web app.
