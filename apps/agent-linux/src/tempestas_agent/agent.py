"""The agent: announce, sample, obey commands carefully, fail safe. See docs/Safety.md."""

from __future__ import annotations

import json
import logging
import math
import threading
import time
import uuid
from contextlib import ExitStack
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from pathlib import Path

from paho.mqtt.enums import MQTTErrorCode

from . import board, contract
from . import gpio as gpio_backends
from . import sensor as sensor_backends
from .apt_installer import AptInstaller
from .board_report import Board, is_same_report
from .board_requests import RequestedAction
from .config import (
    NO_SENSOR_KIND,
    AgentConfig,
    GpioConfig,
    refuse_real_hardware_in_a_virtual_environment,
)
from .ds18b20 import Ds18b20Sensors, Probe
from .environment_clock import WallClock, read_system_time
from .instants import parse_instant
from .node_config import (
    ANSWER_RESULT,
    NodeConfigVerdict,
    build_refusal,
    judge_node_config,
    read_saved_lines,
    record_removed_lines,
    save_settings,
)
from .reboot_command import (
    RebootAnswer,
    RebootOrders,
    explain_too_soon,
    judge_reboot_command,
    read_seconds_since_boot,
)
from .release_installer import ReleaseInstaller
from .release_layout import PendingUpdate, ReleaseLayout, ReleaseStore, UpdateOutcome
from .update_command import (
    ANSWER_ALARM,
    ANSWER_FAILED_STATUS,
    UpdateVerdict,
    judge_update_command,
    read_update_path,
)
from .update_gate import (
    HealthGate,
    describe_refused_switch,
    is_already_settled,
    is_running_another_release,
    is_still_current,
    is_still_pending,
    pass_gate,
    prune_after_update,
    record_outcome,
    record_start,
    roll_back_gate,
    settle_lost_switch,
    settle_refused_switch,
    settle_update_on_start,
)
from .version import AGENT_NAME, is_installed_from_a_package, read_agent_version
from .world_client import WorldClient

log = logging.getLogger("tempestas.agent")

BOOT_ID_HEX_LENGTH = 12
MILLISECONDS_PER_SECOND = 1000
SEVERITY_CRITICAL = "critical"
SEVERITY_INFO = "info"
# systemd gives up after 5 starts in 300 s, and each applied change is one of them.
MIN_SECONDS_BETWEEN_APPLIED_SETTINGS = 75
SCD4X_METRICS = ("temperature", "humidity", "co2")
SERVER_ONLINE = "online"
SERVER_OFFLINE = "offline"
LAST_OUTCOME_UNDELIVERED = "the last update's result has not reached the server yet"
LAST_UPDATE_UNSETTLED = "the last update is not settled yet, as its state cannot be read"
STOPPING = "the agent is stopping or restarting"
ANOTHER_UPDATE_IN_PROGRESS = "another update is in progress"
# The path unit takes a request within moments, so this long untaken means it is not watching.
UPGRADE_UNIT_PICKUP_SECONDS = 120
# A request taken by then has long shown in the unit's status, so one gone without it was lost.
UPGRADE_UNIT_ANSWER_SECONDS = 2 * UPGRADE_UNIT_PICKUP_SECONDS
PENDING_RECORD_LOST = (
    "its pending record was lost before its health gate finished, so {version} stays"
)
NO_REBOOT_HELPER = "it has no helper that can reboot it"
BOARD_SETTINGS_BEING_WRITTEN = "its board settings are still being written"
STOP_SWITCH_WAIT_S = 10.0
# Long enough for the server to store a hello, short enough for several tries inside the gate.
HELLO_REPEAT_S = 20.0
RELEASE_ROOT_ABOVE_MODULE = 2
# At import: `current` may be switched later.
LOADED_RELEASE = Path(__file__).resolve().parents[RELEASE_ROOT_ABOVE_MODULE]
SWITCH_LOCK_RETRY_S = 0.1
FINAL_UPDATE_STATES = frozenset(
    {contract.UpdateState.HEALTHY, contract.UpdateState.ROLLED_BACK, contract.UpdateState.FAILED}
)
NOT_INSTALLED_FROM_A_RELEASE = (
    "this agent was not installed from a release, so it cannot update itself; "
    "run tools/deploy-agent-linux.sh"
)
INSTALLED_FROM_A_PACKAGE = (
    "this agent was installed from a package, so it updates through apt, not a bundle"
)
APT_UPDATES_NEED_NEWER_SYSTEMD = (
    "this agent takes no updates through apt: before systemd 254, "
    "a version that cannot start would not roll back"
)
NOT_INSTALLED_FROM_THE_PACKAGE = (
    "this agent was not installed from the tempestas-agent package, so it cannot update through apt"
)


