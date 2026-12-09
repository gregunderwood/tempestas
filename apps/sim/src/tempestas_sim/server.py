"""A standard-library HTTP shell over the world, so separate agent processes share one air."""

from __future__ import annotations

import json
import threading
from collections.abc import Callable
from dataclasses import asdict
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import ParseResult, parse_qs, urlparse
from zoneinfo import ZoneInfo

from .clock import SimClock
from .replay import RecordedReading, Replay
from .sensor_faults import SensorFaults, select_positions
from .world import World

LOCAL_TZ = ZoneInfo("America/Vancouver")

# A laptop that slept for hours should not integrate them all in one call.
MAX_ADVANCE_MINUTES = 240.0

NOT_FOUND = {"error": "not found"}
RECORDED_READINGS = "recorded"
SIMULATED_READINGS = "simulated"


class Simulation:
    """World plus clock, advanced lazily and under one lock."""

    def __init__(self, world: World, clock: SimClock, replay: Replay | None = None) -> None:
        self.world = world
        self.clock = clock
        # A replay still switches relays in the world; only the sensors read the recording.
        self.replay = replay
        self.sensor_faults = SensorFaults()
        self._lock = threading.Lock()
        self._last_advanced_at: datetime = clock.now()

    def _advance_locked(self) -> None:
        now = self.clock.now()
        minutes = (now - self._last_advanced_at).total_seconds() / 60.0
        if minutes <= 0:
            return
        minutes = min(minutes, MAX_ADVANCE_MINUTES)
        self.world.step(minutes, self.clock.minute_of_day(LOCAL_TZ))
        self._last_advanced_at = now

    def read_position(self, position: str) -> dict:
        with self._lock:
            self._advance_locked()
            return {
                "position": position,
                **self._read_locked(position),
                "sim_time": self.clock.now().isoformat(),
            }

    def _read_locked(self, position: str) -> dict:
        return self.sensor_faults.apply(position, self._read_unbroken_locked(position))

    def _read_unbroken_locked(self, position: str) -> dict:
        if self.replay is None:
            return asdict(self.world.read(position))
        return describe_recorded_reading(self.replay.read(position, self.clock.now()))

    def set_conditions(self, payload: dict) -> dict:
        with self._lock:
            self._advance_locked()
            self.world.set_conditions(
                co2_ppm=read_optional_number(payload, "co2_ppm"),
                temp_c=read_optional_number(payload, "temp_c"),
                heated_zone_temps_c={
                    zone: float(temp_c)
                    for zone, temp_c in (payload.get("heated_zones") or {}).items()
                },
            )
            return {"applied": payload}

    def set_weather(self, payload: dict) -> dict:
        with self._lock:
            self._advance_locked()
            self.world.set_outdoor_temp(read_optional_number(payload, "outdoor_c"))
            return {"outdoor_c": self.world.outdoor_override_c}

    def set_sensor_fault(self, payload: dict) -> dict:
        with self._lock:
            self._advance_locked()
            positions = select_positions(str(payload["sensors"]), self.world.describe_positions())
            fault = payload.get("fault")
            if fault is None:
                self.sensor_faults.repair_sensors(positions)
            else:
                self.sensor_faults.break_sensors(positions, str(fault))
            return {"positions": positions, "fault": fault}

    def set_relay_fault(self, payload: dict) -> dict:
        with self._lock:
            self._advance_locked()
            zone, role = str(payload["zone"]), str(payload["role"])
            is_stuck = bool(payload["is_stuck"])
            lines = (
                self.world.stick_lines(zone, role)
                if is_stuck
                else self.world.free_lines(zone, role)
            )
            return {"lines": [describe_line(line) for line in lines], "is_stuck": is_stuck}

    def set_load_fault(self, payload: dict) -> dict:
        with self._lock:
            self._advance_locked()
            zone, role = str(payload["zone"]), str(payload["role"])
            is_failed = bool(payload["is_failed"])
            lines = (
                self.world.fail_loads(zone, role)
                if is_failed
                else self.world.restore_loads(zone, role)
            )
            return {"lines": [describe_line(line) for line in lines], "is_failed": is_failed}

    def set_level(self, node_id: str, pin: int, level: int) -> dict:
        with self._lock:
            self._advance_locked()
            self.world.set_level(node_id, pin, level)
            return {"node_id": node_id, "pin": pin, "level": level}

    def take_snapshot(self) -> dict:
        with self._lock:
            self._advance_locked()
            world = self.world
            return {
                "sim_time": self.clock.now().isoformat(),
                "sim_time_local": self.clock.now().astimezone(LOCAL_TZ).isoformat(),
                "speed": self.clock.speed,
                "readings": RECORDED_READINGS if self.replay else SIMULATED_READINGS,
                **self._describe_replay(),
                "air": {
                    "co2_ppm": round(world.air.co2_ppm, 1),
                    "temp_c": round(world.air.temp_c, 2),
                    "vapour_hpa": round(world.air.vapour_hpa, 2),
                },
                "outdoor_c": round(
                    world.calculate_outdoor_temp_c(self.clock.minute_of_day(LOCAL_TZ)), 2
                ),
                "outdoor_override_c": world.outdoor_override_c,
                "in_flight_ppm": round(world.in_flight_ppm, 1),
                "lines": [
                    {
                        "node_id": fixture.node_id,
                        "pin": fixture.pin,
                        "role": fixture.role,
                        "on_level": fixture.on_level,
                        "zone": fixture.zone,
                        "contact": fixture.contact,
                        "level": world.levels[key],
                        "running": world.is_line_running(key),
                        "is_stuck": key in world.stuck_running,
                        "is_load_failed": key in world.failed_loads,
                    }
                    for key, fixture in sorted(world.fixtures.items())
                ],
                "sites": {position: self._read_locked(position) for position in world.model.sites},
                "heated_zones": {
                    name: round(temp_c, 2) for name, temp_c in world.heated_zone_temps_c.items()
                },
                "probes": {position: self._read_locked(position) for position in world.probes},
                "sensor_faults": dict(self.sensor_faults.faults_by_position),
            }

    def _describe_replay(self) -> dict:
        if self.replay is None:
            return {}
        night = self.replay.night
        return {
            "replayed_night": {
                "start": night.start.isoformat(),
                "end": night.end.isoformat(),
                "coldest_c": night.coldest_c,
                "coldest_position": night.coldest_position,
            }
        }

    def describe_clock(self) -> dict:
        return {"sim_time": self.clock.now().isoformat(), "speed": self.clock.speed}


