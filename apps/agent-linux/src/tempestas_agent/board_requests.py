"""The folder the agent and the root helper share: who writes which file, and what it holds."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path

STATE_FOLDER = Path("/var/lib/tempestas-board")
BOOT_FILE = Path("/boot/firmware/config.txt")
BOOT_ID_FILE = Path("/proc/sys/kernel/random/boot_id")
# Names the request in a file root reads, and in a log line.
REQUEST_ID_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,63}", re.ASCII)
# The saved settings' key the helper reads, beside the `gpio` section's failsafe levels.
BOARD_SETTINGS_KEY = "board_settings"
BOOT_ID_KEY = "bootId"
BLOCK_KEY = "block"


class RequestedAction:
    WRITE = "write"
    REBOOT = "reboot"


class HelperState:
    WRITTEN = "written"
    UNCHANGED = "unchanged"
    REBOOTING = "rebooting"
    REFUSED = "refused"
    FAILED = "failed"


HELPER_PROBLEM_STATES = (HelperState.REFUSED, HelperState.FAILED)


@dataclass(frozen=True)
class HelperStatus:
    request_id: str
    state: str
    reason: str = ""

    @property
    def is_problem(self) -> bool:
        return self.state in HELPER_PROBLEM_STATES


@dataclass(frozen=True)
class BoardFolder:
    """Everything but `requests/` is root's, so the agent's user cannot swap what root writes."""

    state_folder: Path = STATE_FOLDER

    @property
    def requests_folder(self) -> Path:
        return self.state_folder / "requests"

    def request_file(self, action: str) -> Path:
        return self.requests_folder / action

    def status_file(self, action: str) -> Path:
        return self.state_folder / f"{action}-status.json"

    @property
    def boot_record_file(self) -> Path:
        """The block the running boot started with, kept before the first write of that boot."""
        return self.state_folder / "boot-record.json"


def is_request_id(value: object) -> bool:
    return isinstance(value, str) and REQUEST_ID_PATTERN.fullmatch(value) is not None


def read_boot_id(boot_id_file: Path = BOOT_ID_FILE) -> str | None:
    try:
        return boot_id_file.read_text().strip() or None
    except OSError:
        return None


def read_helper_status(folder: BoardFolder, action: str) -> HelperStatus | None:
    document = read_json_object(folder.status_file(action))
    if document is None:
        return None
    request_id, state, reason = (document.get(key) for key in ("request", "state", "reason"))
    if not isinstance(request_id, str) or not isinstance(state, str):
        return None
    return HelperStatus(request_id, state, reason if isinstance(reason, str) else "")


def read_block_at_boot(
    folder: BoardFolder, boot_id: str | None, block_now: tuple[str, ...] | None
) -> tuple[str, ...] | None:
    """With no record of this boot nothing was written during it, so it began with today's."""
    record = read_json_object(folder.boot_record_file)
    if record is None or record.get(BOOT_ID_KEY) != boot_id:
        return block_now
    block = record.get(BLOCK_KEY)
    return tuple(str(line) for line in block) if isinstance(block, list) else None


def read_json_object(path: Path) -> dict | None:
    try:
        document = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    return document if isinstance(document, dict) else None
