# Network Watchdog

## What it is

**`tempestas-network-watchdog`** brings a Linux machine's WiFi back by itself after an outage, however
long the outage lasts. It is its own package, so any machine can install it, with or without the agent
or the server. Both of those recommend it, so apt installs it beside them unless told not to.

Without it, a headless Pi can stay off the network until someone power-cycles it. NetworkManager
tries a WiFi profile 4 times and then stops. A failed handshake while the router is coming back
makes it ask for the password, and with no one to answer it never tries again. A wedged WiFi chip
needs its driver reloaded, which NetworkManager never does.

## Key files

- [../../apps/network-watchdog/packaging/heal-network](../../apps/network-watchdog/packaging/heal-network) — one check, and the recovery step it takes
- [../../apps/network-watchdog/packaging/50-tempestas-network-watchdog.conf](../../apps/network-watchdog/packaging/50-tempestas-network-watchdog.conf) — NetworkManager's settings
- [../../apps/network-watchdog/tests/heal-network.test.sh](../../apps/network-watchdog/tests/heal-network.test.sh) — the recovery steps, against stand-in commands; `npx nx test network-watchdog`
- [../../tools/build-network-watchdog-deb.sh](../../tools/build-network-watchdog-deb.sh) — builds `tempestas-network-watchdog_<version>_all.deb`
- [../../tools/check-network-watchdog-deb.sh](../../tools/check-network-watchdog-deb.sh) — installs, runs, removes and purges it under systemd on bookworm and trixie
- [../../tools/install-network-watchdog.sh](../../tools/install-network-watchdog.sh) — installs it on hand-deployed hosts over ssh
- [../../tools/demo-wifi-outage.sh](../../tools/demo-wifi-outage.sh) — breaks a dev machine's WiFi twice and shows it come back

## How it works

**NetworkManager's settings**, in `/usr/lib/NetworkManager/conf.d/`, apply to every profile that
leaves them at their default:

- `autoconnect-retries-default=0`: a WiFi profile is retried for ever, never blocked after 4 tries.
- `wifi.powersave=2`: power-save is off, so the radio does not doze and drop the first packet of a
  connection. The install turns it off at once with `iw`, without waiting for a reconnect.

**A timer runs a check every 2 minutes.** The check looks at the WiFi interface's own default
gateway, so an ethernet link beside it changes nothing. The gateway answers when it replies to ping,
or when it resolves over ARP after the ping, so a router that ignores ping never sets the steps off
while the WiFi works. On a machine that uses WiFi, no WiFi interface, or no default route on it, counts
as not answering. While the gateway does not answer, each check takes the next step:

| Failed checks | Step                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------ |
| 1             | Wait: one lost ping is not an outage.                                                            |
| 2             | Reconnect: rescan, and connect the WiFi device, which also clears any block NetworkManager left. |
| 3             | Restart NetworkManager.                                                                          |
| 4             | Reload the WiFi driver and the modules that hold it, such as `brcmfmac_cyw` on a Pi.             |
| 5, 6, 7, …    | Start over from reconnecting.                                                                    |

Reconnecting turns the device's autoconnect back on, so a WiFi taken down on purpose with
`nmcli device disconnect` comes back within minutes. To keep it down, stop the timer first:
`sudo systemctl stop tempestas-network-watchdog.timer`.

The count starts over when the gateway answers, and at boot. A machine gets back on within a few
minutes of its network returning, whatever broke. Each step is logged:

```bash
journalctl -u tempestas-network-watchdog
```

**It never reboots the machine, and never touches a tempestas service.** elantris and patji run
failsafes, and the agent keeps running them through an outage. A router that is down for hours
must not turn into a reboot loop. A machine whose WiFi chip will not come back with a driver reload
waits for a person.

A machine that does not use WiFi is left alone, whatever its gateway does: one with no WiFi profile set
to autoconnect in NetworkManager, such as a Pi on ethernet with an idle `wlan0`, or one with no WiFi
chip. Whether it uses WiFi is saved in `/var/lib/tempestas-network-watchdog/` each time
NetworkManager answers, so a NetworkManager wedged from boot onwards still gets restarted. The
driver's name is saved there too while it is loaded, so a driver that has gone away can still be
loaded again. The failed-check count is kept in `/run/tempestas-network-watchdog/`, so a reboot
starts it over. Purging the package removes the saved folder.

## Installing it

A machine installed from the packages gets it with the agent or the server. On a hand-deployed machine:

```bash
tools/install-network-watchdog.sh elantris patji      # sudo asks for a password where it needs one
```

To see it work on a dev machine, which loses its network twice for a few minutes each:

```bash
tools/demo-wifi-outage.sh taldain
```

## Logs from a past outage

Raspberry Pi OS keeps the journal in memory, so a reboot loses what happened before it. To keep it
on the card:

```bash
sudo mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nStorage=persistent\n' | sudo tee /etc/systemd/journald.conf.d/persistent.conf
sudo systemctl restart systemd-journald
```
