"""Hardware and time are passed in, so the tests run this exactly as the Pico does."""

import json

import contract
from agent_version import AGENT_NAME, read_agent_version
from command_guard import judge_command, parse_json_object
from iso_time import format_iso, is_clock_set

MILLISECONDS_PER_SECOND = 1000
ONLINE_STATE = "online"
OFFLINE_STATE = "offline"
NOT_MEASURED = "NOT_MEASURED"
CRITICAL_SEVERITY = "critical"
INFO_SEVERITY = "info"
PROBE_KIND = "ds18b20"
TEMPERATURE_METRIC = "temperature"
TEMPERATURE_DECIMAL_PLACES = 2
KNOWN_LEVELS = (0, 1)


def read_environment_name(settings):
    # An update never replaces settings.py, so a board set up before environments has no ENVIRONMENT.
    return getattr(settings, "ENVIRONMENT", contract.PRODUCTION_ENVIRONMENT)


class NodeAgent:
    def __init__(
        self,
        settings,
        publisher,
        relay_lines,
        probes,
        clock,
        log,
        boot_id,
        updates,
        is_wired_to_a_world=False,
    ):
        self.settings = settings
        self.publisher = publisher
        self.relay_lines = relay_lines
        self.probes = probes
        self.clock = clock
        self.log = log
        self.boot_id = boot_id
        self.node_id = settings.NODE_ID
        self.environment = read_environment_name(settings)
        self.is_virtual_environment = contract.is_virtual_environment(self.environment)
        # Real pins only in production and a world's only outside it, so a misnamed board drives nothing.
        self.is_wired_for_its_environment = self.is_virtual_environment == is_wired_to_a_world
        self.agent_version = read_agent_version()
        self.sequence_number = 0
        self.bound_controller = None
        self.last_heartbeat_ticks = None
        self.is_deadman_tripped = False
        self.has_unpublished_states = False
        self.updates = updates
        updates.report_to(self)

    def announce(self):
        self.send(
            "status", contract.build_status_topic(self.node_id), self.build_status_payload(ONLINE_STATE)
        )
        self.send_hello()
        self.publish_gpio_states(self.relay_lines.lines)

    def send_hello(self):
        self.send("hello", contract.build_hello_topic(self.node_id), self.build_hello_payload())
        self.updates.note_hello_sent(self.agent_version)

    def list_subscriptions(self):
        node_id = self.node_id
        return [
            (contract.build_gpio_set_topic(node_id), read_quality_of_service("gpioSet")),
            (contract.build_heartbeat_topic(node_id), read_quality_of_service("heartbeat")),
            (contract.build_update_topic(node_id), read_quality_of_service("update")),
            (contract.SERVER_STATUS_TOPIC, read_quality_of_service("serverStatus")),
            (contract.HELLO_REQUEST_TOPIC, read_quality_of_service("helloRequest")),
        ]

    def on_message(self, topic, payload, is_retained):
        node_id = self.node_id
        if topic == contract.build_heartbeat_topic(node_id):
            self.on_heartbeat(payload)
        elif topic == contract.SERVER_STATUS_TOPIC:
            self.on_server_status(payload, is_retained)
        elif topic == contract.HELLO_REQUEST_TOPIC:
            self.on_hello_request(payload, is_retained)
        elif topic == contract.build_gpio_set_topic(node_id):
            self.on_command(payload, is_retained)
        elif topic == contract.build_update_topic(node_id):
            self.updates.on_command(payload, is_retained, self.bound_controller, self.read_set_clock())

    def on_command(self, payload, is_retained):
        verdict = judge_command(payload, is_retained, self.bound_controller, self.read_set_clock())
        if not verdict.is_accepted:
            self.report_refusal(verdict)
            return
        command = json.loads(payload)
        line_results = [self.answer_line(line) for line in command["lines"]]
        self.send(
            "gpioResult",
            contract.build_gpio_result_topic(self.node_id),
            self.build_result_payload(command["id"], line_results),
        )
        self.publish_gpio_states(self.select_managed_pins(line_results))

    def select_managed_pins(self, line_results):
        return [
            line_result["pin"] for line_result in line_results if line_result["pin"] in self.relay_lines.lines
        ]

    def answer_line(self, line):
        if self.is_wired_for_its_environment:
            return self.apply_line(line)
        reason = self.describe_wiring_refusal()
        self.log("refused pin %d: %s" % (line["pin"], reason))
        return {
            "pin": line["pin"],
            "requested": line["level"],
            "readback": None,
            "ok": False,
            "error": reason,
        }

    def describe_wiring_refusal(self):
        if self.is_virtual_environment:
            return "this board is in the virtual environment %r, and its pins are real" % self.environment
        return "this board is wired to a simulated world, and production drives only real pins"

    def apply_line(self, line):
        pin = line["pin"]
        requested = line["level"]
        try:
            self.relay_lines.write(pin, requested)
            readback = self.relay_lines.read_level(pin)
        except Exception as error:
            self.log("pin %d could not be driven: %s" % (pin, error))
            return {"pin": pin, "requested": requested, "readback": None, "ok": False, "error": str(error)}
        return {"pin": pin, "requested": requested, "readback": readback, "ok": readback == requested}

    def report_refusal(self, verdict):
        if verdict.alarm_code is None:
            self.log("ignored a command: %s" % verdict.reason)
            return
        self.log("refused a command: %s" % verdict.reason)
        self.publish_alarm(verdict.alarm_code, CRITICAL_SEVERITY, verdict.reason)

    def on_heartbeat(self, payload):
        heartbeat = parse_json_object(payload)
        if heartbeat is None:
            return
        controller = heartbeat.get("controller")
        if isinstance(controller, str) and controller != self.bound_controller:
            self.log("bound to controller %s (epoch %s)" % (controller, heartbeat.get("epoch")))
            self.bound_controller = controller
        self.last_heartbeat_ticks = self.clock.ticks()
        if self.is_deadman_tripped:
            self.is_deadman_tripped = False
            self.publish_alarm(contract.AlarmCode.DEADMAN_CLEARED, INFO_SEVERITY, "heartbeats resumed")
        if self.updates.note_heartbeat(heartbeat):
            self.log("the server has not taken this release's hello - saying hello again")
            self.send_hello()

    def on_server_status(self, payload, is_retained):
        server_status = parse_json_object(payload)
        self.updates.on_server_status(is_server_online(server_status))
        if is_server_back_online(server_status, is_retained):
            self.log("the server came back online - saying hello again")
            self.send_hello()
        elif is_server_offline(server_status):
            # A deploy restarts the server too; the dead-man decides whether it is really gone.
            self.log(
                "the server reported itself offline - holding the lines for the dead-man (%ds)"
                % self.settings.DEADMAN_SECONDS
            )

    def on_hello_request(self, payload, is_retained):
        # A retained request is the broker's replay on our connect, already answered by announce.
        if is_retained or not payload:
            return
        self.log("a server asked for a hello - saying hello again")
        self.send_hello()

    def tend_update(self, is_connected):
        self.updates.tend(is_connected)

    def send_update_status(self, command_id, state, reason=None):
        payload = self.build_envelope("updateStatus")
        payload["id"] = command_id
        payload["state"] = state
        if reason is not None:
            payload["reason"] = reason
        return self.send("updateStatus", contract.build_update_status_topic(self.node_id), payload)

    def check_deadman(self):
        if self.last_heartbeat_ticks is None or self.is_deadman_tripped:
            return False
        if not self.is_heartbeat_overdue():
            return False
        self.is_deadman_tripped = True
        self.log("no heartbeat for %ds - entering failsafe" % self.settings.DEADMAN_SECONDS)
        self.enter_failsafe(
            contract.AlarmCode.DEADMAN_TRIPPED,
            "no controller heartbeat for %ds" % self.settings.DEADMAN_SECONDS,
        )
        return True

    def is_heartbeat_overdue(self):
        silent_milliseconds = self.clock.elapsed_since(self.last_heartbeat_ticks)
        return silent_milliseconds >= self.settings.DEADMAN_SECONDS * MILLISECONDS_PER_SECOND

    def enter_failsafe(self, alarm_code, message):
        # Hardware first, then retained state, then the alarm, so whoever reacts sees the real lines.
        self.relay_lines.failsafe()
        self.publish_gpio_states(self.relay_lines.lines)
        self.publish_alarm(alarm_code, CRITICAL_SEVERITY, message)

    def publish_readings(self):
        if not self.is_wired_for_its_environment:
            return
        for reading in self.probes.read_all():
            topic = contract.build_sample_topic(self.node_id, reading.sensor_id)
            self.send("sample", topic, self.build_sample_payload(reading))

    def publish_gpio_states(self, pins):
        if self.read_set_clock() is None:
            # A retained state dated 1970 would lose to the server's own row when it is replayed.
            self.has_unpublished_states = True
            return
        for pin in pins:
            self.send(
                "gpioState",
                contract.build_gpio_state_topic(self.node_id, pin),
                self.build_gpio_state_payload(pin),
            )

    def on_clock_set(self):
        if not self.has_unpublished_states:
            return
        self.has_unpublished_states = False
        self.publish_gpio_states(self.relay_lines.lines)

    def publish_alarm(self, alarm_code, severity, message):
        self.send(
            "alarm",
            contract.build_alarm_topic(self.node_id),
            self.build_alarm_payload(alarm_code, severity, message),
        )

    def send(self, message_name, topic, payload):
        quality_of_service, is_retained = contract.QOS[message_name]
        should_hold_while_offline = message_name in contract.HELD_WHILE_OFFLINE
        return self.publisher.publish(
            topic, json.dumps(payload), is_retained, quality_of_service, should_hold_while_offline
        )

    def describe_capabilities(self):
        sample_interval_milliseconds = int(self.settings.SAMPLE_INTERVAL_SECONDS * MILLISECONDS_PER_SECOND)
        return {
            "contractVersion": contract.SUPPORTED_MAJOR,
            "contractMinor": contract.MQTT_CONTRACT_MINOR,
            "sensors": [
                {
                    "sensorId": sensor_id,
                    "kind": PROBE_KIND,
                    "metrics": [TEMPERATURE_METRIC],
                    "sampleIntervalMs": sample_interval_milliseconds,
                }
                for sensor_id in self.probes.sensor_ids()
            ],
            "gpio": {"pins": list(self.relay_lines.lines), "supportsReadback": True},
            "hasRtc": False,
        }

    def build_envelope(self, schema_name):
        return {"schema": contract.SCHEMAS[schema_name], "node": self.node_id, "ts": self.now_iso()}

    def build_hello_payload(self):
        payload = self.build_envelope("hello")
        payload["kind"] = self.settings.NODE_KIND
        payload["agentName"] = AGENT_NAME
        payload["agentVersion"] = self.agent_version
        payload["bootId"] = self.boot_id
        payload["capabilities"] = self.describe_capabilities()
        payload["environment"] = self.environment
        return payload

    def build_status_payload(self, state):
        payload = self.build_envelope("status")
        payload["state"] = state
        return payload

    def build_sample_payload(self, reading):
        self.sequence_number += 1
        payload = self.build_envelope("sample")
        payload["seq"] = self.sequence_number
        payload["sensor"] = reading.sensor_id
        payload["measurements"] = {
            "co2Ppm": build_unmeasured_metric("ppm"),
            "tempC": build_temperature_metric(reading),
            "humidityPct": build_unmeasured_metric("%"),
        }
        is_measuring = not reading.is_refused
        payload["sensorStatus"] = {
            "ok": is_measuring,
            "consecutiveFailures": 0,
            "lastSuccessTs": self.now_iso() if is_measuring else None,
        }
        return payload

    def build_gpio_state_payload(self, pin):
        level = self.relay_lines.read_level(pin)
        payload = self.build_envelope("gpioState")
        payload["pin"] = pin
        payload["level"] = level
        payload["known"] = level in KNOWN_LEVELS
        return payload

    def build_result_payload(self, command_id, line_results):
        payload = self.build_envelope("gpioResult")
        payload["id"] = command_id
        payload["ok"] = all(line_result["ok"] for line_result in line_results)
        payload["lines"] = line_results
        return payload

    def build_alarm_payload(self, alarm_code, severity, message):
        payload = self.build_envelope("alarm")
        payload["code"] = alarm_code
        payload["severity"] = severity
        payload["message"] = message
        return payload

    def now_iso(self):
        return format_iso(self.clock.epoch_seconds())

    def read_set_clock(self):
        epoch_seconds = self.clock.epoch_seconds()
        return epoch_seconds if is_clock_set(epoch_seconds) else None


def read_quality_of_service(message_name):
    quality_of_service, _is_retained = contract.QOS[message_name]
    return quality_of_service


def is_server_back_online(server_status, is_retained):
    # A retained online is the replay on our own connect, which announce has already answered.
    return not is_retained and server_status is not None and server_status.get("state") == ONLINE_STATE


def is_server_online(server_status):
    return server_status is not None and server_status.get("state") == ONLINE_STATE


def is_server_offline(server_status):
    return server_status is not None and server_status.get("state") == OFFLINE_STATE


def build_unmeasured_metric(unit):
    return {"value": None, "valid": False, "unit": unit, "reason": NOT_MEASURED}


def build_temperature_metric(reading):
    if reading.is_refused:
        return {"value": None, "valid": False, "unit": "C", "reason": reading.refusal_reason}
    return {
        "value": round(reading.temperature_celsius, TEMPERATURE_DECIMAL_PLACES),
        "valid": True,
        "unit": "C",
    }
