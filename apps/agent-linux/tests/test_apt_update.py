"""A packaged agent updates through apt: it asks the upgrade unit, and the package restarts it."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from release_fixtures import make_layout
from tempestas_agent import contract, roll_back_update
from tempestas_agent.agent import (
    APT_UPDATES_NEED_NEWER_SYSTEMD,
    INSTALLED_FROM_A_PACKAGE,
    NOT_INSTALLED_FROM_THE_PACKAGE,
    UPGRADE_UNIT_ANSWER_SECONDS,
    UPGRADE_UNIT_PICKUP_SECONDS,
)
from tempestas_agent.apt_installer import AptInstaller, can_roll_back_a_version_that_cannot_start
from tempestas_agent.apt_release_store import (
    AptReleaseStore,
    read_installed_package_version,
    to_agent_version,
    to_debian_version,
)
from tempestas_agent.release_layout import PendingUpdate, StartedUpdate
from tempestas_agent.update_gate import GATE_SECONDS
from test_agent import make_agent
from test_agent_update import (
    HEARTBEAT,
    InlineInstaller,
    InlineThread,
    build_fresh_update,
    encode_heartbeat_naming,
    update_statuses,
)
from test_update_command import OMITTED

RUNNING_VERSION = "1.6.2"
NEW_VERSION = "1.6.3"
BENCH_VERSION = "1.6.3-dev+abc1234"
BENCH_DEBIAN_VERSION = "1.6.3~dev+abc1234"


class FakeDpkg:
    """Answers which tempestas-agent is installed, as dpkg-query does, in Debian's form."""

    def __init__(self, installed_version: str):
        self.installed_version = installed_version

    def read_installed_version(self) -> str:
        return self.installed_version


class FakeUpgradeUnit:
    """Takes the request the agent leaves and answers in status.json, as run-upgrade does."""

    def __init__(self, folder: Path, dpkg: FakeDpkg):
        self.requests = folder / "requests"
        self.requests.mkdir(parents=True)
        self.request_file = self.requests / "request"
        self.status_file = folder / "status.json"
        self.dpkg = dpkg
        self.taken_requests: list[str] = []

    def take_request(self) -> tuple[str, str, str]:
        line = self.request_file.read_text()
        self.request_file.unlink()
        self.taken_requests.append(line)
        request_id, package, version = line.split()
        return request_id, package, version

    def answer(self, state: str, reason: str = "", has_unpacked: bool = False) -> None:
        request_id, package, version = self.take_request()
        previous_version = self.dpkg.installed_version
        if state == "installed" or has_unpacked:
            self.dpkg.installed_version = version
        # run-upgrade names only a configured package as installed.
        installed_version = (
            self.dpkg.installed_version if state == "installed" or not has_unpacked else ""
        )
        status = {
            "request": request_id,
            "package": package,
            "version": version,
            "state": state,
            "reason": reason,
            "previousVersion": previous_version,
            "installedVersion": installed_version,
            "updatedAt": "2026-12-08T12:00:00Z",
        }
        self.status_file.write_text(json.dumps(status))


@pytest.fixture
def dpkg() -> FakeDpkg:
    return FakeDpkg(RUNNING_VERSION)


@pytest.fixture
def unit(tmp_path, dpkg) -> FakeUpgradeUnit:
    return FakeUpgradeUnit(tmp_path / "tempestas-upgrade", dpkg)


@pytest.fixture
def store(tmp_path, dpkg, unit) -> AptReleaseStore:
    return AptReleaseStore(
        state=tmp_path / "agent-state",
        request_file=unit.request_file,
        status_file=unit.status_file,
        read_installed_version=dpkg.read_installed_version,
    )


def start_packaged_agent(store: AptReleaseStore, monkeypatch):
    """An agent as the package's restart starts it: connected, bound and its update settled."""
    monkeypatch.setattr("tempestas_agent.agent.threading.Thread", InlineThread)
    monkeypatch.setattr("tempestas_agent.agent.is_installed_from_a_package", lambda: True)
    agent, clock = make_agent()
    agent.agent_version = store.read_current_release()
    agent.layout = store
    agent.installer = AptInstaller(store)
    agent.is_connected = True
    agent.is_server_online = True
    agent.settle_update()
    # Naming the version before the update, as a server does until it stores the new hello.
    agent.on_heartbeat(encode_heartbeat_naming(RUNNING_VERSION))
    return agent, clock


