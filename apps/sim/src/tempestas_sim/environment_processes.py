"""Stopping, killing and restarting a virtual environment's own agents and broker, and nothing else.

Every process acted on is one named in the environment's run/<name>/pids, or a child of one, whose
command line names that run directory, so no event can reach another environment or a real host.
"""

from __future__ import annotations

import os
import signal
import socket
import subprocess
import time
from pathlib import Path

from .scenario import HOW_CLEAN, HOW_LAST_WILL, ScenarioError

PIDS_FILE = "pids"
AGENTS_DIR = "agents"
NODE_LIST_FILE = f"{AGENTS_DIR}/nodes"
BROKER_PROCESS = "mosquitto"
BROKER_CONFIG = "mosquitto.conf"
BROKER_LOG = "mosquitto.log"
AGENT_PROCESS_PREFIX = "agent-"
MICROPYTHON_KIND_LINE = 'kind = "pico"'
# A killed agent's socket closes without a DISCONNECT, which is what makes the broker send its will.
SIGNAL_BY_HOW = {HOW_CLEAN: signal.SIGTERM, HOW_LAST_WILL: signal.SIGKILL}
# The agent waits a moment to flush its offline status, and the broker writes its retained store.
EXIT_TIMEOUT_SECONDS = 20.0
START_TIMEOUT_SECONDS = 10.0
LISTEN_TIMEOUT_SECONDS = 30.0
WAIT_POLL_SECONDS = 0.2


class ProcessRefused(ScenarioError):
    pass


