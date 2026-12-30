"""Run the agent: `tempestas-agent --config <agent.toml>`, or `--simulated` with no hardware."""

from __future__ import annotations

import argparse
import faulthandler
import json
import logging
import math
import os
import signal
import sys
import threading
import time
from dataclasses import dataclass, replace

import paho.mqtt.client as mqtt

from . import contract, join, roll_back_update
from .agent import Agent, build_backends
from .apt_installer import (
    MINIMUM_SYSTEMD_FOR_APT_UPDATES,
    AptInstaller,
    can_roll_back_a_version_that_cannot_start,
)
from .apt_release_store import AptReleaseStore
from .board_report import Board, ProbeFinder
from .config import (
    DEFAULT_DEADMAN_S,
    AgentConfig,
    ConfigError,
    GpioConfig,
    SensorConfig,
    load,
    refuse_real_hardware_in_a_virtual_environment,
)
from .environment_clock import build_wall_clock
from .release_layout import ReleaseLayout, ReleaseStore
from .runtime import AlreadyRunning, SingleInstance, sd_notify
from .sensor import NoSensors
from .version import is_installed_from_a_package
from .world_client import WorldUnreachable

log = logging.getLogger("tempestas.agent")

EXIT_OK = 0
EXIT_BAD_CONFIG = 2
EXIT_ALREADY_RUNNING = 3
EXIT_NO_CLOCK = 4
EXIT_RESTART_FOR_UPDATE = 75
CONNECT_ACCEPTED = 0
LOCK_PATH_TEMPLATE = "/run/tempestas/agent-{node_id}.lock"
LOG_FORMAT = "%(asctime)s %(levelname)-7s %(name)s %(message)s"
# Gives the network loop time to send the offline status before it stops.
OFFLINE_FLUSH_S = 0.2
# A signal handler cannot safely set an Event, so the wait polls.
STOP_CHECK_S = 1.0
# systemd asks for a ping every half WatchdogSec.
WATCHDOG_PING_SHARE = 0.5
MICROSECONDS_PER_SECOND = 1_000_000


def main() -> int:
    if sys.argv[1:] == [roll_back_update.COMMAND_NAME]:
        return roll_back_update.main()
    if sys.argv[1:2] == [join.COMMAND_NAME]:
        return join.main(sys.argv[2:])
    arguments = parse_arguments()
    configure_logging(arguments.log_level)
    # The watchdog's SIGABRT then logs where the agent hung.
    faulthandler.enable()

    try:
        config_source = choose_config_source(arguments)
        config, unreadable_settings_problem = load_or_start_bare(config_source)
        refuse_real_hardware_in_a_virtual_environment(config, is_simulated=arguments.simulated)
    except ConfigError as error:
        log.error("refusing to start: %s", error)
        return EXIT_BAD_CONFIG

    try:
        wall_clock = build_wall_clock(config)
    except (ConfigError, WorldUnreachable) as error:
        log.error("refusing to start without its environment's clock: %s", error)
        return EXIT_NO_CLOCK

    # Before anything is opened or announced: two agents on one node_id read as a reboot loop.
    lock = SingleInstance(arguments.lock_file or LOCK_PATH_TEMPLATE.format(node_id=config.node_id))
    try:
        lock.acquire()
    except (AlreadyRunning, OSError) as error:
        log.error("refusing to start: %s", error)
        return EXIT_ALREADY_RUNNING

    started = start_backends(config, config_source, arguments.simulated)
    config, sensor, gpio = started.config, started.sensor, started.gpio
    release_store, installer = choose_how_to_update()
    agent = Agent(
        config,
        client=None,
        sensor=sensor,
        gpio=gpio,
        layout=release_store,
        installer=installer,
        saved_settings_path=config_source.saved_settings_path,
        has_started_from_saved_settings=config_source.is_from_saved_settings,
        is_simulated=arguments.simulated,
        wall_clock=wall_clock,
        this_board=None if arguments.simulated else Board(),
    )
    agent.settings_problem = unreadable_settings_problem or started.settings_problem
    agent.settle_update()
    # Before connecting, so it never removes this run's own download.
    agent.remove_unfinished_downloads()
    client = build_client(agent)
    agent.client = client
    wire(agent, client)

    look_for_probes(agent)
    start(agent, config)
    sd_notify("READY=1")
    try:
        run_until_signalled(agent, config)
    except Exception:
        # Once `current` has switched, a failure exit would roll the new release back.
        if agent.has_current_moved_off_this_release():
            agent.request_restart()
        if not agent.restart_requested.is_set():
            raise
        log.exception("the agent failed after an update was installed; restarting into it")
    finally:
        shut_down_without_raising(agent, lock)
    return EXIT_RESTART_FOR_UPDATE if agent.restart_requested.is_set() else EXIT_OK


