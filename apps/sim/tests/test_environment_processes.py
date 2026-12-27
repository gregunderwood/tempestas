"""Node and broker events stop, kill and restart only the environment's own processes."""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import textwrap
import time
from collections.abc import Iterator
from pathlib import Path

import pytest

from tempestas_sim import environment_processes
from tempestas_sim.environment_processes import (
    EnvironmentProcesses,
    ProcessRefused,
    is_listening,
    is_running,
    read_command_line,
)
from tempestas_sim.scenario import HOW_CLEAN, HOW_LAST_WILL

NODE = "north-pi"
WAIT_SECONDS = 10.0
# Stands in for an agent: says how it was stopped, so a kill and a clean stop can be told apart.
AGENT_SCRIPT = textwrap.dedent(
    """
    import signal, sys, time
    def stop(_signal, _frame):
        open(sys.argv[1], "w").write("stopped cleanly")
        sys.exit(0)
    signal.signal(signal.SIGTERM, stop)
    open(sys.argv[1] + ".ready", "w").close()
    time.sleep(120)
    """
)
# Stands in for `uv run`: the recorded process, starting the agent from a worker thread as uv does.
LAUNCHER_SCRIPT = textwrap.dedent(
    """
    import subprocess, sys, threading
    command = [sys.executable, "-c", sys.argv[1], sys.argv[2]]
    worker = threading.Thread(target=subprocess.run, args=(command,))
    worker.start()
    worker.join()
    """
)


@pytest.fixture
def run_dir(tmp_path: Path) -> Path:
    run = tmp_path / "s-test"
    (run / "agents").mkdir(parents=True)
    (run / "agents" / f"agent-{NODE}.toml").write_text('kind = "pi"\n')
    (run / "agents" / "nodes").write_text(f"{NODE}\nsouth-pi\n")
    (run / "pids").write_text("")
    return run


@pytest.fixture
def started() -> Iterator[list[subprocess.Popen]]:
    processes: list[subprocess.Popen] = []
    yield processes
    for process in processes:
        process.kill()
        process.wait()


def start_agent_under_launcher(run_dir: Path, started: list[subprocess.Popen]) -> int:
    launcher = subprocess.Popen(
        [sys.executable, "-c", LAUNCHER_SCRIPT, AGENT_SCRIPT, str(run_dir / "how-it-stopped")]
    )
    started.append(launcher)
    record(run_dir, f"agent-{NODE}", launcher.pid)
    wait_until((run_dir / "how-it-stopped.ready").exists)
    return launcher.pid


def record(run_dir: Path, name: str, pid: int) -> None:
    with (run_dir / "pids").open("a") as pids:
        pids.write(f"{name} {pid}\n")


def read_children(pid: int) -> list[int]:
    return [
        int(child)
        for task in Path(f"/proc/{pid}/task").iterdir()
        for child in (task / "children").read_text().split()
    ]


def wait_until(condition) -> None:
    deadline = time.monotonic() + WAIT_SECONDS
    while not condition():
        assert time.monotonic() < deadline, "timed out"
        time.sleep(0.05)


def processes_for(run_dir: Path, broker_port: int = 1) -> EnvironmentProcesses:
    return EnvironmentProcesses(run_dir, start_script_of(run_dir), broker_port)


def start_script_of(run_dir: Path) -> Path:
    """Outside the run directory, as the real one is, so its own command line does not name it."""
    return run_dir.parent / "start-agent"


def test_a_clean_stop_asks_the_agent_itself_to_stop(
    run_dir: Path, started: list[subprocess.Popen]
) -> None:
    launcher = start_agent_under_launcher(run_dir, started)
    [agent] = read_children(launcher)

    stopped = processes_for(run_dir).stop_node(NODE, HOW_CLEAN)

    assert stopped == agent, "the agent under `uv run`, not the launcher, is the one to stop"
    assert (run_dir / "how-it-stopped").read_text() == "stopped cleanly"


def test_a_last_will_stop_kills_the_agent_so_it_says_nothing(
    run_dir: Path, started: list[subprocess.Popen]
) -> None:
    launcher = start_agent_under_launcher(run_dir, started)
    [agent] = read_children(launcher)

    processes_for(run_dir).stop_node(NODE, HOW_LAST_WILL)

    assert not is_running(agent)
    assert not (run_dir / "how-it-stopped").exists()


def test_a_process_that_does_not_name_the_run_directory_is_never_touched(
    run_dir: Path, tmp_path: Path, started: list[subprocess.Popen]
) -> None:
    other_environment = tmp_path / "s-other"
    stranger = subprocess.Popen(
        [sys.executable, "-c", AGENT_SCRIPT, str(other_environment / "how-it-stopped")]
    )
    started.append(stranger)
    record(run_dir, f"agent-{NODE}", stranger.pid)

    with pytest.raises(ProcessRefused, match="not s-test's to touch"):
        processes_for(run_dir).stop_node(NODE, HOW_LAST_WILL)
    assert is_running(stranger.pid)


def test_a_node_with_no_recorded_process_is_refused(run_dir: Path) -> None:
    with pytest.raises(ProcessRefused, match="recorded no process named agent-north-pi"):
        processes_for(run_dir).stop_node(NODE, HOW_CLEAN)


