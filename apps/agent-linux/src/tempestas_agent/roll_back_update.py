"""`roll-back-update`: a packaged agent that keeps failing asks the unit for the last one."""

from __future__ import annotations

from .apt_release_store import AptReleaseStore
from .release_layout import PendingUpdate
from .update_gate import describe_failed_start, is_rolling_back

COMMAND_NAME = "roll-back-update"
EXIT_DONE = 0
EXIT_ROLLBACK_FAILED = 1
# A release that said hello is forgiven a few crashes, such as I2C after a reboot.
FAILED_RUNS_BEFORE_ROLLBACK = 3


def main(store: AptReleaseStore | None = None) -> int:
    try:
        print(roll_back_a_failing_update(store or AptReleaseStore()))
    except Exception as error:  # noqa: BLE001 - any failure must fail the unit, so the journal says why
        print(f"rollback failed: {error!r}")
        return EXIT_ROLLBACK_FAILED
    return EXIT_DONE


def roll_back_a_failing_update(store: AptReleaseStore) -> str:
    with store.hold_switch_lock():
        pending = store.read_pending()
        if pending is None:
            return "no update is pending, so the agent failed for another reason"
        if is_rolling_back(pending):
            return f"a rollback to {pending.previous_release} is already asked for"
        installed_version = store.read_current_release()
        if installed_version != pending.version:
            return f"{installed_version} is not the pending update {pending.version}, so it stays"
        if is_forgiven_another_run(store, pending):
            return f"{pending.version} said hello before, so it runs again"
        store.request_rollback(pending, describe_failed_start(store, pending))
    return f"{pending.version} keeps failing; asked the upgrade unit for {pending.previous_release}"


def is_forgiven_another_run(store: AptReleaseStore, pending: PendingUpdate) -> bool:
    started = store.read_started()
    has_said_hello = started is not None and started.command_id == pending.command_id
    if not has_said_hello:
        return False
    return store.record_failed_run(pending.command_id) < FAILED_RUNS_BEFORE_ROLLBACK


# Run on its own by the rollback unit, so a version broken at import cannot break its own rollback.
if __name__ == "__main__":
    raise SystemExit(main())
