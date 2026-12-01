"""NTP on a virtual board sets its clock from the environment's, never from the internet."""

import time

host = "the-environment-clock"
timeout = 1


def settime():
    time.set_from_the_environment()