def test_a_node_whose_process_has_exited_is_refused(run_dir: Path) -> None:
    record(run_dir, f"agent-{NODE}", find_an_unused_pid())
    with pytest.raises(ProcessRefused, match="is not running"):
        processes_for(run_dir).stop_node(NODE, HOW_CLEAN)


def find_an_unused_pid() -> int:
    process = subprocess.Popen([sys.executable, "-c", "pass"])
    process.wait()
    return process.pid


def test_an_environment_that_is_not_up_is_refused(run_dir: Path) -> None:
    (run_dir / "pids").unlink()
    with pytest.raises(ProcessRefused, match="is not up"):
        processes_for(run_dir).restart_broker()


def test_a_node_this_environment_does_not_run_is_refused(run_dir: Path) -> None:
    with pytest.raises(ProcessRefused, match="runs no agent for attic-pi"):
        processes_for(run_dir).stop_node("attic-pi", HOW_CLEAN)


def test_a_micropython_board_is_refused_rather_than_half_stopped(run_dir: Path) -> None:
    (run_dir / "agents" / f"agent-{NODE}.toml").write_text('kind = "pico"\n')
    with pytest.raises(ProcessRefused, match="MicroPython board"):
        processes_for(run_dir).stop_node(NODE, HOW_CLEAN)


def write_executable(path: Path, script: str) -> Path:
    path.write_text(script)
    path.chmod(0o755)
    return path


def write_start_script(run_dir: Path, seconds_before_exec: int = 0) -> None:
    sleeper = f'"{sys.executable}" -c "import time; time.sleep(120)"'
    write_executable(
        start_script_of(run_dir),
        f'#!/bin/sh\nsleep {seconds_before_exec}\nexec {sleeper} "$@" "{run_dir}/x"\n',
    )


def test_a_returning_node_is_started_by_the_start_script_and_recorded(run_dir: Path) -> None:
    write_start_script(run_dir)
    processes = processes_for(run_dir)

    pid = processes.start_node(NODE)

    try:
        assert processes.read_pids()[f"agent-{NODE}"] == pid
        assert f"--name s-test {NODE}" in read_command_line(pid)
        with pytest.raises(ProcessRefused, match="still running"):
            processes.start_node(NODE)
    finally:
        os.kill(pid, 9)


def test_a_node_whose_start_script_is_slow_cannot_be_started_twice(run_dir: Path) -> None:
    write_start_script(run_dir, seconds_before_exec=1)
    processes = processes_for(run_dir)

    pid = processes.start_node(NODE)

    try:
        with pytest.raises(ProcessRefused, match="still running"):
            processes.start_node(NODE)
    finally:
        os.kill(pid, 9)


def test_a_node_whose_start_script_is_slow_can_be_stopped_straight_after(run_dir: Path) -> None:
    write_start_script(run_dir, seconds_before_exec=1)
    processes = processes_for(run_dir)

    pid = processes.start_node(NODE)

    assert processes.stop_node(NODE, HOW_LAST_WILL) == pid


def test_a_start_script_that_exits_early_is_refused_naming_the_log(run_dir: Path) -> None:
    write_executable(start_script_of(run_dir), "#!/bin/sh\nexit 2\n")

    with pytest.raises(ProcessRefused, match=rf"exited before .*agent-{NODE}\.log"):
        processes_for(run_dir).start_node(NODE)


def test_a_start_script_that_never_becomes_the_agent_is_refused_naming_the_log(
    run_dir: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(environment_processes, "START_TIMEOUT_SECONDS", 0.5)
    write_executable(start_script_of(run_dir), "#!/bin/sh\nexec sleep 120\n")
    processes = processes_for(run_dir)

    try:
        with pytest.raises(ProcessRefused, match=rf"did not start in time.*agent-{NODE}\.log"):
            processes.start_node(NODE)
    finally:
        os.kill(processes.read_pids()[f"agent-{NODE}"], 9)


def find_a_free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


BROKER_SCRIPT = """#!{python}
import socket, sys, time
listener = socket.socket()
listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
listener.bind(("127.0.0.1", {port}))
listener.listen()
time.sleep(120)
"""


def test_a_broker_restart_stops_the_recorded_broker_and_starts_it_again(
    run_dir: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, started: list[subprocess.Popen]
) -> None:
    port = find_a_free_port()
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake_broker = write_executable(
        bin_dir / "mosquitto", BROKER_SCRIPT.format(python=sys.executable, port=port)
    )
    monkeypatch.setenv("PATH", f"{bin_dir}:{os.environ['PATH']}")
    first = subprocess.Popen([str(fake_broker), "-c", str(run_dir / "mosquitto.conf")])
    started.append(first)
    record(run_dir, "mosquitto", first.pid)
    wait_until(lambda: is_listening(port))

    restarted = processes_for(run_dir, port).restart_broker()

    try:
        assert first.poll() is not None, "the old broker is gone"
        assert processes_for(run_dir).read_pids()["mosquitto"] == restarted
        assert (run_dir / "pids").read_text().splitlines() == [f"mosquitto {restarted}"], (
            "down.sh names what it stops by this file, so the old one must not stay"
        )
    finally:
        os.kill(restarted, 9)
