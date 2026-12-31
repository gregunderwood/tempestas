"""Run as root by tempestas-board-settings.service: write the boot file's block, or reboot.

The request names only the action and an id. The settings come from the node's saved configuration,
which the agent's own user owns, so every value in it is checked again here.
"""

from __future__ import annotations

import json
import os
import shlex
import shutil
import stat
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path

from .board import list_header_pins, read_board_model
from .board_requests import (
    BLOCK_KEY,
    BOARD_SETTINGS_KEY,
    BOOT_FILE,
    BOOT_ID_KEY,
    BoardFolder,
    HelperState,
    RequestedAction,
    is_request_id,
    read_boot_id,
    read_helper_status,
    read_json_object,
)
from .board_settings import (
    BoardSettings,
    BoardSettingsRefused,
    parse_boot_file,
    render_boot_file,
)

SAVED_SETTINGS_FILE = Path("/var/lib/tempestas/agent/node-config.json")
HAND_WRITTEN_SETTINGS_FILE = Path("/etc/tempestas/agent.toml")
# This process's own mounts are the sandbox's, where every writable folder is a mount point.
HOST_MOUNTS_FILE = Path("/proc/1/mountinfo")
UPTIME_FILE = Path("/proc/uptime")
MOUNT_POINT_FIELD = 4
ORIGINAL_BACKUP_NAME = "config.txt.before-tempestas"
PREVIOUS_VERSION_NAME = "config.txt.tempestas-previous"
NEW_VERSION_NAME = "config.txt.tempestas-new"
REQUEST_BYTE_LIMIT = 256
SAVED_SETTINGS_BYTE_LIMIT = 64 * 1024
BOOT_FILE_BYTE_LIMIT = 256 * 1024
PUBLIC_FILE_MODE = 0o644
MINIMUM_UPTIME_BEFORE_REBOOT_S = 120
# One left while the path unit was stopped must not reboot the board hours later.
REBOOT_REQUEST_LIFETIME_S = 120
UPGRADE_UNIT = "tempestas-upgrade.service"
REBOOT_COMMAND_VARIABLE = "TEMPESTAS_REBOOT_COMMAND"
DEFAULT_REBOOT_COMMAND = "systemctl reboot"
FAILSAFE_LEVELS = (0, 1)
# Opened without waiting on a pipe, and without following a link the agent's user could plant.
UNTRUSTED_OPEN_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC


@dataclass(frozen=True)
class HelperPaths:
    folder: BoardFolder = field(default_factory=BoardFolder)
    boot_file: Path = BOOT_FILE
    saved_settings_file: Path = SAVED_SETTINGS_FILE
    hand_written_settings_file: Path = HAND_WRITTEN_SETTINGS_FILE
    host_mounts_file: Path = HOST_MOUNTS_FILE
    uptime_file: Path = UPTIME_FILE


@dataclass(frozen=True)
class TakenRequest:
    request_id: str
    left_at: float


def main() -> int:
    paths = HelperPaths()
    answer_request(paths, RequestedAction.WRITE, write_saved_settings)
    answer_request(paths, RequestedAction.REBOOT, order_reboot)
    return 0


def answer_request(paths: HelperPaths, action: str, carry_out) -> None:
    """A refusal is an answer, not a failure of the unit, so its path unit keeps watching."""
    request_file = paths.folder.request_file(action)
    if not os.path.lexists(request_file):
        return
    request_id = ""
    try:
        request = take_request(paths.folder, action)
        request_id = request.request_id
        carry_out(paths, request)
    except BoardSettingsRefused as refusal:
        record_status(paths.folder, action, request_id, HelperState.REFUSED, str(refusal))
    except Exception as error:  # noqa: BLE001 - whatever went wrong is the answer
        record_status(paths.folder, action, request_id, HelperState.FAILED, describe_error(error))


def describe_error(error: Exception) -> str:
    # The settings file is untrusted, so only an operating system error is repeated word for word.
    return str(error) if isinstance(error, OSError) else type(error).__name__


def take_request(folder: BoardFolder, action: str) -> TakenRequest:
    """Moved out of the agent's folder before it is read, so it cannot be swapped underneath."""
    taken_file = folder.state_folder / f"taken-{action}"
    remove_whatever_is_at(taken_file)
    os.rename(folder.request_file(action), taken_file)
    left_at = taken_file.lstat().st_mtime
    try:
        content = read_untrusted_file(taken_file, REQUEST_BYTE_LIMIT, "the request")
    finally:
        remove_whatever_is_at(taken_file)
    request_id = content.decode("ascii", errors="replace").strip()
    if not is_request_id(request_id):
        raise BoardSettingsRefused("the request's id is not letters, digits and dashes")
    return TakenRequest(request_id, left_at)


def remove_whatever_is_at(path: Path) -> None:
    if path.is_dir() and not path.is_symlink():
        shutil.rmtree(path)
        return
    path.unlink(missing_ok=True)