def describe_line(line: tuple[str, int]) -> str:
    node_id, pin = line
    return f"{node_id}:{pin}"


def describe_recorded_reading(reading: RecordedReading | None) -> dict:
    if reading is None:
        return {"is_gap": True}
    return {
        "temperature_c": reading.temperature_c,
        "humidity_pct": reading.humidity_pct,
        "co2_ppm": reading.co2_ppm,
        "recorded_at": reading.recorded_at.isoformat(),
    }


def read_optional_number(payload: dict, field: str) -> float | None:
    return float(payload[field]) if payload.get(field) is not None else None


def build_request_handler(simulation: Simulation) -> type[BaseHTTPRequestHandler]:
    class SimulationRequestHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args) -> None:
            return

        def _send(self, status: int, body: dict) -> None:
            encoded = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def do_GET(self) -> None:  # noqa: N802
            url = urlparse(self.path)
            routes: dict[str, Callable[[ParseResult], None]] = {
                "/health": self._get_health,
                "/world": self._get_world,
                "/sensor": self._get_sensor,
                "/clock": self._get_clock,
            }
            try:
                route = routes.get(url.path)
                if route is None:
                    return self._send(404, NOT_FOUND)
                return route(url)
            except Exception as error:  # noqa: BLE001
                return self._send(500, {"error": str(error)})

        def _get_health(self, _url: ParseResult) -> None:
            self._send(200, {"ok": True})

        def _get_world(self, _url: ParseResult) -> None:
            self._send(200, simulation.take_snapshot())

        def _get_clock(self, _url: ParseResult) -> None:
            self._send(200, simulation.describe_clock())

        def _get_sensor(self, url: ParseResult) -> None:
            query = parse_qs(url.query)
            position = (query.get("position") or [""])[0]
            if not simulation.world.knows_position(position):
                return self._send(404, {"error": f"no position {position!r}"})
            self._send(200, simulation.read_position(position))

        def do_POST(self) -> None:  # noqa: N802
            url = urlparse(self.path)
            length = int(self.headers.get("Content-Length") or 0)
            try:
                payload = json.loads(self.rfile.read(length) or b"{}")
            except ValueError:
                return self._send(400, {"error": "body must be JSON"})
            routes: dict[str, Callable[[dict], None]] = {
                "/relay": self._post_relay,
                "/clock": self._post_clock,
                "/conditions": self._post_conditions,
                "/weather": self._post_weather,
                "/faults/sensor": self._post_sensor_fault,
                "/faults/relay": self._post_relay_fault,
                "/faults/load": self._post_load_fault,
            }
            try:
                route = routes.get(url.path)
                if route is None:
                    return self._send(404, NOT_FOUND)
                return route(payload)
            except KeyError as error:
                return self._send(400, {"error": f"missing field {error}"})
            except (ValueError, TypeError) as error:
                return self._send(400, {"error": str(error)})
            except Exception as error:  # noqa: BLE001
                return self._send(500, {"error": str(error)})

        def _post_relay(self, payload: dict) -> None:
            applied_level = simulation.set_level(
                str(payload["node_id"]), int(payload["pin"]), int(payload["level"])
            )
            self._send(200, applied_level)

        def _post_clock(self, payload: dict) -> None:
            simulation.clock.adjust(
                speed=read_optional_number(payload, "speed"),
                jump_minutes=read_optional_number(payload, "jump_minutes"),
            )
            self._send(200, simulation.describe_clock())

        def _post_conditions(self, payload: dict) -> None:
            self._send(200, simulation.set_conditions(payload))

        def _post_weather(self, payload: dict) -> None:
            self._send(200, simulation.set_weather(payload))

        def _post_sensor_fault(self, payload: dict) -> None:
            self._send(200, simulation.set_sensor_fault(payload))

        def _post_relay_fault(self, payload: dict) -> None:
            self._send(200, simulation.set_relay_fault(payload))

        def _post_load_fault(self, payload: dict) -> None:
            self._send(200, simulation.set_load_fault(payload))

    return SimulationRequestHandler


def create_server(simulation: Simulation, host: str, port: int) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), build_request_handler(simulation))