def look_for_probes(agent: Agent) -> None:
    if agent.board is not None:
        ProbeFinder(agent.board, agent.list_named_roms).start()


def choose_how_to_update() -> tuple[ReleaseStore | None, AptInstaller | None]:
    """apt for a packaged agent, bundles on a release layout, and otherwise none."""
    if is_installed_from_a_package():
        store = AptReleaseStore()
        if not can_roll_back_a_version_that_cannot_start():
            log.warning(
                "systemd is older than %d, so this agent takes no updates through apt",
                MINIMUM_SYSTEMD_FOR_APT_UPDATES,
            )
            return store, None
        return store, AptInstaller(store)
    return ReleaseLayout.from_environment(), None


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="tempestas-agent",
        epilog=f"{roll_back_update.COMMAND_NAME}: ask the upgrade unit for the agent "
        "a failing apt update replaced, as the packaged rollback unit does; "
        f"{join.COMMAND_NAME} <leader url>: exchange the join code on stdin for this machine's "
        "broker login, as the leader's join command does",
    )
    config_choice = parser.add_mutually_exclusive_group()
    config_choice.add_argument("--config", help="path to agent.toml, which must exist")
    config_choice.add_argument(
        "--config-if-present",
        help="path to agent.toml for a packaged install; while it is missing the agent starts bare",
    )
    parser.add_argument(
        "--saved-config",
        help="where the leader's settings are saved; read when agent.toml is missing",
    )
    parser.add_argument(
        "--simulated",
        action="store_true",
        help="fake sensor and GPIO; needs no hardware and touches no chip",
    )
    parser.add_argument("--log-level", default="INFO")
    parser.add_argument(
        "--lock-file",
        default=None,
        help="advisory lock path (default /run/tempestas/agent-<node>.lock)",
    )
    return parser.parse_args()


@dataclass(frozen=True)
class ConfigSource:
    path_to_load: str | None
    saved_settings_path: str | None

    @property
    def is_from_saved_settings(self) -> bool:
        return self.path_to_load is not None and self.path_to_load == self.saved_settings_path


def choose_config_source(arguments: argparse.Namespace) -> ConfigSource:
    """agent.toml wins, then the leader's saved settings, then a bare start."""
    if arguments.config is not None:
        return ConfigSource(arguments.config, None)
    hand_written_file = find_optional_config_file(arguments.config_if_present)
    if hand_written_file is not None:
        return ConfigSource(hand_written_file, None)
    saved_settings_file = find_optional_config_file(arguments.saved_config)
    if saved_settings_file is not None:
        log.info("starting from the leader's settings saved in %s", saved_settings_file)
        return ConfigSource(saved_settings_file, saved_settings_file)
    log.warning("no settings file: starting bare, with no sensor and no pin")
    return ConfigSource(None, arguments.saved_config)


def load_or_start_bare(config_source: ConfigSource) -> tuple[AgentConfig, str | None]:
    """Saved settings it cannot read, say a newer agent's before a rollback, start it bare."""
    try:
        return load(config_source.path_to_load), None
    # Whatever a damaged or newer file raises: the alternative is a node nobody can reach.
    except Exception as error:
        if not config_source.is_from_saved_settings:
            raise
        problem = f"could not read the saved settings, so it started bare: {error}"
    log.error(problem)
    return load(None), problem


@dataclass(frozen=True)
class StartedBackends:
    config: AgentConfig
    sensor: object
    gpio: object
    settings_problem: str | None = None


def start_backends(
    config: AgentConfig, config_source: ConfigSource, is_simulated: bool
) -> StartedBackends:
    """Saved settings that cannot run must not crash-loop a node the leader then cannot reach."""
    started = claim_lines_or_start_bare(config, config_source, is_simulated)
    return start_sensor_or_go_without(started, config_source)


def claim_lines_or_start_bare(
    config: AgentConfig, config_source: ConfigSource, is_simulated: bool
) -> StartedBackends:
    try:
        sensor, gpio = build_backends(config, is_simulated=is_simulated)
        return StartedBackends(config, sensor, gpio)
    # Whatever the chip or its library raises: the alternative is a node nobody can reach.
    except Exception as error:
        if not config_source.is_from_saved_settings:
            raise
        problem = f"could not claim the saved settings' lines, so it started bare: {error}"
    log.error(problem)
    bare_config = replace(
        config,
        sensor=SensorConfig(),
        gpio=GpioConfig(),
        deadman_s=DEFAULT_DEADMAN_S,
        config_revision=None,
        config_id=None,
    )
    sensor, gpio = build_backends(bare_config, is_simulated=is_simulated)
    return StartedBackends(bare_config, sensor, gpio, problem)


