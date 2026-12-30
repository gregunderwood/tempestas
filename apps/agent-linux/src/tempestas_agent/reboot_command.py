"""The node's half of `reboot`: one fresh order from its own leader, acted on once."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from .apt_release_store import AGENT_STATE_FOLDER
from .board_requests import is_request_id, read_json_object
from .node_config import save_settings
from .update_command import judge_expiry, screen_owned_command

REBOOT_ORDER_FILE = AGENT_STATE_FOLDER / "reboot-order.json"
UPTIME_FILE = Path("/proc/uptime")
# A stuck order then costs at most one reboot in this long, and the page has time to say so.
MINIMUM_UPTIME_BEFORE_REBOOT_S = 120
JUDGED_IDS_KEY = "judgedIds"
# A broker redelivers within the order's minute, so far more than it could repeat.
JUDGED_IDS_KEPT = 50


@dataclass(frozen=True)
class RebootVerdict:
    is_accepted: bool
    order_id: str | None = None
    reason: str | None = None
    alarm: str | None = None


@dataclass(frozen=True)
class RebootAnswer:
    order_id: str
    is_accepted: bool
    reason: str | None = None

    def describe(self) -> dict:
        answer = {"id": self.order_id, "accepted": self.is_accepted}
        return {**answer, "reason": self.reason} if self.reason else answer


def judge_reboot_command(
    payload: bytes, *, is_retained: bool, bound_controller: str | None, now: datetime
) -> RebootVerdict:
    refusal, body = screen_owned_command(payload, is_retained, bound_controller, "reboot")
    refusal = refusal or judge_expiry(body.get("expiresAt"), now, "reboot")
    if refusal is not None:
        return RebootVerdict(False, reason=refusal.reason, alarm=refusal.alarm)
    order_id = body.get("id")
    if not is_request_id(order_id):
        return RebootVerdict(False, reason=f"unusable reboot id {json.dumps(order_id)}")
    return RebootVerdict(True, order_id=order_id)


class RebootOrders:
    """The orders this node judged, kept on the card so a reboot does not forget them."""

    def __init__(self, order_file: Path = REBOOT_ORDER_FILE) -> None:
        self._order_file = order_file

    def read_last_answer(self) -> RebootAnswer | None:
        document = read_json_object(self._order_file)
        if document is None or not is_request_id(document.get("id")):
            return None
        reason = document.get("reason")
        return RebootAnswer(
            document["id"],
            document.get("accepted") is True,
            reason if isinstance(reason, str) else None,
        )

    def has_judged(self, order_id: str) -> bool:
        return order_id in self._read_judged_ids()

    def record(self, answer: RebootAnswer) -> None:
        earlier_ids = [
            order_id for order_id in self._read_judged_ids() if order_id != answer.order_id
        ]
        judged_ids = [*earlier_ids, answer.order_id][-JUDGED_IDS_KEPT:]
        save_settings(self._order_file, {**answer.describe(), JUDGED_IDS_KEY: judged_ids})

    def _read_judged_ids(self) -> list[str]:
        document = read_json_object(self._order_file) or {}
        judged_ids = document.get(JUDGED_IDS_KEY)
        return judged_ids if isinstance(judged_ids, list) else []


def read_seconds_since_boot(uptime_file: Path = UPTIME_FILE) -> float:
    return float(uptime_file.read_text().split()[0])


def explain_too_soon(seconds_since_boot: float) -> str | None:
    if seconds_since_boot >= MINIMUM_UPTIME_BEFORE_REBOOT_S:
        return None
    return (
        f"it started {seconds_since_boot:.0f} s ago; "
        f"order this again once it has run {MINIMUM_UPTIME_BEFORE_REBOOT_S} s"
    )