def format_instant(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat().replace("+00:00", "Z")


@dataclass
class CommandVerdict:
    """Why a command was accepted or refused. Refusals carry an alarm code."""

    is_accepted: bool
    reason: str | None = None
    alarm: str | None = None


def judge_command(
    payload: bytes,
    *,
    is_retained: bool,
    bound_controller: str | None,
    now: datetime,
) -> CommandVerdict:
    """Decide whether a `gpio/set` may be obeyed: cheapest and most dangerous checks first."""
    if is_retained_clear(payload):
        # Reacting to a clear, even by alarming, risks a loop against whoever cleared it.
        return CommandVerdict(False, "empty payload (a retained clear)")

    if is_retained:
        # Catches replay-on-subscribe only; the ownership check below is what protects the relay.
        return CommandVerdict(
            False, "command carried the retain flag", contract.AlarmCode.RETAINED_COMMAND_DROPPED
        )

    try:
        body = json.loads(payload)
    except (ValueError, UnicodeDecodeError):
        return CommandVerdict(False, "payload is not valid JSON")
    if not isinstance(body, dict):
        return CommandVerdict(False, "payload is not a JSON object")

    if contract.read_schema_major(body.get("schema")) != contract.SUPPORTED_MAJOR:
        return CommandVerdict(False, f"unsupported schema {body.get('schema')!r}")

    issued_by = body.get("issuedBy")
    if bound_controller is not None and issued_by != bound_controller:
        return CommandVerdict(
            False,
            f"issuedBy {issued_by!r} is not the bound controller {bound_controller!r}",
            contract.AlarmCode.CONTROLLER_CONFLICT,
        )

    expiry_refusal = judge_expiry(body.get("expiresAt"), now)
    if expiry_refusal is not None:
        return expiry_refusal

    if not isinstance(body.get("lines"), list) or not body["lines"]:
        return CommandVerdict(False, "command has no lines")
    if not isinstance(body.get("id"), str):
        return CommandVerdict(False, "command has no id")

    return CommandVerdict(True)


def is_retained_clear(payload: bytes) -> bool:
    return payload.strip() == b""


def judge_expiry(expires_at, now: datetime) -> CommandVerdict | None:
    if not isinstance(expires_at, str):
        return CommandVerdict(False, "command has no expiresAt")
    deadline = parse_instant(expires_at)
    if deadline is None:
        return CommandVerdict(False, f"unparseable expiresAt {expires_at!r}")
    if deadline < now:
        return CommandVerdict(False, "command expired", contract.AlarmCode.COMMAND_EXPIRED)
    return None


def has_left_this_node(delivery) -> bool:
    return delivery.rc == MQTTErrorCode.MQTT_ERR_SUCCESS


def is_delivered(delivery) -> bool:
    # paho raises for a publish that never left; reconnecting resends it.
    return has_left_this_node(delivery) and delivery.is_published()


class Agent:
    def __init__(
        self,
        config: AgentConfig,
        client,
        sensor,
        gpio,
        clock=time.monotonic,
        layout: ReleaseStore | None = None,
        installer: ReleaseInstaller | AptInstaller | None = None,
        saved_settings_path: str | None = None,
        has_started_from_saved_settings: bool = False,
        is_simulated: bool = False,
        read_reserved_pins=None,
        find_header_chip_label=gpio_backends.find_header_chip_label,
        wall_clock: WallClock = read_system_time,
        this_board: Board | None = None,
        reboot_orders: RebootOrders | None = None,
        read_seconds_since_boot=read_seconds_since_boot,
    ):
        self.config = config
        # None for a simulated agent, which has no boot file and must never reboot its host.
        self.board = this_board
        self.reboot_orders = reboot_orders or RebootOrders()
        self._read_seconds_since_boot = read_seconds_since_boot
        self._reported_board: dict | None = None
        self._temperatures_by_sensor: dict[str, float | None] = {}
        # None under agent.toml or without --saved-config: the leader's settings are then refused.
        self.saved_settings_path = saved_settings_path
        self.is_simulated = is_simulated
        self._read_reserved_pins = read_reserved_pins or (this_board or board).read_reserved_pins
        self._find_header_chip_label = find_header_chip_label
        # Told, not read from the revision: a start-up fallback clears that but must keep the limit.
        self.has_started_from_saved_settings = has_started_from_saved_settings
        self._started_at = clock()
        # Why the saved settings could not all be applied at start, raised after every hello.
        self.settings_problem: str | None = None
        self.client = client
        self.sensor = sensor
        self.gpio = gpio
        self._clock = clock
        self._wall_clock = wall_clock
        self.layout = layout
        self.installer = installer or build_bundle_installer(layout)
        self.update_gate = None
        self.awaited_switch: PendingUpdate | None = None
        self._awaited_since: float | None = None
        self.outcome_to_report = None
        self._outcome_delivery = None
        self._is_update_settled = False
        self._has_logged_settle_failure = False
        self._was_server_online_at_report = False
        self.is_connected = False
        self.is_server_online = False
        self.restart_requested = threading.Event()
        self.network_thread: threading.Thread | None = None
        self.wake_main_loop = threading.Event()
        self._update_in_progress = threading.Lock()
        self.is_stopping = False
        self._installing_command_id: str | None = None
        self._update_claim_lock = threading.Lock()
        self._settled_command_ids: set[str] = set()
        self._held_until_exit = ExitStack()
        self.boot_id = f"boot-{uuid.uuid4().hex[:BOOT_ID_HEX_LENGTH]}"
        self.agent_version = read_agent_version()
        self.loaded_release = LOADED_RELEASE
        self.sample_sequence = 0
        self.bound_controller: str | None = None
        self.last_heartbeat_at: float | None = None
        self.last_hello_at: float | None = None
        self.is_deadman_tripped = False
        self.lines_left_to_clear = set(config.removed_lines) - set(config.gpio.lines)

    def build_capabilities(self) -> dict:
        capabilities: dict = {
            "contractVersion": contract.SUPPORTED_MAJOR,
            "contractMinor": contract.MQTT_CONTRACT_MINOR,
            # Only the metrics each sensor has: the dashboard draws a dial per declared metric.
            "sensors": [
                self._describe_sensor(sensor_info) for sensor_info in self.sensor.sensors()
            ],
            "hasRtc": True,
        }
        # Omitted entirely when there are no lines, so the server cannot give this node a device.
        if self.config.has_gpio:
            capabilities["gpio"] = {"pins": list(self.config.gpio.lines), "supportsReadback": True}
        return capabilities

    def build_hello_payload(self) -> dict:
        hello = {
            **self._envelope("hello"),
            "kind": self.config.kind,
            "agentName": AGENT_NAME,
            "agentVersion": self.agent_version,
            "bootId": self.boot_id,
            "capabilities": self.build_capabilities(),
            "environment": self.config.environment,
            "configRevision": self.config.config_revision,
            "configId": self.config.config_id,
            "takesConfig": self.saved_settings_path is not None,
            "updatesThrough": self.describe_update_path(),
            contract.DEADMAN_FIELD: self.describe_deadman(),
        }
        board_report = self.build_board_report()
        return {**hello, "board": board_report} if board_report is not None else hello

    def build_board_report(self) -> dict | None:
        if self.board is None:
            return None
        try:
            return self._describe_board(self.board)
        # The hello is what gets a node its relays supervised, so it goes out without the board.
        except Exception:  # noqa: BLE001
            log.exception("could not describe this board")
            return None

    def _describe_board(self, this_board: Board) -> dict:
        report = this_board.build_report(self.config, self.saved_settings_path is not None)
        report["probes"] = [self._add_named_temperature(probe) for probe in report["probes"]]
        reboot_answer = self._read_reboot_answer()
        return {**report, "rebootAnswer": reboot_answer} if reboot_answer else report

    def _add_named_temperature(self, probe: dict) -> dict:
        sensor_id = self._name_probes().get(probe["rom"])
        if sensor_id is None:
            return probe
        return {**probe, "temperatureC": self._temperatures_by_sensor.get(sensor_id)}

    def _name_probes(self) -> dict[str, str]:
        return {probe.rom: probe.sensor_id for probe in self.config.sensor.probes}

    def list_named_roms(self) -> set[str]:
        return set(self._name_probes())

    def _read_reboot_answer(self) -> dict | None:
        answer = self.reboot_orders.read_last_answer()
        if answer is None:
            return None
        helper_refusal = self.board.read_reboot_refusal(answer.order_id)
        if helper_refusal is not None:
            answer = RebootAnswer(answer.order_id, False, helper_refusal)
        return answer.describe()

    def report_changed_board(self) -> None:
        """Says hello again when a bus, a probe or the helper's answer is news to the server."""
        if self.board is None or not self.is_connected:
            return
        board_now = self.build_board_report()
        if board_now is None:
            return
        if not is_same_report(self._reported_board, self._without_named_temperatures(board_now)):
            self.say_hello()

    def _without_named_temperatures(self, report: dict) -> dict:
        """A named probe's readings travel as its sensor's samples, so they are no news here."""
        named_roms = self.list_named_roms()
        return {
            **report,
            "probes": [
                {**probe, "temperatureC": None} if probe["rom"] in named_roms else probe
                for probe in report["probes"]
            ],
        }

    def describe_deadman(self) -> float | None:
        # An agent.toml may hold inf, which JSON cannot carry: the server would refuse the hello.
        return self.config.deadman_s if math.isfinite(self.config.deadman_s) else None

    def describe_update_path(self) -> str:
        if is_installed_from_a_package():
            return (
                contract.UpdatesThrough.APT
                if self.installer is not None
                else contract.UpdatesThrough.HAND
            )
        if self.layout is not None:
            return contract.UpdatesThrough.BUNDLE
        return contract.UpdatesThrough.HAND

    def build_status_payload(self, state: str) -> dict:
        return {**self._envelope("status"), "state": state}

    def build_sample_payload(self, sensor_id: str, reading: sensor_backends.Reading) -> dict:
        # One counter per node: the server's dedupe key includes the sensor, so it is unique enough.
        self.sample_sequence += 1
        is_measuring = has_any_valid_measurement(reading)
        self._temperatures_by_sensor[sensor_id] = reading.temperature_c.value
        return {
            **self._envelope("sample"),
            "seq": self.sample_sequence,
            "sensor": sensor_id,
            "measurements": {
                "co2Ppm": serialize_measurement(reading.co2_ppm),
                "tempC": serialize_measurement(reading.temperature_c),
                "humidityPct": serialize_measurement(reading.humidity_pct),
            },
            "sensorStatus": {
                "ok": is_measuring,
                "consecutiveFailures": 0,
                "lastSuccessTs": format_instant(self._wall_clock()) if is_measuring else None,
            },
        }

    def build_gpio_state_payload(self, pin: int) -> dict:
        level = self.gpio.level(pin)
        return {
            **self._envelope("gpioState"),
            "pin": pin,
            "level": level,
            "known": level in gpio_backends.VALID_LEVELS,
        }

    def build_alarm_payload(self, code: str, severity: str, message: str) -> dict:
        return {
            **self._envelope("alarm"),
            "code": code,
            "severity": severity,
            "message": message,
        }

    def on_command(self, payload: bytes, is_retained: bool) -> dict | None:
        """Judge a `gpio/set` and, if it passes, apply it. Returns the result."""
        verdict = judge_command(
            payload,
            is_retained=is_retained,
            bound_controller=self.bound_controller,
            now=self._wall_clock(),
        )
        if not verdict.is_accepted:
            self._report_refusal(verdict)
            return None

        body = json.loads(payload)
        line_results = [self._drive_line(line) for line in body["lines"]]
        return {
            **self._envelope("gpioResult"),
            "id": body["id"],
            "ok": all(line_result["ok"] for line_result in line_results),
            "lines": line_results,
        }

    def on_heartbeat(self, payload: bytes) -> None:
        try:
            body = json.loads(payload)
        except (ValueError, UnicodeDecodeError):
            return
        if not isinstance(body, dict):
            return
        controller = body.get("controller")
        if isinstance(controller, str) and controller != self.bound_controller:
            log.warning("bound to controller %s (epoch %s)", controller, body.get("epoch"))
            self.bound_controller = controller
        self.last_heartbeat_at = self._clock()
        if self.is_deadman_tripped:
            self.is_deadman_tripped = False
            self.publish_alarm(
                contract.AlarmCode.DEADMAN_CLEARED, SEVERITY_INFO, "heartbeats resumed"
            )
        gate = self.update_gate
        if gate is None:
            return
        gate.note_heartbeat(body)
        if self._should_repeat_hello(gate):
            log.info("the server has not taken this release's hello - saying hello again")
            self.say_hello()

    def _should_repeat_hello(self, gate: HealthGate) -> bool:
        return gate.is_refused() and self._is_hello_repeat_due()

    def _is_hello_repeat_due(self) -> bool:
        last_hello_at = self.last_hello_at
        return last_hello_at is not None and self._clock() - last_hello_at >= HELLO_REPEAT_S

    def on_server_status(self, payload: bytes, is_retained: bool) -> None:
        try:
            body = json.loads(payload)
        except (ValueError, UnicodeDecodeError):
            return
        state = body.get("state") if isinstance(body, dict) else None
        if state == SERVER_ONLINE:
            self._on_server_online(is_retained)
        elif state == SERVER_OFFLINE:
            self._on_server_offline()

    def _on_server_online(self, is_retained: bool) -> None:
        self.is_server_online = True
        self._start_watching_the_gate()
        # A retained online is the broker's replay, already answered by announce.
        if not is_retained:
            log.info("the server came back online - saying hello again")
            self.say_hello()
        if self._was_outcome_sent_while_server_away():
            self.report_settled_update()

    def _on_server_offline(self) -> None:
        self.is_server_online = False
        # A broker ack does not prove the server read it.
        self._was_server_online_at_report = False
        self._stop_watching_the_gate()
        log.warning(
            "the server reported itself offline - holding the lines for the dead-man (%.0fs)",
            self.config.deadman_s,
        )

    def on_hello_request(self, payload: bytes, is_retained: bool) -> None:
        # A retained request is the broker's replay on our connect, already answered by announce.
        if is_retained or not payload:
            return
        log.info("a server asked for a hello - saying hello again")
        self.say_hello()

    def say_hello(self) -> None:
        topic = contract.build_hello_topic(self.config.node_id)
        hello = self.build_hello_payload()
        delivery = self.publish("hello", topic, hello)
        if not has_left_this_node(delivery):
            return
        if "board" in hello:
            self._reported_board = self._without_named_temperatures(hello["board"])
        self.last_hello_at = self._clock()
        # The alarm is not retained, and a hello from a restart clears the leader's copy of it.
        self.report_settings_problem()
        # Read once: the main loop may drop the gate meanwhile.
        gate = self.update_gate
        if gate is not None:
            gate.note_hello(self.agent_version)
            if self.is_server_online:
                gate.start_watching(self._clock())

    def on_connected(self) -> None:
        self.is_connected = True

    def on_disconnected(self) -> None:
        self.is_connected = False
        self.is_server_online = False
        self._stop_watching_the_gate()

    def settle_update(self) -> None:
        try:
            settlement = settle_update_on_start(self.layout, self.loaded_release)
        except BlockingIOError:
            return
        except OSError as error:
            # A bad card must not stop the dead-man starting.
            if not self._has_logged_settle_failure:
                log.error("could not settle the last update; trying again each tick: %s", error)
                self._has_logged_settle_failure = True
            return
        if self._has_logged_settle_failure:
            log.info("settled the last update after all")
        if settlement.should_restart:
            log.warning(
                "`current` moved off %s after this process loaded it - restarting into it",
                self.loaded_release.name,
            )
            self.request_restart()
            return
        self.update_gate = settlement.gate
        self._await_switch(settlement.awaited_switch)
        self.outcome_to_report = settlement.outcome
        # Last: on_update trusts the gate and outcome once this is set.
        self._is_update_settled = True
        if self.is_connected:
            # Announced before the gate existed, so say hello again for it.
            self.say_hello()
            self.report_settled_update()

    def report_settled_update(self) -> None:
        outcome = self.outcome_to_report
        if outcome is None:
            return
        self._was_server_online_at_report = self.is_server_online
        self._settled_command_ids.add(outcome.command_id)
        self._outcome_delivery = self.publish_update_status(
            outcome.command_id, outcome.state, outcome.reason
        )

    def on_update(self, payload: bytes, is_retained: bool) -> None:
        verdict = judge_update_command(
            payload,
            is_retained=is_retained,
            bound_controller=self.bound_controller,
            running_app=AGENT_NAME,
            now=self._wall_clock(),
        )
        if self._is_known_update(verdict.command_id):
            # Answering a redelivery would contradict what it reported.
            log.info("ignored a repeat of update %s", verdict.command_id)
            return
        if not verdict.is_accepted:
            self._report_update_refusal(verdict)
            return
        # Shared with stop_updates, so nothing is claimed once stopping.
        with self._update_claim_lock:
            refusal = self._claim_update_or_explain_refusal(verdict.command)
        if refusal is not None:
            self._report_install(verdict.command_id, contract.UpdateState.FAILED, refusal)
            return
        try:
            # Off the MQTT thread, so a download never delays commands.
            threading.Thread(
                target=self._install_update, args=(verdict.command,), name="update", daemon=True
            ).start()
        except RuntimeError as error:
            with self._update_claim_lock:
                self._installing_command_id = None
                self._update_in_progress.release()
            self._report_install(verdict.command_id, contract.UpdateState.FAILED, str(error))

    def on_node_config(self, payload: bytes, is_retained: bool) -> None:
        verdict = judge_node_config(
            payload,
            is_retained=is_retained,
            bound_controller=self.bound_controller,
            takes_settings_from_leader=self.saved_settings_path is not None,
            current_config=self.config,
            is_simulated=self.is_simulated,
            read_reserved_pins=self._read_reserved_pins,
            header_chip_label=self._read_header_chip_label(),
            now=datetime.now(UTC),
            **self._describe_board_limits(),
        )
        if not verdict.is_accepted:
            self._report_node_config_refusal(verdict)
            return
        if self._is_running_settings_of(verdict):
            self._record_revision_it_already_runs(verdict)
            return
        reason_to_wait = self._explain_why_it_cannot_restart_yet()
        if reason_to_wait is not None:
            self._report_node_config_refusal(build_refusal(verdict, reason_to_wait))
            return
        self._save_and_restart_into(verdict)

    def _describe_board_limits(self) -> dict:
        if self.board is None:
            return {}
        return {
            "header_pins": self.board.list_header_pins(),
            "can_write_board_settings": self.board.can_write_settings(),
        }

    def _ask_helper_to_write_board_settings(self, verdict: NodeConfigVerdict) -> None:
        # Asked even for settings it already runs: the boot file may never have had them.
        if verdict.bus_settings is None:
            return
        try:
            self.board.request(RequestedAction.WRITE, verdict.command_id)
        except OSError as error:
            log.error("could not ask the helper to write the board settings: %s", error)

    def on_reboot(self, payload: bytes, is_retained: bool) -> None:
        verdict = judge_reboot_command(
            payload,
            is_retained=is_retained,
            bound_controller=self.bound_controller,
            now=datetime.now(UTC),
        )
        if not verdict.is_accepted:
            log.warning("refused a reboot: %s", verdict.reason)
            if verdict.alarm is not None:
                self.publish_alarm(
                    verdict.alarm, SEVERITY_CRITICAL, f"refused a reboot: {verdict.reason}"
                )
            return
        if self.reboot_orders.has_judged(verdict.order_id):
            log.info("ignored a repeat of reboot %s", verdict.order_id)
            return
        self._carry_out_reboot(verdict.order_id)
        self.say_hello()

    def _carry_out_reboot(self, order_id: str) -> None:
        refusal = self._explain_why_it_cannot_reboot()
        try:
            # On the card first, so this order is known after the reboot it asks for.
            self.reboot_orders.record(RebootAnswer(order_id, refusal is None, refusal))
            if refusal is None:
                log.warning("rebooting on order %s", order_id)
                self.board.request(RequestedAction.REBOOT, order_id)
        except OSError as error:
            log.error("could not ask for the reboot %s: %s", order_id, error)
            self._record_failed_reboot(order_id, error)

    def _record_failed_reboot(self, order_id: str, failure: OSError) -> None:
        try:
            self.reboot_orders.record(RebootAnswer(order_id, False, f"could not ask: {failure}"))
        except OSError as error:
            log.error("could not record the reboot %s: %s", order_id, error)

    def _explain_why_it_cannot_reboot(self) -> str | None:
        if self.board is None or not self.board.has_helper():
            return NO_REBOOT_HELPER
        if self._is_updating():
            return ANOTHER_UPDATE_IN_PROGRESS
        if self.board.is_write_waiting():
            return BOARD_SETTINGS_BEING_WRITTEN
        return explain_too_soon(self._read_seconds_since_boot())

    def _is_updating(self) -> bool:
        return (
            self._installing_command_id is not None
            or self.update_gate is not None
            or self.awaited_switch is not None
        )

    def _read_header_chip_label(self) -> str | None:
        if self.is_simulated:
            return GpioConfig.chip_label
        return self._find_header_chip_label()

    def _is_running_settings_of(self, verdict: NodeConfigVerdict) -> bool:
        asked_for = (verdict.sensor, verdict.gpio, verdict.deadman_s)
        return asked_for == (self.config.sensor, self.config.gpio, self.config.deadman_s)

    def _record_revision_it_already_runs(self, verdict: NodeConfigVerdict) -> None:
        removed_lines = self._find_lines_removed_by(verdict)
        if not self._save_or_refuse(verdict, removed_lines):
            return
        # It already runs without them, so it need not restart before clearing them.
        self.lines_left_to_clear |= removed_lines
        self.clear_removed_lines_state()
        self.config = replace(
            self.config,
            config_revision=verdict.revision,
            config_id=verdict.command_id,
            bus_settings=verdict.bus_settings,
        )
        # The leader now asks for what it runs, so the start-up problem is settled.
        self.settings_problem = None
        self.publish_node_config_result(verdict)
        self.say_hello()

    def _explain_why_it_cannot_restart_yet(self) -> str | None:
        """Each change costs a restart, and too many in a row and systemd stops restarting it."""
        if not self.has_started_from_saved_settings:
            return None
        seconds_running = self._clock() - self._started_at
        if seconds_running >= MIN_SECONDS_BETWEEN_APPLIED_SETTINGS:
            return None
        return (
            f"it started on the leader's settings {seconds_running:.0f} s ago; send these again "
            f"once it has run {MIN_SECONDS_BETWEEN_APPLIED_SETTINGS} s"
        )

    def _save_and_restart_into(self, verdict: NodeConfigVerdict) -> None:
        if not self._save_or_refuse(verdict, self._find_lines_removed_by(verdict)):
            return
        log.warning(
            "saved configuration revision %s from the leader; restarting to apply it",
            verdict.revision,
        )
        self.publish_node_config_result(verdict)
        self.request_restart()

    def _save_or_refuse(self, verdict: NodeConfigVerdict, removed_lines: set[int]) -> bool:
        document = record_removed_lines(verdict.document, removed_lines)
        try:
            save_settings(self.saved_settings_path, document)
        except OSError as error:
            self._report_node_config_refusal(build_refusal(verdict, f"could not save it: {error}"))
            return False
        self._ask_helper_to_write_board_settings(verdict)
        return True

    def _find_lines_removed_by(self, verdict: NodeConfigVerdict) -> set[int]:
        """The lines last saved, or still to clear, that these settings no longer claim."""
        earlier_lines = read_saved_lines(self.saved_settings_path) | self.lines_left_to_clear
        return earlier_lines - set(verdict.gpio.lines)

    def _report_node_config_refusal(self, verdict: NodeConfigVerdict) -> None:
        log.warning("refused a configuration: %s", verdict.reason)
        if verdict.answer == ANSWER_ALARM:
            self.publish_alarm(
                verdict.alarm, SEVERITY_CRITICAL, f"refused a configuration: {verdict.reason}"
            )
        elif verdict.answer == ANSWER_RESULT:
            self.publish_node_config_result(verdict)

    def publish_node_config_result(self, verdict: NodeConfigVerdict):
        payload = {
            **self._envelope("nodeConfigResult"),
            "id": verdict.command_id,
            "revision": verdict.revision,
            "accepted": verdict.is_accepted,
        }
        if verdict.reason is not None:
            payload["reason"] = verdict.reason
        if verdict.refused_pins:
            payload["refusedPins"] = verdict.refused_pins
        return self.publish(
            "nodeConfigResult",
            contract.build_node_config_result_topic(self.config.node_id),
            payload,
        )

    def remove_unfinished_downloads(self) -> None:
        if self.layout is None:
            return
        try:
            removed = self.layout.remove_unfinished_downloads()
        except OSError as error:
            log.error("could not remove unfinished downloads: %s", error)
            return
        for name in removed:
            log.info("removed the unfinished download %s", name)

    def stop_updates(self) -> None:
        """So the process never exits halfway through a switch."""
        with self._update_claim_lock:
            self.is_stopping = True
            installing_command_id = self._installing_command_id
        if self.layout is None or installing_command_id is None:
            # Nothing can switch, so the relays need not wait.
            return
        try:
            if self._hold_switch_lock_until_exit():
                self._fail_an_install_that_cannot_switch(installing_command_id)
        except OSError as error:
            log.error("could not hold the switch lock while stopping: %s", error)

    def _hold_switch_lock_until_exit(self) -> bool:
        deadline = time.monotonic() + STOP_SWITCH_WAIT_S
        while True:
            try:
                self._held_until_exit.enter_context(self.layout.hold_switch_lock(should_wait=False))
                return True
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    log.error("stopping without the switch lock: it stayed busy")
                    return False
                time.sleep(SWITCH_LOCK_RETRY_S)

    def _fail_an_install_that_cannot_switch(self, command_id: str) -> None:
        pending = self.layout.read_pending()
        if pending is not None and pending.command_id == command_id:
            return
        self._report_failed_install(command_id, STOPPING)

    def has_current_moved_off_this_release(self) -> bool:
        if self.layout is None:
            return False
        try:
            return is_running_another_release(self.layout, self.loaded_release)
        except OSError:
            return False

    def request_restart(self) -> None:
        self.restart_requested.set()
        self.wake_main_loop.set()

    def tend_update(self) -> None:
        if not self._is_update_settled:
            self.settle_update()
        self._record_start_of_gated_release()
        self._settle_update_gate()
        self._watch_the_upgrade_unit()
        self._forget_delivered_outcome()

    def publish_update_status(self, command_id: str, state: str, reason: str | None = None):
        payload = {**self._envelope("updateStatus"), "id": command_id, "state": state}
        if reason is not None:
            payload["reason"] = reason
        return self.publish(
            "updateStatus", contract.build_update_status_topic(self.config.node_id), payload
        )

    def enter_failsafe(self, code: str, message: str) -> None:
        # Hardware, then the retained state, then the alarm: whoever reacts already has the truth.
        self.gpio.failsafe()
        self.publish_gpio_state(self.config.gpio.lines)
        self.publish_alarm(code, SEVERITY_CRITICAL, message)

    def check_deadman(self) -> bool:
        """Fail safe locally when the controller goes quiet. Returns True if it trips."""
        if self.last_heartbeat_at is None or self.is_deadman_tripped:
            return False
        if not self._is_heartbeat_overdue():
            return False

        self.is_deadman_tripped = True
        log.error("no heartbeat for %.0fs - entering failsafe", self.config.deadman_s)
        self.enter_failsafe(
            contract.AlarmCode.DEADMAN_TRIPPED,
            f"no controller heartbeat for {self.config.deadman_s:.0f}s",
        )
        return True

    def publish(self, message_kind: str, topic: str, payload: dict):
        qos, retain = contract.QOS[message_kind]
        return self.client.publish(topic, json.dumps(payload), qos=qos, retain=retain)

    def publish_gpio_state(self, pins) -> None:
        for pin in pins:
            self.publish(
                "gpioState",
                contract.build_gpio_state_topic(self.config.node_id, pin),
                self.build_gpio_state_payload(pin),
            )

    def clear_removed_lines_state(self) -> None:
        """An empty retained message deletes the level a line it no longer claims last reported."""
        qos, retain = contract.QOS["gpioState"]
        for pin in sorted(self.lines_left_to_clear):
            topic = contract.build_gpio_state_topic(self.config.node_id, pin)
            if has_left_this_node(self.client.publish(topic, b"", qos=qos, retain=retain)):
                log.info("cleared the reported level of BCM %s, which it no longer claims", pin)
                self.lines_left_to_clear.discard(pin)

    def report_settings_problem(self) -> None:
        if self.settings_problem is not None:
            self.publish_alarm(
                contract.AlarmCode.SETTINGS_NOT_APPLIED, SEVERITY_CRITICAL, self.settings_problem
            )

    def publish_sensor_alarms(self) -> None:
        for alarm in self.sensor.take_alarms():
            severity = SEVERITY_INFO if alarm.is_cleared else SEVERITY_CRITICAL
            self.publish_alarm(alarm.code, severity, alarm.message)

    def publish_alarm(self, code: str, severity: str, message: str) -> None:
        self.publish(
            "alarm",
            contract.build_alarm_topic(self.config.node_id),
            self.build_alarm_payload(code, severity, message),
        )

    def _envelope(self, schema_kind: str) -> dict:
        return {
            "schema": contract.SCHEMAS[schema_kind],
            "node": self.config.node_id,
            "ts": format_instant(self._wall_clock()),
        }

    def _describe_sensor(self, sensor_info: sensor_backends.SensorInfo) -> dict:
        return {
            "sensorId": sensor_info.sensor_id,
            "kind": sensor_info.kind,
            "metrics": list(sensor_info.metrics),
            "sampleIntervalMs": int(self.config.sensor.sample_interval_s * MILLISECONDS_PER_SECOND),
        }

    def _report_refusal(self, verdict: CommandVerdict) -> None:
        if verdict.alarm:
            log.error("refused a command: %s", verdict.reason)
            self.publish_alarm(verdict.alarm, SEVERITY_CRITICAL, verdict.reason or "refused")
        else:
            log.debug("ignored a command: %s", verdict.reason)

    def _settle_update_gate(self) -> None:
        gate = self.update_gate
        if gate is None:
            return
        has_passed = gate.is_passed()
        if not has_passed and not gate.is_overdue(self._clock()):
            return
        try:
            with self.layout.hold_switch_lock(should_wait=False):
                should_prune = self._settle_gate_while_locked(gate, has_passed)
        except BlockingIOError:
            return
        except OSError as error:
            log.error("could not settle the update to %s: %s", gate.pending.version, error)
            return
        self.update_gate = None
        if should_prune:
            self._prune_after_passing(gate)

    def _settle_gate_while_locked(self, gate: HealthGate, has_passed: bool) -> bool:
        if not is_still_pending(self.layout, gate):
            self._report_update_replaced_by_hand_deploy(gate)
            return False
        if not is_still_current(self.layout, gate):
            log.warning("update to %s was rolled back under it", gate.pending.version)
            self.request_restart()
            return False
        if not has_passed:
            self._fail_update_gate(gate)
            return False
        self._pass_update_gate(gate)
        return True

    def _report_update_replaced_by_hand_deploy(self, gate: HealthGate) -> None:
        log.warning("update to %s was replaced by a hand deploy", gate.pending.version)
        recorded = self.layout.read_outcome()
        if is_already_settled(recorded, gate.pending):
            self.outcome_to_report = recorded
            self.report_settled_update()
            return
        self._report_install(
            gate.pending.command_id,
            contract.UpdateState.FAILED,
            PENDING_RECORD_LOST.format(version=gate.pending.version),
        )

    def _pass_update_gate(self, gate: HealthGate) -> None:
        log.info("update to %s passed its health gate", gate.pending.version)
        self.outcome_to_report = pass_gate(self.layout, gate)
        self.report_settled_update()

    def _prune_after_passing(self, gate: HealthGate) -> None:
        # Outside the lock, so a slow prune never blocks a deploy.
        try:
            prune_after_update(self.layout, gate.pending)
        except BlockingIOError:
            log.info("did not prune old releases: the switch lock is busy")
        except OSError as error:
            log.error("could not prune old releases: %s", error)

    def _fail_update_gate(self, gate: HealthGate) -> None:
        # Described once, so a heartbeat arriving meanwhile cannot split the log from the record.
        reason = gate.describe_failure()
        log.error("update gate failed: %s - rolling back", reason)
        if self.layout.is_switch_immediate:
            self._switch_back_and_restart(gate, reason)
        else:
            self._ask_the_upgrade_unit_to_roll_back(gate, reason)

    def _ask_the_upgrade_unit_to_roll_back(self, gate: HealthGate, reason: str) -> None:
        try:
            # Unreported: the package restarts the previous agent, which reports it.
            self._await_switch(self.layout.request_rollback(gate.pending, reason))
        except (OSError, ValueError) as error:
            rolling_back = replace(gate.pending, rollback_reason=reason)
            refusal = f"could not leave the upgrade unit a request: {error}"
            failure = describe_refused_switch(rolling_back, refusal)
            self.outcome_to_report = record_outcome(self.layout, failure)
            self.report_settled_update()
            return
        log.warning("asked the upgrade unit for %s", gate.pending.previous_release)

    def _watch_the_upgrade_unit(self) -> None:
        awaited = self.awaited_switch
        if awaited is None:
            return
        try:
            with self.layout.hold_switch_lock(should_wait=False):
                is_still_awaited = self.layout.read_pending() == awaited
                has_changed_the_package = (
                    is_still_awaited and self.layout.has_switch_changed_the_package(awaited)
                )
                outcome = (
                    self._settle_unanswered_switch(awaited)
                    if is_still_awaited and not has_changed_the_package
                    else None
                )
        except BlockingIOError:
            return
        except OSError as error:
            log.error("could not read the upgrade unit's answer for %s: %s", awaited.version, error)
            return
        if has_changed_the_package:
            self._restart_into_the_changed_package(awaited)
            return
        if is_still_awaited and outcome is None:
            return
        self.awaited_switch = None
        if outcome is not None:
            log.error("the upgrade unit refused a switch: %s", outcome.reason)
            self.outcome_to_report = outcome
            self.report_settled_update()

    def _await_switch(self, pending: PendingUpdate | None) -> None:
        self.awaited_switch = pending
        self._awaited_since = self._clock()

    def _has_awaited_for(self, seconds: int) -> bool:
        return self._awaited_since is not None and self._clock() - self._awaited_since >= seconds

    def _settle_unanswered_switch(self, awaited: PendingUpdate) -> UpdateOutcome | None:
        outcome = settle_refused_switch(self.layout, awaited)
        if outcome is not None or not self._has_awaited_for(UPGRADE_UNIT_PICKUP_SECONDS):
            return outcome
        return settle_lost_switch(
            self.layout,
            awaited,
            UPGRADE_UNIT_PICKUP_SECONDS,
            has_had_time_to_answer=self._has_awaited_for(UPGRADE_UNIT_ANSWER_SECONDS),
        )

    def _restart_into_the_changed_package(self, awaited: PendingUpdate) -> None:
        # The record stays, so the version dpkg now holds runs its gate after the restart.
        log.warning(
            "the upgrade unit changed the package for %s but left this agent running - restarting",
            awaited.version,
        )
        self.awaited_switch = None
        self.request_restart()

    def _switch_back_and_restart(self, gate: HealthGate, reason: str) -> None:
        try:
            # Unsent: the previous release reports it after the restart.
            self.outcome_to_report = roll_back_gate(self.layout, gate, reason)
        finally:
            if self._has_switched_back(gate):
                self.request_restart()
        if not self.restart_requested.is_set():
            # No restart means nothing to roll back to, so report now.
            self.report_settled_update()

    def _has_switched_back(self, gate: HealthGate) -> bool:
        return self.layout.read_current_release() == gate.pending.previous_release

    def _was_outcome_sent_while_server_away(self) -> bool:
        return not self._was_server_online_at_report

    def _start_watching_the_gate(self) -> None:
        gate = self.update_gate
        if gate is not None and gate.has_said_hello:
            gate.start_watching(self._clock())

    def _stop_watching_the_gate(self) -> None:
        gate = self.update_gate
        if gate is not None:
            gate.stop_watching(self._clock())

    def _explain_why_it_cannot_install_bundles(self) -> str:
        if is_installed_from_a_package():
            return INSTALLED_FROM_A_PACKAGE
        return NOT_INSTALLED_FROM_A_RELEASE

    def _explain_why_it_cannot_install_through(self, update_path) -> str:
        if is_installed_from_a_package() and self.installer is None:
            return APT_UPDATES_NEED_NEWER_SYSTEMD
        if update_path != contract.UpdatesThrough.APT:
            return self._explain_why_it_cannot_install_bundles()
        return NOT_INSTALLED_FROM_THE_PACKAGE

    def _can_install_through(self, update_path) -> bool:
        return self.installer is not None and self.installer.updates_through == update_path

    def _claim_update_or_explain_refusal(self, command: dict) -> str | None:
        update_path = read_update_path(command)
        if not self._can_install_through(update_path):
            return self._explain_why_it_cannot_install_through(update_path)
        if self.is_stopping or self.restart_requested.is_set():
            return STOPPING
        if not self._is_update_settled:
            return LAST_UPDATE_UNSETTLED
        if self._has_undelivered_outcome():
            # Installing would clear an outcome the server has not heard.
            return LAST_OUTCOME_UNDELIVERED
        if self.update_gate is not None or self.awaited_switch is not None:
            return ANOTHER_UPDATE_IN_PROGRESS
        if not self._update_in_progress.acquire(blocking=False):
            return ANOTHER_UPDATE_IN_PROGRESS
        self._installing_command_id = command["id"]
        return None

    def _is_known_update(self, command_id: str | None) -> bool:
        if command_id is None:
            return False
        gate, outcome, awaited = self.update_gate, self.outcome_to_report, self.awaited_switch
        known_ids = {
            self._installing_command_id,
            gate.pending.command_id if gate is not None else None,
            outcome.command_id if outcome is not None else None,
            awaited.command_id if awaited is not None else None,
        }
        return command_id in known_ids or command_id in self._settled_command_ids

    def _has_undelivered_outcome(self) -> bool:
        delivery = self._outcome_delivery
        has_server_heard_it = (
            delivery is not None and is_delivered(delivery) and self._was_server_online_at_report
        )
        return self.outcome_to_report is not None and not has_server_heard_it

    def _record_start_of_gated_release(self) -> None:
        gate = self.update_gate
        if gate is None or gate.is_start_recorded or not gate.has_said_hello:
            return
        try:
            with self.layout.hold_switch_lock(should_wait=False):
                if is_still_pending(self.layout, gate):
                    record_start(self.layout, gate)
        except BlockingIOError:
            return
        except OSError as error:
            log.error("could not record that %s started: %s", gate.pending.version, error)
            return
        gate.is_start_recorded = True

    def _forget_delivered_outcome(self) -> None:
        outcome = self.outcome_to_report
        if outcome is None or self._has_undelivered_outcome():
            return
        try:
            with self.layout.hold_switch_lock(should_wait=False):
                # A hand deploy may have recorded a newer one.
                if self.layout.read_outcome() == outcome:
                    self.layout.clear_outcome()
        except BlockingIOError:
            return
        except OSError as error:
            log.error("could not forget a delivered update outcome: %s", error)
            return
        with self._update_claim_lock:
            # A failed install may have set a newer one.
            if self.outcome_to_report is outcome:
                self.outcome_to_report = None
                self._outcome_delivery = None

    def _install_update(self, command: dict) -> None:
        command_id = command["id"]
        try:
            pending = self.installer.install(
                command, report=lambda state: self._report_install(command_id, state)
            )
        except Exception as error:  # noqa: BLE001 - reported to the server, never swallowed
            log.error("update to %s failed: %s", command.get("version"), error)
            if self._is_left_for_the_next_start(command_id):
                log.error(
                    "could not undo the switch to %s - restarting to settle it", command["version"]
                )
                self._report_restart_into(command_id)
                return
            try:
                self._report_failed_install(command_id, str(error))
            finally:
                self._installing_command_id = None
                self._update_in_progress.release()
            return
        if not self.layout.is_switch_immediate:
            self._await_the_upgrade_unit(pending)
            return
        log.warning("installed %s - restarting into it", command["version"])
        self._report_restart_into(command_id)

    def _await_the_upgrade_unit(self, pending: PendingUpdate) -> None:
        log.warning("asked the upgrade unit to install %s", pending.version)
        with self._update_claim_lock:
            # Set before the release, so no second update is claimed between them.
            self._await_switch(pending)
            self._installing_command_id = None
            self._update_in_progress.release()

    def _report_restart_into(self, command_id: str) -> None:
        try:
            # Before the restart stops the network loop, or it is often lost.
            self.publish_update_status(command_id, contract.UpdateState.RESTARTING)
        finally:
            # `current` has switched, so restart even if the publish failed.
            self.request_restart()

    def _is_left_for_the_next_start(self, command_id: str) -> bool:
        try:
            pending = self.layout.read_pending()
        except OSError:
            return False
        return pending is not None and pending.command_id == command_id

    def _report_failed_install(self, command_id: str, reason: str) -> None:
        recorded = self._read_recorded_outcome(command_id)
        if recorded is None:
            self._report_install(command_id, contract.UpdateState.FAILED, reason)
            return
        with self._update_claim_lock:
            if command_id in self._settled_command_ids:
                return
            self.outcome_to_report = recorded
            self.report_settled_update()

    def _read_recorded_outcome(self, command_id: str) -> UpdateOutcome | None:
        try:
            recorded = self.layout.read_outcome()
        except OSError:
            return None
        return recorded if recorded is not None and recorded.command_id == command_id else None

    def _report_install(self, command_id: str, state: str, reason: str | None = None) -> None:
        # A stop and the install thread may both answer; only one may.
        with self._update_claim_lock:
            if command_id in self._settled_command_ids:
                return
            if state in FINAL_UPDATE_STATES:
                self._settled_command_ids.add(command_id)
            self.publish_update_status(command_id, state, reason)

    def _report_update_refusal(self, verdict: UpdateVerdict) -> None:
        if verdict.answer == ANSWER_ALARM:
            log.error("refused an update: %s", verdict.reason)
            self.publish_alarm(verdict.alarm, SEVERITY_CRITICAL, verdict.reason)
        elif verdict.answer == ANSWER_FAILED_STATUS:
            log.error("refused an update: %s", verdict.reason)
            self._report_install(verdict.command_id, contract.UpdateState.FAILED, verdict.reason)
        else:
            log.info("ignored an update: %s", verdict.reason)

    def _drive_line(self, line: dict) -> dict:
        pin, level = int(line["pin"]), int(line["level"])
        try:
            self.gpio.write(pin, level)
            readback = self.gpio.level(pin)
        except Exception as error:  # noqa: BLE001 - reported, never swallowed
            log.error("pin %s could not be driven: %s", pin, error)
            return {
                "pin": pin,
                "requested": level,
                "readback": None,
                "ok": False,
                "error": str(error),
            }
        # An unreadable readback is a failure too: unknown on a burner relay is not done.
        return {"pin": pin, "requested": level, "readback": readback, "ok": readback == level}

    def _is_heartbeat_overdue(self) -> bool:
        return self._clock() - self.last_heartbeat_at >= self.config.deadman_s


def build_bundle_installer(layout: ReleaseStore | None) -> ReleaseInstaller | None:
    return ReleaseInstaller(layout) if isinstance(layout, ReleaseLayout) else None


def has_any_valid_measurement(reading: sensor_backends.Reading) -> bool:
    return reading.co2_ppm.valid or reading.temperature_c.valid or reading.humidity_pct.valid


def serialize_measurement(measurement: sensor_backends.Measurement) -> dict:
    serialized: dict = {
        "value": measurement.value,
        "valid": measurement.valid,
        "unit": measurement.unit,
    }
    if measurement.reason:
        serialized["reason"] = measurement.reason
    return serialized


def build_backends(config: AgentConfig, is_simulated: bool):
    """Wire the sensor and GPIO backends the configuration asks for."""
    refuse_real_hardware_in_a_virtual_environment(config, is_simulated)
    world_client = WorldClient(config.world.url) if config.world.url else None
    gpio = _build_gpio(config, world_client, is_simulated)
    gpio.claim(config.gpio.lines, config.gpio.failsafe)
    return _build_sensor_set(config, world_client, gpio, is_simulated), gpio


def _build_gpio(config: AgentConfig, world_client: WorldClient | None, is_simulated: bool):
    if world_client is not None and config.gpio.lines:
        return gpio_backends.WorldGpio(config.node_id, world_client)
    return gpio_backends.build(config.gpio.lines, config.gpio.chip_label, is_simulated)


def _build_sensor_set(
    config: AgentConfig, world_client: WorldClient | None, gpio, is_simulated: bool
):
    sensor_config = config.sensor
    if world_client is not None and config.world.sensors is not None:
        return sensor_backends.WorldSensors(world_client, config.world.sensors)
    if sensor_config.kind == NO_SENSOR_KIND:
        return sensor_backends.NoSensors()
    if sensor_config.kind == "ds18b20" and not is_simulated:
        return Ds18b20Sensors(
            tuple(Probe(probe.rom, probe.sensor_id) for probe in sensor_config.probes),
            w1_root=sensor_config.w1_root,
            max_change_c_per_min=sensor_config.temperature_max_change_c_per_min,
            refusal_interval_s=sensor_config.sample_interval_s,
        )
    sensor_info = sensor_backends.SensorInfo(sensor_config.sensor_id, "scd4x", SCD4X_METRICS)
    return sensor_backends.SingleSensor(
        _build_single_sensor(config, world_client, gpio, is_simulated), sensor_info
    )


def _build_single_sensor(
    config: AgentConfig, world_client: WorldClient | None, gpio, is_simulated: bool
):
    sensor_config = config.sensor
    if world_client is not None and sensor_config.kind == "world":
        return sensor_backends.WorldSensor(
            world_client, config.world.position, offset_c=sensor_config.temperature_offset_c
        )
    if sensor_config.kind == "simulated" or is_simulated:
        return sensor_backends.SimulatedSensor(gpio=gpio if config.has_gpio else None)
    return sensor_backends.Scd4xSensor(
        bus=sensor_config.bus,
        address=sensor_config.address,
        offset_c=sensor_config.temperature_offset_c,
        altitude_m=sensor_config.altitude_m,
        co2_min_ppm=sensor_config.co2_min_ppm,
        co2_max_ppm=sensor_config.co2_max_ppm,
        asc_enabled=sensor_config.automatic_self_calibration,
        max_change_ppm_per_min=sensor_config.co2_max_change_ppm_per_min,
    )