def read_untrusted_file(path: Path, byte_limit: int, name: str) -> bytes:
    folder_descriptor = os.open(path.parent, UNTRUSTED_OPEN_FLAGS | os.O_DIRECTORY)
    try:
        descriptor = os.open(path.name, UNTRUSTED_OPEN_FLAGS, dir_fd=folder_descriptor)
    except OSError as error:
        raise BoardSettingsRefused(f"{name} could not be opened: {error.strerror}") from error
    finally:
        os.close(folder_descriptor)
    if not is_plain_file(os.fstat(descriptor)):
        os.close(descriptor)
        raise BoardSettingsRefused(f"{name} is not a plain file")
    with os.fdopen(descriptor, "rb") as opened_file:
        content = opened_file.read(byte_limit + 1)
    if len(content) > byte_limit:
        raise BoardSettingsRefused(f"{name} is longer than {byte_limit} bytes")
    return content


def is_plain_file(status: os.stat_result) -> bool:
    return stat.S_ISREG(status.st_mode) and status.st_nlink == 1


def write_saved_settings(paths: HelperPaths, request: TakenRequest) -> None:
    request_id = request.request_id
    refuse_a_machine_configured_by_hand(paths)
    refuse_an_unmounted_boot_partition(paths)
    settings = read_saved_settings(paths, request_id)
    original = read_boot_file(paths)
    rendered = render_boot_file(original, settings)
    if rendered == original:
        record_status(paths.folder, RequestedAction.WRITE, request_id, HelperState.UNCHANGED)
        return
    record_what_this_boot_started_with(paths.folder, original)
    keep_backups(paths.boot_file, original)
    replace_boot_file(paths.boot_file, rendered)
    record_status(paths.folder, RequestedAction.WRITE, request_id, HelperState.WRITTEN)


def refuse_a_machine_configured_by_hand(paths: HelperPaths) -> None:
    if os.path.lexists(paths.hand_written_settings_file):
        raise BoardSettingsRefused(
            "agent.toml configures this agent, so its boot file is left alone"
        )


def refuse_an_unmounted_boot_partition(paths: HelperPaths) -> None:
    if not is_mounted(paths.boot_file.parent, paths.host_mounts_file):
        raise BoardSettingsRefused(f"no boot partition is mounted at {paths.boot_file.parent}")
    if not os.path.lexists(paths.boot_file):
        raise BoardSettingsRefused(f"there is no {paths.boot_file}")


def is_mounted(folder: Path, mounts_file: Path) -> bool:
    mount_points = (
        line.split()[MOUNT_POINT_FIELD] for line in mounts_file.read_text().splitlines()
    )
    return str(folder) in mount_points


def read_boot_file(paths: HelperPaths) -> bytes:
    return read_untrusted_file(paths.boot_file, BOOT_FILE_BYTE_LIMIT, "config.txt")


def read_saved_settings(paths: HelperPaths, request_id: str) -> BoardSettings:
    content = read_untrusted_file(
        paths.saved_settings_file, SAVED_SETTINGS_BYTE_LIMIT, "the saved configuration"
    )
    document = parse_saved_settings(content)
    if document.get("config_id") != request_id:
        raise BoardSettingsRefused("the saved configuration is not the one this request is for")
    return check_saved_settings(document, list_header_pins(read_board_model()))


def parse_saved_settings(content: bytes) -> dict:
    try:
        document = json.loads(content)
    except (ValueError, RecursionError) as error:
        raise BoardSettingsRefused("the saved configuration is not JSON") from error
    if not isinstance(document, dict):
        raise BoardSettingsRefused("the saved configuration is not a JSON object")
    return document


def check_saved_settings(document: dict, header_pins: tuple[int, ...]) -> BoardSettings:
    buses = document.get(BOARD_SETTINGS_KEY)
    if not isinstance(buses, dict) or not isinstance(buses.get("is_i2c_on"), bool):
        raise BoardSettingsRefused("the saved configuration names no board settings")
    one_wire_pin = buses.get("one_wire_pin")
    if one_wire_pin is not None:
        require_header_pin(one_wire_pin, header_pins, "the 1-wire pin")
    return BoardSettings(
        is_i2c_on=buses["is_i2c_on"],
        one_wire_pin=one_wire_pin,
        boot_levels=read_boot_levels(document.get("gpio"), header_pins),
    )


def read_boot_levels(gpio_section, header_pins: tuple[int, ...]) -> dict[int, int]:
    if not isinstance(gpio_section, dict):
        raise BoardSettingsRefused("the saved configuration has no gpio section")
    lines, failsafe = gpio_section.get("lines"), gpio_section.get("failsafe")
    if not isinstance(lines, list) or not isinstance(failsafe, dict):
        raise BoardSettingsRefused("the saved configuration has no list of lines and their levels")
    for pin in lines:
        require_header_pin(pin, header_pins, "a claimed line")
    if len(set(lines)) != len(lines) or set(failsafe) - {str(pin) for pin in lines}:
        raise BoardSettingsRefused("the saved configuration's lines and levels do not match")
    return {pin: require_failsafe_level(failsafe.get(str(pin)), pin) for pin in lines}


def require_header_pin(pin, header_pins: tuple[int, ...], name: str) -> None:
    if not is_whole_number(pin) or pin not in header_pins:
        raise BoardSettingsRefused(f"{name} is not a GPIO on this board's header")