def build_apt_update(**overrides) -> bytes:
    return build_fresh_update(
        **{
            "through": contract.UpdatesThrough.APT,
            "version": NEW_VERSION,
            "manifestUrl": OMITTED,
            "manifestSha256": OMITTED,
            **overrides,
        }
    )


def pass_the_gate(agent) -> None:
    agent.say_hello()
    agent.on_heartbeat(encode_heartbeat_naming(agent.agent_version))
    agent.tend_update()


def fail_the_gate(agent, clock) -> None:
    agent.say_hello()
    agent.on_heartbeat(encode_heartbeat_naming(RUNNING_VERSION))
    clock.advance(GATE_SECONDS)
    agent.tend_update()


def install_through_the_unit(store, unit, monkeypatch):
    """An accepted order, installed: the agent the package restarts finds its record."""
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.answer("installed")
    return start_packaged_agent(store, monkeypatch)


def test_an_accepted_apt_order_asks_the_unit_once_and_reports_installing(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)

    agent.on_update(build_apt_update(), is_retained=False)

    assert update_statuses(agent) == [(contract.UpdateState.INSTALLING, None)]
    assert unit.request_file.read_text() == f"update-1 tempestas-agent {NEW_VERSION}\n"
    assert [entry.name for entry in unit.requests.iterdir()] == ["request"]
    assert store.read_pending() == PendingUpdate(
        "update-1", NEW_VERSION, RUNNING_VERSION, request_id="update-1"
    )
    assert not agent.restart_requested.is_set()


def test_asks_the_unit_for_a_bench_build_in_debians_form(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)

    agent.on_update(build_apt_update(version=BENCH_VERSION), is_retained=False)

    assert unit.request_file.read_text() == f"update-1 tempestas-agent {BENCH_DEBIAN_VERSION}\n"
    assert to_agent_version(BENCH_DEBIAN_VERSION) == BENCH_VERSION


def test_remembers_a_request_id_the_unit_accepts_for_a_command_id_it_would_not(
    store, unit, monkeypatch
):
    agent, _ = start_packaged_agent(store, monkeypatch)

    agent.on_update(build_apt_update(id="nodes page/42"), is_retained=False)

    request_id = unit.request_file.read_text().split()[0]
    assert request_id.startswith("update-")
    assert store.read_pending().request_id == request_id
    assert store.read_pending().command_id == "nodes page/42"


def test_waits_for_the_unit_and_refuses_a_second_order_meanwhile(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)

    agent.tend_update()
    agent.on_update(build_apt_update(id="update-2"), is_retained=False)

    assert update_statuses(agent)[-1] == (
        contract.UpdateState.FAILED,
        "another update is in progress",
    )
    assert unit.request_file.read_text().startswith("update-1 ")


def test_gives_up_on_a_request_the_unit_never_takes_and_takes_the_next_order(
    store, unit, monkeypatch
):
    agent, clock = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)

    clock.advance(UPGRADE_UNIT_PICKUP_SECONDS)
    agent.tend_update()

    assert update_statuses(agent)[-1] == (
        contract.UpdateState.FAILED,
        f"the upgrade unit did not install {NEW_VERSION}: "
        f"it did not take the request within {UPGRADE_UNIT_PICKUP_SECONDS} s",
    )
    assert not unit.request_file.exists()
    assert store.read_pending() is None
    agent.on_update(build_apt_update(id="update-2"), is_retained=False)
    assert update_statuses(agent)[-1] == (contract.UpdateState.INSTALLING, None)


def test_gives_up_on_a_request_another_overwrote(store, unit, monkeypatch):
    agent, clock = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.request_file.write_text("server-upgrade-7 tempestas-server 0.1.1\n")

    clock.advance(UPGRADE_UNIT_PICKUP_SECONDS)
    agent.tend_update()

    assert update_statuses(agent)[-1][0] == contract.UpdateState.FAILED
    assert unit.request_file.read_text().startswith("server-upgrade-7 ")


