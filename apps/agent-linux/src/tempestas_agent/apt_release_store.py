"""Releases through apt: the root upgrade unit installs a version, the package's restart runs it."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import subprocess
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path

from .release_layout import PendingUpdate, ReleaseStore, Withdrawal, sync_directory

# The packaged unit's StateDirectory, beside the leader's saved settings.
AGENT_STATE_FOLDER = Path("/var/lib/tempestas/agent")
UPGRADE_REQUEST_FILE = Path("/var/lib/tempestas-upgrade/requests/request")
UPGRADE_STATUS_FILE = Path("/var/lib/tempestas-upgrade/status.json")
PARTIAL_REQUEST_SUFFIX = ".partial"
WITHDRAWN_REQUEST_SUFFIX = ".withdrawn"
PACKAGE_NAME = "tempestas-agent"
# The unit's own patterns, in apps/upgrade/packaging/run-upgrade.
REQUEST_ID_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,63}", re.ASCII)
UNIT_VERSION_PATTERN = re.compile(r"[0-9]([A-Za-z0-9.+~]{0,98}[A-Za-z0-9.~])?", re.ASCII)
REQUEST_ID_LENGTH_LIMIT = 64
DERIVED_REQUEST_ID_PREFIX = "update-"
DERIVED_REQUEST_ID_HEX_LENGTH = 32
ROLLBACK_REQUEST_ID_SUFFIX = "-rollback"
# As tools/lib/debian-version.sh: dpkg sorts ~ below everything, so 1.6.2~dev+abc < 1.6.2.
AGENT_PRE_RELEASE_MARK = "-"
DEBIAN_PRE_RELEASE_MARK = "~"
UNIT_ANSWERS_THAT_CHANGE_NOTHING = ("refused", "failed")
UNIT_ANSWERS_THAT_END_A_RUN = ("installed", "failed")
DPKG_QUERY_TIMEOUT_S = 30

log = logging.getLogger("tempestas.agent")


def to_debian_version(agent_version: str) -> str | None:
    debian_version = agent_version.replace(AGENT_PRE_RELEASE_MARK, DEBIAN_PRE_RELEASE_MARK)
    if UNIT_VERSION_PATTERN.fullmatch(debian_version) is None:
        return None
    return debian_version


def to_agent_version(debian_version: str) -> str:
    return debian_version.replace(DEBIAN_PRE_RELEASE_MARK, AGENT_PRE_RELEASE_MARK)


def build_request_id(command_id: str) -> str:
    if REQUEST_ID_PATTERN.fullmatch(command_id):
        return command_id
    digest = hashlib.sha256(command_id.encode()).hexdigest()[:DERIVED_REQUEST_ID_HEX_LENGTH]
    return f"{DERIVED_REQUEST_ID_PREFIX}{digest}"


def build_rollback_request_id(request_id: str) -> str:
    kept_length = REQUEST_ID_LENGTH_LIMIT - len(ROLLBACK_REQUEST_ID_SUFFIX)
    return f"{request_id[:kept_length]}{ROLLBACK_REQUEST_ID_SUFFIX}"


def read_installed_package_version() -> str | None:
    try:
        query = subprocess.run(
            ["dpkg-query", "--show", "--showformat=${Version}", PACKAGE_NAME],
            capture_output=True,
            text=True,
            timeout=DPKG_QUERY_TIMEOUT_S,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        log.error("could not ask dpkg which %s is installed: %s", PACKAGE_NAME, error)
        return None
    return query.stdout.strip() or None


def read_request_id(request_file: Path) -> str:
    return request_file.read_text().split(" ", 1)[0]


def has_changed_the_package(status: dict) -> bool:
    return status.get("installedVersion") != status.get("previousVersion")


class AptReleaseStore(ReleaseStore):
    """The release is the installed package; switching asks the upgrade unit for another."""

    is_switch_immediate = False

    def __init__(
        self,
        state: Path = AGENT_STATE_FOLDER,
        request_file: Path = UPGRADE_REQUEST_FILE,
        status_file: Path = UPGRADE_STATUS_FILE,
        read_installed_version: Callable[[], str | None] = read_installed_package_version,
    ):
        super().__init__(state)
        self.request_file = request_file
        self.status_file = status_file
        self.read_installed_version = read_installed_version

    def read_current_release(self) -> str | None:
        debian_version = self.read_installed_version()
        return to_agent_version(debian_version) if debian_version else None

    def is_running_another_release(self, loaded_release: Path | None) -> bool:
        # The package's own restart starts whatever it installed, so no agent restarts itself.
        return False

    def prune_releases(self, protected: set[str], should_wait: bool = True) -> list[str]:
        return []

    def remove_unfinished_downloads(self) -> list[str]:
        return []

    def ask_the_unit_for(self, request_id: str, version: str) -> None:
        debian_version = to_debian_version(version)
        if debian_version is None:
            raise ValueError(f"{version} cannot be a Debian version")
        # Renamed into place, so the unit never reads half a request.
        partial_request = self.request_file.with_name(
            f"{self.request_file.name}{PARTIAL_REQUEST_SUFFIX}"
        )
        partial_request.write_text(f"{request_id} {PACKAGE_NAME} {debian_version}\n")
        os.replace(partial_request, self.request_file)
        sync_directory(self.request_file.parent)

    def request_rollback(self, pending: PendingUpdate, reason: str) -> PendingUpdate:
        install_request_id = pending.request_id or build_request_id(pending.command_id)
        rolling_back = replace(
            pending,
            rollback_reason=reason,
            request_id=build_rollback_request_id(install_request_id),
        )
        # Recorded first, so a crash before the request still reads as a rollback under way.
        self.write_pending(rolling_back)
        self.ask_the_unit_for(rolling_back.request_id, pending.previous_release)
        return rolling_back

    def read_switch_refusal(self, pending: PendingUpdate) -> str | None:
        status = self.read_status_of(pending)
        if status is None or status.get("state") not in UNIT_ANSWERS_THAT_CHANGE_NOTHING:
            return None
        # apt can fail after dpkg has unpacked the new version, which then needs its gate.
        if has_changed_the_package(status):
            return None
        return status.get("reason") or f"the upgrade unit {status.get('state')} the request"

    def is_switch_under_way(self, pending: PendingUpdate) -> bool:
        return self.read_status_of(pending) is not None

    def has_switch_changed_the_package(self, pending: PendingUpdate) -> bool:
        status = self.read_status_of(pending)
        return (
            status is not None
            and status.get("state") in UNIT_ANSWERS_THAT_END_A_RUN
            and has_changed_the_package(status)
        )

    def withdraw_switch_request(self, pending: PendingUpdate) -> Withdrawal:
        try:
            if read_request_id(self.request_file) != pending.request_id:
                return Withdrawal.REPLACED
            # Renamed, so a request the unit takes meanwhile is never counted as withdrawn.
            withdrawn = self.request_file.with_name(
                f"{self.request_file.name}{WITHDRAWN_REQUEST_SUFFIX}"
            )
            os.rename(self.request_file, withdrawn)
        except FileNotFoundError:
            return Withdrawal.GONE
        if read_request_id(withdrawn) != pending.request_id:
            self._put_back(withdrawn)
            return Withdrawal.REPLACED
        withdrawn.unlink()
        return Withdrawal.WITHDRAWN

    def _put_back(self, withdrawn: Path) -> None:
        try:
            os.link(withdrawn, self.request_file)
        except FileExistsError:
            log.error("dropped a request that replaced this agent's while it withdrew its own")
        withdrawn.unlink()

    def read_status_of(self, pending: PendingUpdate) -> dict | None:
        status = self.read_unit_status()
        if status is None or pending.request_id is None:
            return None
        return status if status.get("request") == pending.request_id else None

    def read_unit_status(self) -> dict | None:
        try:
            status = json.loads(self.status_file.read_text())
        except FileNotFoundError:
            return None
        except (OSError, ValueError, UnicodeDecodeError) as error:
            log.error("could not read the upgrade unit's %s: %s", self.status_file, error)
            return None
        return status if isinstance(status, dict) else None