def require_failsafe_level(level, pin: int) -> int:
    if not is_whole_number(level) or level not in FAILSAFE_LEVELS:
        raise BoardSettingsRefused(f"BCM {pin} has no cut-off level")
    return level


def is_whole_number(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def record_what_this_boot_started_with(folder: BoardFolder, original: bytes) -> None:
    boot_id = read_boot_id()
    record = read_json_object(folder.boot_record_file)
    if record is not None and record.get(BOOT_ID_KEY) == boot_id:
        return
    block = parse_boot_file(original).block
    write_json(folder.boot_record_file, {BOOT_ID_KEY: boot_id, BLOCK_KEY: block})


def keep_backups(boot_file: Path, original: bytes) -> None:
    first_backup = boot_file.with_name(ORIGINAL_BACKUP_NAME)
    has_a_block_already = parse_boot_file(original).block is not None
    if not has_a_block_already and not os.path.lexists(first_backup):
        replace_file(first_backup, original)
    replace_file(boot_file.with_name(PREVIOUS_VERSION_NAME), original)


def replace_boot_file(boot_file: Path, content: bytes) -> None:
    replace_file(boot_file, content, boot_file.with_name(NEW_VERSION_NAME))


def replace_file(target: Path, content: bytes, new_file: Path | None = None) -> None:
    """The new file is whole and synced before it takes the old one's name."""
    new_file = new_file or target.with_name(f"{target.name}.new")
    new_file.unlink(missing_ok=True)
    try:
        write_and_sync(new_file, content)
        os.replace(new_file, target)
    except BaseException:
        new_file.unlink(missing_ok=True)
        raise
    sync_folder(target.parent)


def write_and_sync(path: Path, content: bytes) -> None:
    # Exclusive, so nothing already there is written through.
    descriptor = os.open(
        path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_CLOEXEC, PUBLIC_FILE_MODE
    )
    with os.fdopen(descriptor, "wb") as opened_file:
        opened_file.write(content)
        opened_file.flush()
        os.fsync(opened_file.fileno())
        # Asks the kernel to forget its copy, so the comparison reads the card where it can.
        os.posix_fadvise(opened_file.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)
    if path.read_bytes() != content:
        raise OSError(f"{path} does not read back as it was written")


def sync_folder(folder: Path) -> None:
    descriptor = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def write_json(path: Path, document: dict) -> None:
    replace_file(path, f"{json.dumps(document, indent=2)}\n".encode())


def record_status(
    folder: BoardFolder, action: str, request_id: str, state: str, reason: str = ""
) -> None:
    print(f"{action} {request_id or '(no id)'}: {state} {reason}".rstrip(), flush=True)
    write_json(
        folder.status_file(action),
        {
            "request": request_id,
            "state": state,
            "reason": reason,
            "updatedAt": datetime.now(UTC).isoformat(timespec="seconds"),
        },
    )


def order_reboot(paths: HelperPaths, request: TakenRequest) -> None:
    refuse_an_old_order(request)
    refuse_a_repeated_order(paths.folder, request.request_id)
    refuse_a_reboot_soon_after_boot(paths.uptime_file)
    refuse_a_reboot_during_an_upgrade()
    # On the card before the reboot, so the same order is still known after it.
    record_status(paths.folder, RequestedAction.REBOOT, request.request_id, HelperState.REBOOTING)
    subprocess.run(read_reboot_command(), check=True)


def refuse_an_old_order(request: TakenRequest) -> None:
    # Either way round: a Pi has no battery-backed clock, so one just started may be behind.
    if abs(time.time() - request.left_at) > REBOOT_REQUEST_LIFETIME_S:
        raise BoardSettingsRefused("the order waited too long; order it again")


def refuse_a_repeated_order(folder: BoardFolder, request_id: str) -> None:
    last_answer = read_helper_status(folder, RequestedAction.REBOOT)
    if last_answer is not None and last_answer.request_id == request_id:
        raise BoardSettingsRefused("this reboot was already ordered once")


def refuse_a_reboot_soon_after_boot(uptime_file: Path) -> None:
    seconds_up = float(uptime_file.read_text().split()[0])
    if seconds_up < MINIMUM_UPTIME_BEFORE_REBOOT_S:
        raise BoardSettingsRefused(
            f"it started {seconds_up:.0f} s ago; "
            f"order this again once it has run {MINIMUM_UPTIME_BEFORE_REBOOT_S} s"
        )


def refuse_a_reboot_during_an_upgrade() -> None:
    state = subprocess.run(
        ["systemctl", "show", "--property", "ActiveState", "--value", UPGRADE_UNIT],
        capture_output=True,
        text=True,
        check=False,
    ).stdout.strip()
    # A running oneshot is "activating", never "active".
    if state in ("active", "activating"):
        raise BoardSettingsRefused("packages are being upgraded on it")


def read_reboot_command() -> list[str]:
    return shlex.split(os.environ.get(REBOOT_COMMAND_VARIABLE, DEFAULT_REBOOT_COMMAND))


if __name__ == "__main__":
    sys.exit(main())
