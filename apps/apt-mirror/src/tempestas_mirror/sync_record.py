"""Records each sync's outcome beside the served release, so a stalled mirror shows as one."""

import json
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path

from tempestas_mirror.sync import (
    SERVED_FOLDER,
    Download,
    DownloadFailure,
    MirrorRefusal,
    MirrorSettings,
    download_over_http,
    sync_mirror,
    to_json_file,
    write_served_file,
)

SYNC_RECORD_FILE = "sync-status.json"
SYNCED = "synced"
FAILED = "failed"
REFUSED = "refused"
MESSAGE_CHARACTER_LIMIT = 2000

Clock = Callable[[], datetime]


def read_now() -> datetime:
    return datetime.now(UTC)


def format_time(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def find_sync_record(settings: MirrorSettings) -> Path:
    return settings.state_folder / SERVED_FOLDER / SYNC_RECORD_FILE


# A failed run keeps the time of the last one that worked, which is what a reader needs most.
def read_last_synced_at(settings: MirrorSettings) -> str | None:
    try:
        last_synced_at = json.loads(find_sync_record(settings).read_text()).get("lastSyncedAt")
    except (OSError, ValueError, AttributeError):
        return None
    return last_synced_at if isinstance(last_synced_at, str) else None


def write_sync_record(
    settings: MirrorSettings,
    outcome: str,
    message: str,
    attempted_at: datetime,
    last_synced_at: str | None,
) -> None:
    sync_record = {
        "outcome": outcome,
        "message": message[:MESSAGE_CHARACTER_LIMIT],
        "attemptedAt": format_time(attempted_at),
        "lastSyncedAt": last_synced_at,
    }
    write_served_file(settings, SYNC_RECORD_FILE, to_json_file(sync_record))


def sync_and_record(
    settings: MirrorSettings,
    download: Download = download_over_http,
    clock: Clock = read_now,
) -> str:
    attempted_at = clock()
    try:
        message = sync_mirror(settings, download)
    except MirrorRefusal as refusal:
        write_sync_record(
            settings, REFUSED, str(refusal), attempted_at, read_last_synced_at(settings)
        )
        raise
    except DownloadFailure as failure:
        write_sync_record(
            settings, FAILED, str(failure), attempted_at, read_last_synced_at(settings)
        )
        raise
    # Anything else would leave the last good outcome standing, hiding the stall this record shows.
    except Exception as problem:
        write_sync_record(
            settings,
            FAILED,
            f"The sync stopped: {problem}",
            attempted_at,
            read_last_synced_at(settings),
        )
        raise
    write_sync_record(settings, SYNCED, message, attempted_at, format_time(attempted_at))
    return message
