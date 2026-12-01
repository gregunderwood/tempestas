"""The board's Wi-Fi: connected unless a scenario drops it by creating the wiring's wifi-dropped file."""

import os

STA_IF = 0
AP_IF = 1
WIFI_DROPPED_FILE = "/wiring/wifi-dropped"
VIRTUAL_ADDRESS = ("127.0.0.1", "255.0.0.0", "127.0.0.1", "127.0.0.1")
STAT_LINK_UP = 3
STAT_IDLE = 0


def is_wifi_dropped():
    try:
        os.stat(WIFI_DROPPED_FILE)
    except OSError:
        return False
    return True


class WLAN:
    def __init__(self, interface=STA_IF):
        self.interface = interface
        self.is_active = False

    def active(self, is_active=None):
        if is_active is not None:
            self.is_active = bool(is_active)
        return self.is_active

    def connect(self, ssid=None, key=None, **options):
        self.is_active = True

    def disconnect(self):
        return None

    def isconnected(self):
        return not is_wifi_dropped()

    def status(self, *parameter):
        return STAT_IDLE if is_wifi_dropped() else STAT_LINK_UP

    def ifconfig(self, *settings):
        return VIRTUAL_ADDRESS

    def config(self, *parameters, **settings):
        return None