class EnvironmentProcesses:
    def __init__(
        self,
        run_dir: Path,
        start_agent: Path,
        broker_port: int,
    ) -> None:
        self.run_dir = run_dir.resolve()
        self.start_agent_script = start_agent
        self.broker_port = broker_port

    @property
    def environment(self) -> str:
        return self.run_dir.name

    def list_node_ids(self) -> list[str]:
        return (self.run_dir / NODE_LIST_FILE).read_text().split()

    def stop_node(self, node: str, how: str) -> int:
        self.refuse_unless_linux_agent(node)
        agent = self.find_deepest_own_process(f"{AGENT_PROCESS_PREFIX}{node}")
        os.kill(agent, SIGNAL_BY_HOW[how])
        self.wait_for_exit(agent, f"the {node} agent")
        return agent

    def start_node(self, node: str) -> int:
        self.refuse_unless_linux_agent(node)
        name = f"{AGENT_PROCESS_PREFIX}{node}"
        if self.find_running_pid(name) is not None:
            raise ProcessRefused(f"{node}'s agent is still running in {self.environment}")
        log = self.run_dir / f"{name}.log"
        command = [str(self.start_agent_script), "--name", self.environment, node]
        started = self.start_and_record(name, command, log)
        self.wait_until_own(started, f"{node}'s agent", log)
        return started

    def restart_broker(self) -> int:
        broker = self.find_own_process(BROKER_PROCESS)
        os.kill(broker, signal.SIGTERM)
        self.wait_for_exit(broker, "the broker")
        command = [BROKER_PROCESS, "-c", str(self.run_dir / BROKER_CONFIG)]
        restarted = self.start_and_record(BROKER_PROCESS, command, self.run_dir / BROKER_LOG)
        self.wait_for_broker_to_listen()
        return restarted

    def refuse_unless_linux_agent(self, node: str) -> None:
        config = self.run_dir / AGENTS_DIR / f"{AGENT_PROCESS_PREFIX}{node}.toml"
        if not config.exists():
            raise ProcessRefused(f"{self.environment} runs no agent for {node}")
        if MICROPYTHON_KIND_LINE in config.read_text().splitlines():
            raise ProcessRefused(
                f"{node} is a MicroPython board, and node events act on Linux agents only for now"
            )

    def read_pids(self) -> dict[str, int]:
        """The last pid recorded under each name, in case a line was ever written twice."""
        pids_file = self.run_dir / PIDS_FILE
        if not pids_file.exists():
            raise ProcessRefused(f"{pids_file} does not exist, so {self.environment} is not up")
        pids: dict[str, int] = {}
        for line in pids_file.read_text().splitlines():
            name, _space, pid = line.partition(" ")
            if pid.strip().isdigit():
                pids[name] = int(pid)
        return pids

    def find_running_pid(self, name: str) -> int | None:
        pid = self.read_pids().get(name)
        if pid is None or not is_running(pid) or not self.is_own(pid):
            return None
        return pid

    def find_own_process(self, name: str) -> int:
        pid = self.read_pids().get(name)
        if pid is None:
            raise ProcessRefused(f"{self.environment} recorded no process named {name}")
        if not is_running(pid):
            raise ProcessRefused(f"{name} ({pid}) in {self.environment} is not running")
        if not self.is_own(pid):
            raise ProcessRefused(
                f"process {pid} recorded as {name} does not name {self.run_dir}, so it is not"
                f" {self.environment}'s to touch"
            )
        return pid

    def find_deepest_own_process(self, name: str) -> int:
        """The agent itself, under the recorded `uv run`, so a kill reaches the right process."""
        process = self.find_own_process(name)
        while own_children := [child for child in list_children(process) if self.is_own(child)]:
            process = own_children[0]
        return process

    def is_own(self, pid: int) -> bool:
        return f"{self.run_dir}/" in read_command_line(pid)

    def start_and_record(self, name: str, command: list[str], log: Path) -> int:
        with log.open("a") as log_file:
            process = subprocess.Popen(
                command,
                stdout=log_file,
                stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL,
                start_new_session=True,
            )
        self.record_pid(name, process.pid)
        return process.pid

    def record_pid(self, name: str, pid: int) -> None:
        """One line per name: down.sh names what it stops by it, and a dead one may be reused."""
        pids_file = self.run_dir / PIDS_FILE
        other_lines = [
            line for line in pids_file.read_text().splitlines() if line.partition(" ")[0] != name
        ]
        pids_file.write_text("".join(f"{line}\n" for line in [*other_lines, f"{name} {pid}"]))

    def wait_until_own(self, pid: int, description: str, log: Path) -> None:
        """Until the start script reaches its exec, the recorded process names no run directory."""
        deadline = time.monotonic() + START_TIMEOUT_SECONDS
        while not self.is_own(pid):
            if not is_running(pid):
                raise ProcessRefused(
                    f"{description} ({pid}) exited before it was running; see {log}"
                )
            if time.monotonic() > deadline:
                raise ProcessRefused(f"{description} ({pid}) did not start in time; see {log}")
            time.sleep(WAIT_POLL_SECONDS)

    def wait_for_exit(self, pid: int, description: str) -> None:
        deadline = time.monotonic() + EXIT_TIMEOUT_SECONDS
        while is_running(pid):
            if time.monotonic() > deadline:
                raise ProcessRefused(f"{description} ({pid}) did not exit")
            time.sleep(WAIT_POLL_SECONDS)

    def wait_for_broker_to_listen(self) -> None:
        deadline = time.monotonic() + LISTEN_TIMEOUT_SECONDS
        while not is_listening(self.broker_port):
            if time.monotonic() > deadline:
                raise ProcessRefused(
                    f"the broker did not listen on {self.broker_port} again;"
                    f" see {self.run_dir / BROKER_LOG}"
                )
            time.sleep(WAIT_POLL_SECONDS)


def is_running(pid: int) -> bool:
    stat = Path(f"/proc/{pid}/stat")
    try:
        # A zombie has exited; only its parent has not collected it yet.
        return stat.read_text().rsplit(")", 1)[1].split()[0] != "Z"
    except (FileNotFoundError, IndexError, ProcessLookupError):
        return False


def read_command_line(pid: int) -> str:
    try:
        return Path(f"/proc/{pid}/cmdline").read_bytes().replace(b"\0", b" ").decode()
    except (FileNotFoundError, ProcessLookupError):
        return ""


def list_children(pid: int) -> list[int]:
    """Across every thread: `uv run` spawns the agent from a worker thread, not its main one."""
    children = []
    for task in Path(f"/proc/{pid}/task").glob("*"):
        try:
            children.extend(int(child) for child in (task / "children").read_text().split())
        except (FileNotFoundError, ProcessLookupError):
            continue
    return children


def is_listening(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(1.0)
        return probe.connect_ex(("127.0.0.1", port)) == 0