def start_sensor_or_go_without(
    started: StartedBackends, config_source: ConfigSource
) -> StartedBackends:
    try:
        # Started before describing: the serial and applied offset are only known once it has run.
        started.sensor.start()
        return started
    except Exception as error:
        if not config_source.is_from_saved_settings:
            raise
        problem = f"could not start the saved settings' sensor, so it reads none: {error}"
    log.error(problem)
    # The lines stay claimed and supervised; only the readings are lost.
    config = replace(started.config, sensor=SensorConfig(), config_revision=None, config_id=None)
    return StartedBackends(config, NoSensors(), started.gpio, started.settings_problem or problem)


def find_optional_config_file(path: str | None) -> str | None:
    """The settings file, or None only when it does not exist: an unreadable one is an error."""
    if path is None:
        return None
    try:
        os.stat(path)
    except FileNotFoundError:
        return None
    except OSError as error:
        raise ConfigError(f"cannot read the settings file {path}: {error}") from error
    return path


def configure_logging(level: str) -> None:
    logging.basicConfig(level=level.upper(), format=LOG_FORMAT)


def build_client(agent: Agent) -> mqtt.Client:
    config = agent.config
    client = mqtt.Client(
        mqtt.CallbackAPIVersion.VERSION2,
        client_id=f"tempestas-{config.node_id}",
        # A persistent session would replay queued commands to a relay on reconnect.
        clean_session=True,
    )
    if config.mqtt.username:
        client.username_pw_set(config.mqtt.username, config.mqtt.password or None)

    qos, retain = contract.QOS["status"]
    client.will_set(
        contract.build_status_topic(config.node_id),
        json.dumps(agent.build_status_payload("offline")),
        qos=qos,
        retain=retain,
    )
    return client


def build_subscriptions(node_id: str) -> list[tuple[str, int]]:
    return [
        (contract.build_gpio_set_topic(node_id), contract.QOS["gpioSet"][0]),
        (contract.build_heartbeat_topic(node_id), contract.QOS["heartbeat"][0]),
        (contract.build_update_topic(node_id), contract.QOS["update"][0]),
        (contract.build_node_config_topic(node_id), contract.QOS["nodeConfig"][0]),
        (contract.build_reboot_topic(node_id), contract.QOS["reboot"][0]),
        (contract.SERVER_STATUS_TOPIC, contract.QOS["serverStatus"][0]),
        (contract.HELLO_REQUEST_TOPIC, contract.QOS["helloRequest"][0]),
    ]


def wire(agent: Agent, client: mqtt.Client) -> None:
    config = agent.config
    handlers = {
        contract.build_heartbeat_topic(config.node_id): handle_heartbeat,
        contract.SERVER_STATUS_TOPIC: handle_server_status,
        contract.HELLO_REQUEST_TOPIC: handle_hello_request,
        contract.build_gpio_set_topic(config.node_id): handle_gpio_set,
        contract.build_update_topic(config.node_id): handle_update,
        contract.build_node_config_topic(config.node_id): handle_node_config,
        contract.build_reboot_topic(config.node_id): handle_reboot,
    }

    def on_connect(_client, _userdata, _flags, reason_code, _properties=None):
        if reason_code != CONNECT_ACCEPTED:
            log.error("connect refused: %s", reason_code)
            return
        log.info("connected to %s as %s", config.mqtt.url, config.node_id)
        agent.on_connected()
        announce(agent)
        client.subscribe(build_subscriptions(config.node_id))

    def on_message(_client, _userdata, message):
        handler = handlers.get(message.topic)
        if handler is None:
            return
        try:
            handler(agent, message)
        except Exception:
            # An exception here would kill paho's network thread.
            log.exception("could not handle a message on %s", message.topic)

    def on_disconnect(_client, _userdata, _flags, _reason_code, _properties=None):
        agent.on_disconnected()

    client.on_connect = on_connect
    client.on_disconnect = on_disconnect
    client.on_message = on_message


def announce(agent: Agent) -> None:
    node_id = agent.config.node_id
    agent.publish(
        "status", contract.build_status_topic(node_id), agent.build_status_payload("online")
    )
    agent.say_hello()
    # Retained, so a restarting controller would otherwise read the level from before our restart.
    agent.publish_gpio_state(agent.config.gpio.lines)
    agent.clear_removed_lines_state()
    agent.report_settled_update()


def handle_heartbeat(agent: Agent, message) -> None:
    agent.on_heartbeat(message.payload)


def handle_gpio_set(agent: Agent, message) -> None:
    result = agent.on_command(message.payload, is_retained=bool(message.retain))
    if result is None:
        return
    agent.publish("gpioResult", contract.build_gpio_result_topic(agent.config.node_id), result)
    agent.publish_gpio_state(line["pin"] for line in result["lines"])


def handle_update(agent: Agent, message) -> None:
    agent.on_update(message.payload, is_retained=bool(message.retain))