def test_keeps_waiting_for_a_request_the_unit_took_just_before_the_deadline(
    store, unit, monkeypatch
):
    agent, clock = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.take_request()

    clock.advance(UPGRADE_UNIT_PICKUP_SECONDS)
    agent.tend_update()

    assert update_statuses(agent) == [(contract.UpdateState.INSTALLING, None)]
    assert store.read_pending() is not None


def test_gives_up_on_a_request_gone_with_no_answer_once_the_unit_had_time_to_answer(
    store, unit, monkeypatch
):
    agent, clock = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.take_request()

    clock.advance(UPGRADE_UNIT_ANSWER_SECONDS)
    agent.tend_update()

    assert update_statuses(agent)[-1][0] == contract.UpdateState.FAILED
    assert store.read_pending() is None


def test_waits_past_the_pickup_deadline_while_the_unit_works_on_the_request(
    store, unit, monkeypatch
):
    agent, clock = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.answer("installing")

    clock.advance(UPGRADE_UNIT_PICKUP_SECONDS)
    agent.tend_update()

    assert update_statuses(agent) == [(contract.UpdateState.INSTALLING, None)]
    assert store.read_pending() is not None


def test_reports_the_new_version_stays_when_the_unit_never_takes_the_rollback(
    store, unit, monkeypatch
):
    agent, clock = install_through_the_unit(store, unit, monkeypatch)
    fail_the_gate(agent, clock)

    clock.advance(UPGRADE_UNIT_PICKUP_SECONDS)
    agent.tend_update()

    status, reason = update_statuses(agent)[-1]
    assert status == contract.UpdateState.FAILED
    assert reason.endswith(f"so {NEW_VERSION} stays")
    assert not unit.request_file.exists()


