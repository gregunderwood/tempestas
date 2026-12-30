"""Install an update through apt: record it, then leave the root upgrade unit a request."""

from __future__ import annotations

import logging
import re
import subprocess
from collections.abc import Callable

from . import contract
from .apt_release_store import AptReleaseStore, build_request_id, to_debian_version
from .release_installer import UpdateFailed
from .release_layout import PendingUpdate

log = logging.getLogger("tempestas.agent")

# Before 254 a restarting unit fails only at its start limit, too late for OnFailure.
MINIMUM_SYSTEMD_FOR_APT_UPDATES = 254
SYSTEMD_VERSION_PATTERN = re.compile(r"systemd (\d+)")
SYSTEMCTL_TIMEOUT_S = 10


def read_systemd_version() -> int | None:
    try:
        query = subprocess.run(
            ["systemctl", "--version"],
            capture_output=True,
            text=True,
            timeout=SYSTEMCTL_TIMEOUT_S,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        log.error("could not ask systemctl for its version: %s", error)
        return None
    version = SYSTEMD_VERSION_PATTERN.match(query.stdout)
    return int(version.group(1)) if version else None


def can_roll_back_a_version_that_cannot_start(
    read_version: Callable[[], int | None] = read_systemd_version,
) -> bool:
    version = read_version()
    return version is not None and version >= MINIMUM_SYSTEMD_FOR_APT_UPDATES


class AptInstaller:
    updates_through = contract.UpdatesThrough.APT

    def __init__(self, store: AptReleaseStore):
        self.store = store

    def install(self, command: dict, report: Callable[[str], None]) -> PendingUpdate:
        version = command["version"]
        running_version = self._require_another_version(version)
        if to_debian_version(version) is None:
            raise UpdateFailed(f"{version} cannot be a Debian version, so apt cannot install it")
        pending = PendingUpdate(
            command["id"], version, running_version, request_id=build_request_id(command["id"])
        )
        self._record_pending(pending)
        report(contract.UpdateState.INSTALLING)
        self._ask_the_unit_to_install(pending)
        return pending

    def _require_another_version(self, version: str) -> str:
        running_version = self.store.read_current_release()
        if running_version is None:
            raise UpdateFailed("dpkg does not say which tempestas-agent is installed")
        if running_version == version:
            raise UpdateFailed(f"this agent already runs {version}")
        return running_version

    def _record_pending(self, pending: PendingUpdate) -> None:
        with self.store.hold_switch_lock():
            self.store.clear_start_records()
            # Before the request, so the agent the package starts finds what it is to prove.
            self.store.write_pending(pending)
            self.store.clear_outcome()

    def _ask_the_unit_to_install(self, pending: PendingUpdate) -> None:
        try:
            self.store.ask_the_unit_for(pending.request_id, pending.version)
        except OSError as error:
            # Cleared, or the agent restarts to settle an install nobody asked for.
            with self.store.hold_switch_lock():
                self.store.clear_pending()
            raise UpdateFailed(f"could not leave the upgrade unit a request: {error}") from error