def handle_node_config(agent: Agent, message) -> None:
    agent.on_node_config(message.payload, is_retained=bool(message.retain))


def handle_reboot(agent: Agent, message) -> None:
    agent.on_reboot(message.payload, is_retained=bool(message.retain))


def handle_server_status(agent: Agent, message) -> None:
    agent.on_server_status(message.payload, is_retained=bool(message.retain))


def handle_hello_request(agent: Agent, message) -> None:
    agent.on_hello_request(message.payload, is_retained=bool(message.retain))


def start(agent: Agent, config: AgentConfig) -> None:
    log.info(
        "node=%s sensor=%s gpio=%s",
        config.node_id,
        agent.sensor.describe(),
        agent.gpio.describe(),
    )
    if not config.has_gpio:
        log.info("no GPIO lines configured: this agent cannot drive a pin at all")
    # Async, so a broker that is down at start is retried, not fatal.
    broker = config.mqtt
    agent.client.connect_async(broker.host, broker.port, keepalive=broker.keepalive_s)
    agent.client.loop_start()
    # paho drops its own reference once a callback raises.
    agent.network_thread = getattr(agent.client, "_thread", None)


def run_until_signalled(agent: Agent, config: AgentConfig) -> None:
    stop = StopRequest()
    signal.signal(signal.SIGINT, stop.request)
    signal.signal(signal.SIGTERM, stop.request)
    ping_interval_s = read_watchdog_ping_interval_s()

    while not stop.is_requested and not agent.restart_requested.is_set():
        require_network_loop_alive(agent.network_thread)
        publish_samples(agent)
        agent.check_deadman()
        agent.tend_update()
        agent.report_changed_board()
        wait_for_next_tick(agent, config.sensor.sample_interval_s, ping_interval_s, stop)


class NetworkLoopDied(RuntimeError):
    pass


def require_network_loop_alive(network_thread: threading.Thread | None) -> None:
    if has_died(network_thread):
        raise NetworkLoopDied("the MQTT network thread died, so this agent can no longer hear")


def has_died(thread: threading.Thread | None) -> bool:
    return thread is not None and not thread.is_alive()


class StopRequest:
    def __init__(self):
        self.is_requested = False

    def request(self, _signal_number=None, _frame=None) -> None:
        self.is_requested = True


def read_watchdog_ping_interval_s() -> float | None:
    if is_watchdog_for_another_process():
        return None
    try:
        timeout_microseconds = int(os.environ.get("WATCHDOG_USEC", ""))
    except ValueError:
        return None
    if timeout_microseconds <= 0:
        return None
    return timeout_microseconds / MICROSECONDS_PER_SECOND * WATCHDOG_PING_SHARE


def is_watchdog_for_another_process() -> bool:
    watchdog_pid = os.environ.get("WATCHDOG_PID")
    return bool(watchdog_pid) and watchdog_pid != str(os.getpid())


def wait_for_next_tick(
    agent: Agent, interval_s: float, ping_interval_s: float | None, stop: StopRequest
) -> None:
    deadline = time.monotonic() + interval_s
    next_ping_at = time.monotonic() if ping_interval_s is not None else math.inf
    while not agent.wake_main_loop.is_set() and not stop.is_requested:
        now = time.monotonic()
        if ping_interval_s is not None and now >= next_ping_at:
            sd_notify("WATCHDOG=1")
            next_ping_at = now + ping_interval_s
        remaining_s = deadline - now
        if remaining_s <= 0:
            return
        agent.wake_main_loop.wait(min(remaining_s, next_ping_at - now, STOP_CHECK_S))


def publish_samples(agent: Agent) -> None:
    node_id = agent.config.node_id
    for sensor_id, reading in agent.sensor.read_all():
        agent.publish(
            "sample",
            contract.build_sample_topic(node_id, sensor_id),
            agent.build_sample_payload(sensor_id, reading),
        )
    agent.publish_sensor_alarms()


def shut_down_without_raising(agent: Agent, lock: SingleInstance) -> None:
    # A requested restart must still exit 75, or it reads as a failed update.
    try:
        shut_down(agent, lock)
    except Exception:
        if not agent.restart_requested.is_set():
            raise
        log.exception("the agent did not shut down cleanly")


def shut_down(agent: Agent, lock: SingleInstance) -> None:
    sd_notify("STOPPING=1")
    agent.stop_updates()
    # MQTT suppresses the will on a graceful disconnect, so say it ourselves.
    agent.publish(
        "status",
        contract.build_status_topic(agent.config.node_id),
        agent.build_status_payload("offline"),
    )
    time.sleep(OFFLINE_FLUSH_S)
    agent.client.loop_stop()
    agent.client.disconnect()
    agent.sensor.stop()
    agent.gpio.close()
    lock.release()
    log.info("stopped")


if __name__ == "__main__":
    sys.exit(main())