def test_a_packaged_agent_on_an_old_systemd_refuses_an_apt_order(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.installer = None

    agent.on_update(build_apt_update(), is_retained=False)

    assert update_statuses(agent) == [(contract.UpdateState.FAILED, APT_UPDATES_NEED_NEWER_SYSTEMD)]
    assert not unit.request_file.exists()


def test_a_packaged_agent_on_an_old_systemd_gives_the_same_reason_for_a_bundle(
    store, unit, monkeypatch
):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.installer = None

    agent.on_update(build_fresh_update(), is_retained=False)

    assert update_statuses(agent) == [(contract.UpdateState.FAILED, APT_UPDATES_NEED_NEWER_SYSTEMD)]


@pytest.mark.parametrize(
    ("systemd_version", "can_roll_back"), [(257, True), (254, True), (252, False), (None, False)]
)
def test_takes_apt_updates_only_where_systemd_rolls_back_a_failed_start(
    systemd_version, can_roll_back
):
    assert can_roll_back_a_version_that_cannot_start(lambda: systemd_version) == can_roll_back


def test_a_packaged_agent_refuses_a_bundle(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)

    agent.on_update(build_fresh_update(), is_retained=False)

    assert update_statuses(agent) == [(contract.UpdateState.FAILED, INSTALLED_FROM_A_PACKAGE)]
    assert not unit.request_file.exists()


def test_an_agent_not_installed_from_the_package_refuses_an_apt_order(monkeypatch, tmp_path):
    monkeypatch.setattr("tempestas_agent.agent.threading.Thread", InlineThread)
    agent, _ = make_agent()
    agent.layout = make_layout(tmp_path)
    agent.installer = InlineInstaller()
    agent.settle_update()
    agent.on_heartbeat(HEARTBEAT)

    agent.on_update(build_apt_update(), is_retained=False)

    assert update_statuses(agent) == [(contract.UpdateState.FAILED, NOT_INSTALLED_FROM_THE_PACKAGE)]
    assert agent.installer.commands == []


def test_a_hand_run_agent_refuses_an_apt_order(monkeypatch):
    agent, _ = make_agent()
    agent.on_heartbeat(HEARTBEAT)

    agent.on_update(build_apt_update(), is_retained=False)

    assert update_statuses(agent) == [(contract.UpdateState.FAILED, NOT_INSTALLED_FROM_THE_PACKAGE)]


def test_refuses_an_order_through_an_unknown_path(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)

    agent.on_update(build_apt_update(through="snap"), is_retained=False)

    assert update_statuses(agent) == [(contract.UpdateState.FAILED, 'unknown update path "snap"')]
    assert not unit.request_file.exists()


def test_refuses_an_order_for_the_version_it_runs(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)

    agent.on_update(build_apt_update(version=RUNNING_VERSION), is_retained=False)

    assert update_statuses(agent) == [
        (contract.UpdateState.FAILED, f"this agent already runs {RUNNING_VERSION}")
    ]
    assert store.read_pending() is None


@pytest.mark.parametrize("unit_answer", ["refused", "failed"])
def test_reports_what_the_unit_said_when_it_installs_nothing_and_carries_on(
    store, unit, monkeypatch, unit_answer
):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.answer(unit_answer, f"E: Version '{NEW_VERSION}' for 'tempestas-agent' was not found")

    agent.tend_update()

    assert update_statuses(agent)[-1] == (
        contract.UpdateState.FAILED,
        f"the upgrade unit did not install {NEW_VERSION}: "
        f"E: Version '{NEW_VERSION}' for 'tempestas-agent' was not found",
    )
    assert store.read_pending() is None
    assert not agent.restart_requested.is_set()


def test_restarts_into_a_version_apt_unpacked_before_it_failed(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.answer(
        "failed", "E: Sub-process /usr/bin/dpkg returned an error code (1)", has_unpacked=True
    )

    agent.tend_update()

    assert update_statuses(agent) == [(contract.UpdateState.INSTALLING, None)]
    assert agent.restart_requested.is_set()
    restarted_agent, _ = start_packaged_agent(store, monkeypatch)
    assert restarted_agent.update_gate is not None
    assert restarted_agent.update_gate.pending.version == NEW_VERSION


def test_takes_another_order_once_the_unit_has_refused_the_last(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.answer("refused", "the version is not a tempestas version")
    agent.tend_update()

    agent.on_update(build_apt_update(id="update-2"), is_retained=False)

    assert update_statuses(agent)[-1] == (contract.UpdateState.INSTALLING, None)
    assert unit.request_file.read_text().startswith("update-2 ")


def test_ignores_what_the_unit_said_about_another_request(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.status_file.write_text(json.dumps({"request": "server-upgrade-7", "state": "failed"}))

    agent.tend_update()

    assert update_statuses(agent) == [(contract.UpdateState.INSTALLING, None)]
    assert store.read_pending() is not None


def test_the_installed_version_reports_healthy_once_through_its_gate(store, unit, monkeypatch):
    agent, _ = install_through_the_unit(store, unit, monkeypatch)
    assert agent.update_gate is not None

    pass_the_gate(agent)

    assert update_statuses(agent) == [(contract.UpdateState.HEALTHY, None)]
    assert store.read_pending() is None
    assert not agent.restart_requested.is_set()


def test_a_failed_gate_asks_the_unit_for_the_previous_version_and_waits(store, unit, monkeypatch):
    agent, clock = install_through_the_unit(store, unit, monkeypatch)

    fail_the_gate(agent, clock)

    assert unit.request_file.read_text() == (
        f"update-1-rollback tempestas-agent {RUNNING_VERSION}\n"
    )
    assert update_statuses(agent) == []
    assert not agent.restart_requested.is_set()
    assert store.read_pending().rollback_reason.startswith(
        f"the server did not accept {NEW_VERSION}'s hello"
    )


def test_the_previous_agent_reports_the_rollback_once_the_unit_restores_it(
    store, unit, monkeypatch
):
    new_agent, clock = install_through_the_unit(store, unit, monkeypatch)
    fail_the_gate(new_agent, clock)
    unit.answer("installed")

    previous_agent, _ = start_packaged_agent(store, monkeypatch)

    status, reason = update_statuses(previous_agent)[-1]
    assert status == contract.UpdateState.ROLLED_BACK
    assert reason.startswith(f"the server did not accept {NEW_VERSION}'s hello")
    assert store.read_pending() is None


def test_reports_the_new_version_stays_when_the_unit_cannot_roll_it_back(store, unit, monkeypatch):
    agent, clock = install_through_the_unit(store, unit, monkeypatch)
    fail_the_gate(agent, clock)
    unit.answer("failed", "E: Unable to fetch some archives")

    agent.tend_update()

    status, reason = update_statuses(agent)[-1]
    assert status == contract.UpdateState.FAILED
    assert f"rolling back to {RUNNING_VERSION} failed: E: Unable to fetch some archives" in reason
    assert reason.endswith(f"so {NEW_VERSION} stays")
    assert store.read_pending() is None


def test_an_agent_restarted_mid_rollback_waits_for_the_unit_again(store, unit, monkeypatch):
    agent, clock = install_through_the_unit(store, unit, monkeypatch)
    fail_the_gate(agent, clock)

    restarted_agent, _ = start_packaged_agent(store, monkeypatch)

    assert restarted_agent.update_gate is None
    assert restarted_agent.awaited_switch == store.read_pending()
    assert update_statuses(restarted_agent) == []


def test_roll_back_update_asks_for_the_previous_version_when_the_new_one_keeps_failing(
    store, unit, monkeypatch
):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.answer("installed")

    assert roll_back_update.main(store) == roll_back_update.EXIT_DONE

    assert unit.request_file.read_text() == (
        f"update-1-rollback tempestas-agent {RUNNING_VERSION}\n"
    )
    assert store.read_pending().rollback_reason == (
        f"{NEW_VERSION} did not start, so {RUNNING_VERSION} runs again"
    )


def test_the_previous_agent_says_the_new_one_did_not_start(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.answer("installed")
    roll_back_update.main(store)
    unit.answer("installed")

    previous_agent, _ = start_packaged_agent(store, monkeypatch)

    assert update_statuses(previous_agent)[-1] == (
        contract.UpdateState.ROLLED_BACK,
        f"{NEW_VERSION} did not start, so {RUNNING_VERSION} runs again",
    )


def test_roll_back_update_forgives_a_version_that_said_hello_a_few_crashes(
    store, unit, monkeypatch
):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.answer("installed")
    store.write_started(StartedUpdate("update-1"))

    for _ in range(roll_back_update.FAILED_RUNS_BEFORE_ROLLBACK - 1):
        roll_back_update.main(store)
        assert not unit.request_file.exists()
    roll_back_update.main(store)

    assert unit.request_file.read_text().startswith("update-1-rollback ")
    assert store.read_pending().rollback_reason == (
        f"{NEW_VERSION} kept failing after it started, so {RUNNING_VERSION} runs again"
    )


def test_roll_back_update_does_nothing_when_no_update_is_pending(store, unit):
    assert roll_back_update.main(store) == roll_back_update.EXIT_DONE

    assert not unit.request_file.exists()
    assert store.read_pending() is None


def test_roll_back_update_leaves_an_update_the_unit_has_not_installed(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.take_request()

    assert roll_back_update.main(store) == roll_back_update.EXIT_DONE

    assert not unit.request_file.exists()
    assert store.read_pending().rollback_reason is None


def test_roll_back_update_asks_only_once(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.answer("installed")
    roll_back_update.main(store)
    unit.take_request()

    roll_back_update.main(store)

    assert not unit.request_file.exists()


def test_an_agent_restarted_while_the_unit_installs_waits_for_it_again(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)
    unit.take_request()
    unit.status_file.write_text(json.dumps({"request": "update-1", "state": "installing"}))

    restarted_agent, clock = start_packaged_agent(store, monkeypatch)
    clock.advance(UPGRADE_UNIT_ANSWER_SECONDS)
    restarted_agent.tend_update()

    assert restarted_agent.awaited_switch == store.read_pending()
    assert update_statuses(restarted_agent) == []
    unit.status_file.unlink()
    unit.request_file.write_text(f"update-1 tempestas-agent {NEW_VERSION}\n")
    unit.answer("installed")
    agent_after_the_install, _ = start_packaged_agent(store, monkeypatch)
    assert agent_after_the_install.update_gate.pending.version == NEW_VERSION


def test_an_agent_restarted_before_the_unit_took_its_request_still_gives_up_on_it(
    store, unit, monkeypatch
):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)

    restarted_agent, clock = start_packaged_agent(store, monkeypatch)
    clock.advance(UPGRADE_UNIT_PICKUP_SECONDS)
    restarted_agent.tend_update()

    assert update_statuses(restarted_agent)[-1][0] == contract.UpdateState.FAILED
    assert not unit.request_file.exists()
    assert store.read_pending() is None


def test_ignores_a_redelivered_order_while_the_unit_works_on_it(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)
    agent.on_update(build_apt_update(), is_retained=False)

    agent.on_update(build_apt_update(), is_retained=False)

    assert update_statuses(agent) == [(contract.UpdateState.INSTALLING, None)]


def test_reports_failed_and_keeps_no_record_when_it_cannot_leave_a_request(
    store, unit, monkeypatch
):
    agent, _ = start_packaged_agent(store, monkeypatch)
    unit.requests.rmdir()

    agent.on_update(build_apt_update(), is_retained=False)

    status, reason = update_statuses(agent)[-1]
    assert status == contract.UpdateState.FAILED
    assert reason.startswith("could not leave the upgrade unit a request")
    assert store.read_pending() is None
    assert not agent.restart_requested.is_set()


def test_reports_the_new_version_stays_when_it_cannot_ask_for_the_rollback(
    store, unit, monkeypatch
):
    agent, clock = install_through_the_unit(store, unit, monkeypatch)
    unit.requests.rmdir()

    fail_the_gate(agent, clock)

    status, reason = update_statuses(agent)[-1]
    assert status == contract.UpdateState.FAILED
    assert reason.endswith(f"so {NEW_VERSION} stays")
    assert store.read_pending() is None


@pytest.mark.parametrize(
    ("agent_version", "debian_version"),
    [
        ("1.6.2", "1.6.2"),
        (BENCH_VERSION, BENCH_DEBIAN_VERSION),
        ("1.1.4-dev+ecdbbe7.dirty", "1.1.4~dev+ecdbbe7.dirty"),
        ("1.6.2-dev+", None),
        ("1.6.2 evil", None),
    ],
)
def test_turns_an_agent_version_into_the_form_the_unit_accepts(agent_version, debian_version):
    assert to_debian_version(agent_version) == debian_version


def test_refuses_an_order_for_a_version_apt_could_not_name(store, unit, monkeypatch):
    agent, _ = start_packaged_agent(store, monkeypatch)

    agent.on_update(build_apt_update(version="1.6.3-dev+"), is_retained=False)

    assert update_statuses(agent) == [
        (
            contract.UpdateState.FAILED,
            "1.6.3-dev+ cannot be a Debian version, so apt cannot install it",
        )
    ]
    assert not unit.request_file.exists()


def test_knows_no_installed_version_when_dpkg_cannot_be_asked(monkeypatch):
    def run_without_dpkg(*_arguments, **_options):
        raise FileNotFoundError("dpkg-query")

    monkeypatch.setattr("tempestas_agent.apt_release_store.subprocess.run", run_without_dpkg)

    assert read_installed_package_version() is None


def test_an_older_agent_reads_a_record_with_fields_it_does_not_know(store):
    store.state.mkdir(parents=True)
    newer_record = {"command_id": "update-1", "version": NEW_VERSION, "previous_release": "1.6.2"}
    (store.state / "pending.json").write_text(json.dumps({**newer_record, "addedLater": 1}))

    assert store.read_pending() == PendingUpdate("update-1", NEW_VERSION, "1.6.2")


def test_a_record_leaves_out_what_is_unset_so_an_older_agent_can_read_it(store):
    store.write_pending(PendingUpdate("update-1", NEW_VERSION, RUNNING_VERSION))

    written = json.loads((store.state / "pending.json").read_text())

    assert set(written) == {"command_id", "version", "previous_release"}
