"""The root helper: what it writes into the Pi's boot file, and everything it refuses to."""

from __future__ import annotations

import json
import os
import stat
import subprocess
from pathlib import Path

import pytest

from tempestas_agent import apply_board_settings as helper
from tempestas_agent.apply_board_settings import (
    BOOT_FILE_BYTE_LIMIT,
    ORIGINAL_BACKUP_NAME,
    PREVIOUS_VERSION_NAME,
    SAVED_SETTINGS_BYTE_LIMIT,
    HelperPaths,
    answer_request,
    order_reboot,
    write_saved_settings,
)
from tempestas_agent.board import SHORT_HEADER_PINS, list_header_pins
from tempestas_agent.board_requests import (
    BoardFolder,
    HelperState,
    RequestedAction,
    read_block_at_boot,
    read_helper_status,
)
from tempestas_agent.board_settings import (
    BLOCK_END,
    BLOCK_START,
    BoardSettings,
    BoardSettingsRefused,
    parse_boot_file,
    render_boot_file,
)

# As Raspberry Pi OS ships them, and as each board was left: the last filter is still open.
ZERO_W_BOOT_FILE = b"""# For more options and information see
# http://rptl.io/configtxt
#dtparam=i2c_arm=on
#dtparam=spi=on
dtparam=audio=on
camera_auto_detect=1
[cm4]
otg_mode=1
[all]
"""
PI_4_BOOT_FILE = (
    ZERO_W_BOOT_FILE
    + b"""dtparam=i2c_arm=on
[pi4]
arm_boost=1
"""
)
PI_5_BOOT_FILE = (
    ZERO_W_BOOT_FILE
    + b"""[pi5]
dtparam=pciex1
usb_max_current_enable=1"""
)
BOARDS = {"Zero W": ZERO_W_BOOT_FILE, "Pi 4": PI_4_BOOT_FILE, "Pi 5": PI_5_BOOT_FILE}
SETTINGS = BoardSettings(is_i2c_on=True, one_wire_pin=17, boot_levels={20: 1, 5: 0})
CONFIG_ID = "6c1b0f5e-1d1a-4c55-9a3e-2f1d7e0b9a01"
BOOT_ID = "boot-now"


def build_block(*lines: str) -> bytes:
    return "\n".join((BLOCK_START, "[all]", *lines, BLOCK_END, "")).encode()


class TestRendering:
    def test_a_zero_w_gets_both_buses_and_each_lines_level(self):
        assert render_boot_file(ZERO_W_BOOT_FILE, SETTINGS) == ZERO_W_BOOT_FILE + build_block(
            "dtparam=i2c_arm=on",
            "dtoverlay=w1-gpio,gpiopin=17",
            "gpio=5=op,dl",
            "gpio=20=op,dh",
        )

    def test_a_pi_4_with_i2c_on_by_hand_is_not_given_it_twice(self):
        assert render_boot_file(PI_4_BOOT_FILE, SETTINGS) == PI_4_BOOT_FILE + build_block(
            "dtoverlay=w1-gpio,gpiopin=17", "gpio=5=op,dl", "gpio=20=op,dh"
        )

    def test_a_pi_5_file_with_no_last_line_end_gets_one_before_the_block(self):
        rendered = render_boot_file(PI_5_BOOT_FILE, BoardSettings(boot_levels={20: 1}))
        assert rendered == PI_5_BOOT_FILE + b"\n" + build_block("gpio=20=op,dh")

    @pytest.mark.parametrize("original", BOARDS.values(), ids=BOARDS.keys())
    def test_settings_written_twice_leave_one_block(self, original):
        written = render_boot_file(original, SETTINGS)
        assert render_boot_file(written, SETTINGS) == written

    @pytest.mark.parametrize("original", BOARDS.values(), ids=BOARDS.keys())
    def test_nothing_chosen_leaves_an_untouched_file_untouched(self, original):
        assert render_boot_file(original, BoardSettings()) == original

    def test_a_change_replaces_only_the_block_and_keeps_what_follows_it(self):
        written = render_boot_file(ZERO_W_BOOT_FILE, SETTINGS) + b"# mine\ndtparam=spi=on\n"
        changed = render_boot_file(written, BoardSettings(one_wire_pin=4))
        assert changed == (
            ZERO_W_BOOT_FILE
            + build_block("dtoverlay=w1-gpio,gpiopin=4")
            + b"# mine\ndtparam=spi=on\n"
        )

    def test_everything_turned_off_leaves_an_empty_block(self):
        written = render_boot_file(ZERO_W_BOOT_FILE, SETTINGS)
        assert render_boot_file(written, BoardSettings()) == ZERO_W_BOOT_FILE + build_block()

    def test_bytes_that_are_no_text_and_windows_line_ends_are_kept(self):
        original = b"# caf\xe9 \xff\r\ndtparam=audio=on\r\n"
        assert render_boot_file(original, SETTINGS).startswith(original)

    def test_a_hand_set_level_that_agrees_is_not_repeated(self):
        original = b"gpio=16-21=op,dh\n"
        rendered = render_boot_file(original, BoardSettings(boot_levels={20: 1, 5: 0}))
        assert rendered == original + build_block("gpio=5=op,dl")

    def test_a_pull_beside_a_hand_set_level_does_not_undo_it(self):
        hand_set = ZERO_W_BOOT_FILE + b"gpio=20=pu,op,dh\n"
        rendered = render_boot_file(hand_set, BoardSettings(boot_levels={20: 1, 5: 0}))
        assert rendered == hand_set + build_block("gpio=5=op,dl")

    def test_a_level_that_agrees_only_on_another_model_is_written_for_this_one(self):
        original = b"[pi5]\ngpio=20=op,dh\n"
        rendered = render_boot_file(original, BoardSettings(boot_levels={20: 1}))
        assert rendered == original + build_block("gpio=20=op,dh")

    def test_a_hand_set_1_wire_pin_that_agrees_is_not_repeated(self):
        original = b"dtoverlay=w1-gpio\ndtparam=gpiopin=17\n"
        assert render_boot_file(original, BoardSettings(one_wire_pin=17)) == original

    @pytest.mark.parametrize(
        "after_the_block",
        [
            b"dtparam=gpiopin=17\n",
            b"dtoverlay=gpio-fan\ndtparam=gpiopin=5\n",
            b"[pi4]\ndtoverlay=gpio-fan\ndtparam=gpiopin=12\n",
        ],
        ids=["the same pin", "another overlay's pin", "another overlay's pin under one filter"],
    )
    def test_a_pin_after_the_block_that_leaves_1_wire_alone_is_kept(self, after_the_block):
        written = render_boot_file(ZERO_W_BOOT_FILE, SETTINGS) + after_the_block
        assert render_boot_file(written, SETTINGS) == written

    def test_i2c_under_a_filter_that_is_off_for_every_board_later_frees_its_pins(self):
        original = b"[pi4]\ndtparam=i2c_arm=on\n[all]\ndtparam=i2c_arm=off\n"
        rendered = render_boot_file(original, BoardSettings(boot_levels={2: 1}))
        assert rendered == original + build_block("gpio=2=op,dh")


class TestRefusalsOfTheBootFile:
    @pytest.mark.parametrize(
        ("hand_set", "settings", "named"),
        [
            (b"dtoverlay=w1-gpio,gpiopin=22\n", SETTINGS, "dtoverlay=w1-gpio,gpiopin=22"),
            (b"dtoverlay=w1-gpio\n", SETTINGS, "BCM 4"),
            (b"[pi0]\ndtoverlay=w1-gpio,gpiopin=17\n", SETTINGS, "under a filter"),
            (b"gpio=20=op,dl\n", SETTINGS, '"gpio=20=op,dl"'),
            (b"gpio=18-21=ip,pu\n", SETTINGS, '"gpio=18-21=ip,pu"'),
            (b"[pi4]\ngpio=20=op,dl\n", SETTINGS, '"gpio=20=op,dl"'),
            (b"gpio=20=op,dh,ip\n", SETTINGS, '"gpio=20=op,dh,ip"'),
            (b"gpio=20=op,dl,dh\n", SETTINGS, '"gpio=20=op,dl,dh"'),
            (b"gpio=20=op,dh\ngpio=20=a0\n", SETTINGS, '"gpio=20=a0"'),
            (b"gpio=17=op,dh\n", SETTINGS, "carries 1-wire"),
            (b"gpio=17=op,dh,ip\n", SETTINGS, "carries 1-wire"),
            (b"gpio=2=op,dh\n", SETTINGS, "carries I2C"),
            (b"gpio=twenty=op,dh\n", SETTINGS, "could not be read"),
            (b"include relays.txt\n", SETTINGS, "include relays.txt"),
            (b"dtparam=i2c_arm=on\n", BoardSettings(boot_levels={3: 1}), "BCM 3"),
            (b"dtoverlay=w1-gpio,gpiopin=5\n", BoardSettings(boot_levels={5: 0}), "BCM 5"),
            (
                b"[pi0]\ndtoverlay=w1-gpio,gpiopin=5\n",
                BoardSettings(boot_levels={5: 1}),
                "may put 1-wire on BCM 5, which carries a claimed line",
            ),
            (
                b"[pi4]\ndtparam=i2c_arm=on\n",
                BoardSettings(boot_levels={2: 1}),
                "may put I2C on BCM 2, which carries a claimed line",
            ),
            (
                b"[pi4]\ndtparam=i2c_arm=on\n",
                BoardSettings(one_wire_pin=3),
                "may put I2C on BCM 3, which carries 1-wire",
            ),
            (
                b"[pi0]\ndtoverlay=w1-gpio,gpiopin=2\n",
                BoardSettings(is_i2c_on=True),
                "may put 1-wire on BCM 2, which carries I2C",
            ),
        ],
    )
    def test_a_line_set_by_hand_that_disagrees_is_named(self, hand_set, settings, named):
        with pytest.raises(BoardSettingsRefused) as refusal:
            render_boot_file(ZERO_W_BOOT_FILE + hand_set, settings)
        assert named in str(refusal.value)

    @pytest.mark.parametrize(
        ("hand_set", "reason"),
        [
            (
                b"gpio=20=op,dl\n",
                "it holds BCM 20 low while the Pi boots, and its cut-off level is high",
            ),
            (
                b"gpio=20=ip,pu\n",
                "it may not hold BCM 20 high, its cut-off level, while the Pi boots",
            ),
        ],
    )
    def test_a_disagreeing_level_says_what_the_line_does_and_what_is_needed(self, hand_set, reason):
        with pytest.raises(BoardSettingsRefused) as refusal:
            render_boot_file(hand_set, BoardSettings(boot_levels={20: 1}))
        quoted = hand_set.decode().strip()
        assert str(refusal.value) == (
            f'config.txt has "{quoted}", set by hand, which disagrees: {reason}'
        )

    @pytest.mark.parametrize(
        "settings",
        [
            BoardSettings(one_wire_pin=17, boot_levels={17: 1}),
            BoardSettings(is_i2c_on=True, boot_levels={2: 1}),
            BoardSettings(is_i2c_on=True, one_wire_pin=3),
        ],
    )
    def test_a_pin_with_two_uses_is_refused(self, settings):
        with pytest.raises(BoardSettingsRefused):
            render_boot_file(ZERO_W_BOOT_FILE, settings)

    def test_i2c_turned_off_again_after_the_block_is_refused(self):
        written = render_boot_file(ZERO_W_BOOT_FILE, SETTINGS)
        with pytest.raises(BoardSettingsRefused, match="i2c_arm=off"):
            render_boot_file(written + b"dtparam=i2c_arm=off\n", SETTINGS)

    @pytest.mark.parametrize(
        "after_the_block",
        [
            b"dtparam=gpiopin=5\n",
            b"[pi0]\ndtoverlay=dwc2\n[all]\ndtparam=gpiopin=5\n",
            b"[pi0]\ndtoverlay=dwc2\n[pi4]\ndtparam=gpiopin=5\n",
            b"[pi4]\ndtparam=gpiopin=5\ndtoverlay=gpio-fan\n",
        ],
        ids=[
            "at once",
            "after an overlay under a filter",
            "after an overlay under another filter",
            "before an overlay under its own filter",
        ],
    )
    def test_1_wire_moved_to_another_pin_after_the_block_is_refused(self, after_the_block):
        written = render_boot_file(ZERO_W_BOOT_FILE, SETTINGS)
        with pytest.raises(BoardSettingsRefused, match="from BCM 17 to BCM 5"):
            render_boot_file(written + after_the_block, SETTINGS)

    @pytest.mark.parametrize(
        "damage",
        [
            lambda written: written + build_block(),
            lambda written: written.replace(BLOCK_END.encode(), b""),
            lambda written: written.replace(BLOCK_START.encode(), b""),
            lambda written: written.replace(BLOCK_END.encode(), b"# end tempestas board settings"),
            lambda written: build_block()[::-1] + written + BLOCK_END.encode(),
            lambda written: written.replace(b"gpio=20=op,dh", b"gpio=20=op,dh\ndtparam=spi=on"),
            lambda written: written.replace(
                BLOCK_START.encode() + b"\n[all]", BLOCK_START.encode()
            ),
        ],
        ids=[
            "repeated",
            "no end",
            "no start",
            "changed end",
            "two ends",
            "a line added inside",
            "no filter",
        ],
    )
    def test_a_damaged_block_is_refused(self, damage):
        damaged = damage(render_boot_file(ZERO_W_BOOT_FILE, SETTINGS))
        with pytest.raises(BoardSettingsRefused):
            render_boot_file(damaged, SETTINGS)


def test_an_early_pi_offers_only_its_short_header():
    assert list_header_pins("Raspberry Pi Model B Rev 2") == SHORT_HEADER_PINS
    assert 26 in list_header_pins("Raspberry Pi Zero W Rev 1.1")
    assert 26 in list_header_pins(None)


def build_saved_settings(**overrides) -> dict:
    return {
        "config_revision": 2,
        "config_id": CONFIG_ID,
        "sensor": {"kind": "none"},
        "gpio": {"lines": [5, 20], "failsafe": {"5": 0, "20": 1}, "chip_label": "pinctrl-bcm2835"},
        "board_settings": {"is_i2c_on": True, "one_wire_pin": 17},
        **overrides,
    }


class Bench:
    """A stand-in Pi: its boot partition, the agent's folder and the helper's own."""

    def __init__(self, root: Path) -> None:
        for name in ("boot", "agent", "board/requests", "etc"):
            (root / name).mkdir(parents=True)
        self.paths = HelperPaths(
            folder=BoardFolder(root / "board"),
            boot_file=root / "boot/config.txt",
            saved_settings_file=root / "agent/node-config.json",
            hand_written_settings_file=root / "etc/agent.toml",
            host_mounts_file=root / "mountinfo",
            uptime_file=root / "uptime",
        )
        self.paths.boot_file.write_bytes(ZERO_W_BOOT_FILE)
        self.paths.host_mounts_file.write_text(f"36 35 179:1 / {root / 'boot'} rw - vfat x rw\n")
        self.paths.uptime_file.write_text("3600.50 100.0\n")
        self.save(build_saved_settings())

    def save(self, document) -> None:
        self.paths.saved_settings_file.write_text(json.dumps(document))

    def ask(self, action: str, request_id: str = CONFIG_ID) -> None:
        self.paths.folder.request_file(action).write_text(f"{request_id}\n")

    def write(self, request_id: str = CONFIG_ID):
        self.ask(RequestedAction.WRITE, request_id)
        answer_request(self.paths, RequestedAction.WRITE, write_saved_settings)
        return read_helper_status(self.paths.folder, RequestedAction.WRITE)

    def reboot(self, request_id: str = "reboot-1"):
        self.ask(RequestedAction.REBOOT, request_id)
        answer_request(self.paths, RequestedAction.REBOOT, order_reboot)
        return read_helper_status(self.paths.folder, RequestedAction.REBOOT)

    def read_boot_folder(self) -> dict[str, bytes]:
        return {path.name: path.read_bytes() for path in self.paths.boot_file.parent.iterdir()}


@pytest.fixture
def bench(tmp_path, monkeypatch) -> Bench:
    monkeypatch.setattr(helper, "read_boot_id", lambda: BOOT_ID)
    monkeypatch.setattr(helper, "read_board_model", lambda: "Raspberry Pi Zero W Rev 1.1")
    return Bench(tmp_path)


class TestWriting:
    def test_writes_the_block_and_keeps_the_file_as_it_was_beside_it(self, bench):
        status = bench.write()

        assert (status.request_id, status.state) == (CONFIG_ID, HelperState.WRITTEN)
        assert bench.read_boot_folder() == {
            "config.txt": render_boot_file(ZERO_W_BOOT_FILE, SETTINGS),
            ORIGINAL_BACKUP_NAME: ZERO_W_BOOT_FILE,
            PREVIOUS_VERSION_NAME: ZERO_W_BOOT_FILE,
        }

    def test_a_later_write_never_replaces_the_first_backup(self, bench):
        bench.write()
        first_version = bench.paths.boot_file.read_bytes()
        bench.save(build_saved_settings(board_settings={"is_i2c_on": False, "one_wire_pin": None}))
        bench.write()

        folder = bench.read_boot_folder()
        assert folder[ORIGINAL_BACKUP_NAME] == ZERO_W_BOOT_FILE
        assert folder[PREVIOUS_VERSION_NAME] == first_version
        assert folder["config.txt"] != first_version

    def test_a_lost_first_backup_is_not_faked_from_a_file_with_a_block(self, bench):
        bench.write()
        (bench.paths.boot_file.parent / ORIGINAL_BACKUP_NAME).unlink()
        bench.save(build_saved_settings(board_settings={"is_i2c_on": False, "one_wire_pin": None}))
        bench.write()
        assert ORIGINAL_BACKUP_NAME not in bench.read_boot_folder()

    def test_settings_already_in_the_file_write_nothing(self, bench):
        bench.write()
        before = bench.read_boot_folder()
        assert bench.write().state == HelperState.UNCHANGED
        assert bench.read_boot_folder() == before

    def test_another_hold_time_alone_writes_nothing_and_needs_no_reboot(self, bench):
        bench.write()
        before = bench.read_boot_folder()
        block_at_boot = parse_boot_file(before["config.txt"]).block
        bench.paths.folder.boot_record_file.write_text(
            json.dumps({"bootId": BOOT_ID, "block": block_at_boot})
        )
        written_at = bench.paths.boot_file.stat().st_mtime_ns

        bench.save(build_saved_settings(config_id="config-2", leader_deadman_s=900))

        assert bench.write("config-2").state == HelperState.UNCHANGED
        assert bench.read_boot_folder() == before
        assert bench.paths.boot_file.stat().st_mtime_ns == written_at
        assert read_block_at_boot(bench.paths.folder, BOOT_ID, None) == block_at_boot

    def test_the_request_is_taken_whatever_the_answer(self, bench):
        bench.write()
        assert not bench.paths.folder.request_file(RequestedAction.WRITE).exists()
        assert not (bench.paths.folder.state_folder / "taken-write").exists()

    def test_remembers_what_this_boot_started_with_through_every_write(self, bench):
        def read_boot_block():
            block_now = parse_boot_file(bench.paths.boot_file.read_bytes()).block
            return read_block_at_boot(bench.paths.folder, BOOT_ID, block_now)

        bench.write()
        assert read_boot_block() is None
        bench.save(build_saved_settings(board_settings={"is_i2c_on": False, "one_wire_pin": None}))
        bench.write()
        assert read_boot_block() is None

    def test_with_no_request_it_does_nothing(self, bench):
        answer_request(bench.paths, RequestedAction.WRITE, write_saved_settings)
        assert read_helper_status(bench.paths.folder, RequestedAction.WRITE) is None


def make_link(bench: Bench) -> None:
    elsewhere = bench.paths.saved_settings_file.with_name("elsewhere.json")
    bench.paths.saved_settings_file.rename(elsewhere)
    bench.paths.saved_settings_file.symlink_to(elsewhere)


def make_second_name(bench: Bench) -> None:
    os.link(
        bench.paths.saved_settings_file, bench.paths.saved_settings_file.with_name("second-name")
    )


def make_pipe(bench: Bench) -> None:
    bench.paths.saved_settings_file.unlink()
    os.mkfifo(bench.paths.saved_settings_file)


def save(**overrides):
    return lambda bench: bench.save(build_saved_settings(**overrides))


def save_text(text: str):
    return lambda bench: bench.paths.saved_settings_file.write_text(text)


def save_lines(lines, failsafe):
    return save(gpio={"lines": lines, "failsafe": failsafe})


REFUSED_ON_THIS_MACHINE = {
    "agent.toml configures the machine": lambda bench: (
        bench.paths.hand_written_settings_file.write_text("")
    ),
    "no boot partition is mounted": lambda bench: bench.paths.host_mounts_file.write_text(""),
    "the settings are a link": make_link,
    "the settings have a second name": make_second_name,
    "the settings are a pipe": make_pipe,
    "the settings are missing": lambda bench: bench.paths.saved_settings_file.unlink(),
    "the settings are too long": save_text(" " * (SAVED_SETTINGS_BYTE_LIMIT + 1)),
    "the settings are not JSON": save_text("{"),
    "the settings nest too deep": save_text("[" * 50_000),
    "the settings are a list": save_text("[]"),
    "the settings are for another request": save(config_id="another"),
    "there are no board settings": save(board_settings=None),
    "I2C is neither on nor off": save(board_settings={"is_i2c_on": "on", "one_wire_pin": None}),
    "1-wire is off the header": save(board_settings={"is_i2c_on": False, "one_wire_pin": 40}),
    "1-wire is on true": save(board_settings={"is_i2c_on": False, "one_wire_pin": True}),
    "1-wire carries another line": save(
        board_settings={"is_i2c_on": False, "one_wire_pin": "17\ndtoverlay=evil"}
    ),
    "1-wire is on a claimed line": save(board_settings={"is_i2c_on": False, "one_wire_pin": 20}),
    "there is no gpio section": save(gpio=None),
    "a line is off the header": save_lines([28], {"28": 1}),
    "a line has no level": save_lines([5, 20], {"5": 0}),
    "a level is neither 0 nor 1": save_lines([5], {"5": 2}),
    "a level is for no line": save_lines([5], {"5": 0, "6": 0}),
    "a line is named twice": save_lines([5, 5], {"5": 0}),
    "a line is no number": save_lines(["5"], {"5": 0}),
    "the boot file has a hand-set level that disagrees": lambda bench: (
        bench.paths.boot_file.write_bytes(b"gpio=20=op,dl\n")
    ),
    "the boot file is too long": lambda bench: bench.paths.boot_file.write_bytes(
        b"#" * (BOOT_FILE_BYTE_LIMIT + 1)
    ),
}


class TestRefusalsLeaveTheBootFileAsItWas:
    @pytest.mark.parametrize(
        "arrange", REFUSED_ON_THIS_MACHINE.values(), ids=REFUSED_ON_THIS_MACHINE.keys()
    )
    def test_refused(self, bench, arrange):
        arrange(bench)
        before = bench.read_boot_folder()

        status = bench.write()

        assert status.state == HelperState.REFUSED, status
        assert status.reason
        assert "evil" not in status.reason
        assert bench.read_boot_folder() == before

    def test_a_missing_boot_file_is_not_made(self, bench):
        bench.paths.boot_file.unlink()
        assert bench.write().state == HelperState.REFUSED
        assert bench.read_boot_folder() == {}

    def test_a_boot_file_that_is_a_link_is_not_written_through(self, bench):
        elsewhere = bench.paths.boot_file.parent.parent / "elsewhere.txt"
        bench.paths.boot_file.rename(elsewhere)
        bench.paths.boot_file.symlink_to(elsewhere)
        assert bench.write().state == HelperState.REFUSED
        assert elsewhere.read_bytes() == ZERO_W_BOOT_FILE

    @pytest.mark.parametrize("request_id", ["", "../etc", "two words", "a" * 65, "é"])
    def test_an_id_that_is_not_one_is_refused(self, bench, request_id):
        assert bench.write(request_id).state == HelperState.REFUSED
        assert bench.paths.boot_file.read_bytes() == ZERO_W_BOOT_FILE

    def test_a_request_that_is_a_link_is_not_followed(self, bench):
        request = bench.paths.folder.request_file(RequestedAction.WRITE)
        request.symlink_to(bench.paths.saved_settings_file)
        answer_request(bench.paths, RequestedAction.WRITE, write_saved_settings)
        status = read_helper_status(bench.paths.folder, RequestedAction.WRITE)
        assert status.state == HelperState.REFUSED
        assert bench.paths.saved_settings_file.exists()

    def test_a_request_that_is_a_folder_is_cleared_away(self, bench):
        request = bench.paths.folder.request_file(RequestedAction.WRITE)
        (request / "inside").mkdir(parents=True)
        answer_request(bench.paths, RequestedAction.WRITE, write_saved_settings)
        status = read_helper_status(bench.paths.folder, RequestedAction.WRITE)
        assert status.state == HelperState.REFUSED
        assert not request.exists()


class TestAWriteThatFails:
    @pytest.mark.parametrize("failing_call", ["fsync", "replace"])
    def test_leaves_the_boot_file_whole(self, bench, monkeypatch, failing_call):
        real_call = getattr(os, failing_call)

        def fail_for_the_boot_file(target, *arguments):
            name = os.readlink(f"/proc/self/fd/{target}") if failing_call == "fsync" else target
            if str(name).endswith(helper.NEW_VERSION_NAME):
                raise OSError(28, "No space left on device")
            return real_call(target, *arguments)

        monkeypatch.setattr(helper.os, failing_call, fail_for_the_boot_file)
        status = bench.write()

        assert status.state == HelperState.FAILED
        assert "No space left" in status.reason
        assert bench.paths.boot_file.read_bytes() == ZERO_W_BOOT_FILE
        assert helper.NEW_VERSION_NAME not in bench.read_boot_folder()

    def test_a_new_file_that_reads_back_wrong_never_takes_its_place(self, bench, monkeypatch):
        real_read_bytes = Path.read_bytes
        monkeypatch.setattr(
            Path,
            "read_bytes",
            lambda path: b"" if path.name == helper.NEW_VERSION_NAME else real_read_bytes(path),
        )
        assert bench.write().state == HelperState.FAILED
        assert bench.paths.boot_file.read_bytes() == ZERO_W_BOOT_FILE

    def test_the_kernel_is_asked_to_forget_the_new_file_before_it_is_read_back(
        self, bench, monkeypatch
    ):
        calls: list[str] = []
        real_fsync, real_read_bytes = os.fsync, Path.read_bytes
        monkeypatch.setattr(
            helper.os,
            "fsync",
            lambda descriptor: (calls.append("sync"), real_fsync(descriptor))[1],
        )
        monkeypatch.setattr(
            helper.os,
            "posix_fadvise",
            lambda _descriptor, _start, _length, advice: calls.append(f"advice {advice}"),
        )
        monkeypatch.setattr(
            Path, "read_bytes", lambda path: (calls.append("read"), real_read_bytes(path))[1]
        )
        helper.write_and_sync(bench.paths.boot_file.with_name("new"), b"whole")
        assert calls == ["sync", f"advice {os.POSIX_FADV_DONTNEED}", "read"]

    def test_no_backup_means_no_write(self, bench, monkeypatch):
        def fail(*_arguments):
            raise OSError(30, "Read-only file system")

        monkeypatch.setattr(helper, "keep_backups", fail)
        assert bench.write().state == HelperState.FAILED
        assert bench.read_boot_folder() == {"config.txt": ZERO_W_BOOT_FILE}


class TestStatus:
    def test_the_agents_user_can_read_it(self, bench):
        bench.write()
        status_file = bench.paths.folder.status_file(RequestedAction.WRITE)
        assert stat.S_IMODE(status_file.stat().st_mode) & 0o444 == 0o444


@pytest.fixture
def reboots(monkeypatch) -> list[list[str]]:
    ordered: list[list[str]] = []

    def run(command, **_options):
        if command[:2] == ["systemctl", "show"]:
            return subprocess.CompletedProcess(command, 0, stdout="inactive\n")
        ordered.append(command)
        return subprocess.CompletedProcess(command, 0)

    monkeypatch.setattr(helper.subprocess, "run", run)
    return ordered


class TestRebooting:
    def test_reboots_once_per_order(self, bench, reboots):
        assert bench.reboot().state == HelperState.REBOOTING
        assert reboots == [["systemctl", "reboot"]]
        assert bench.reboot().state == HelperState.REFUSED
        assert len(reboots) == 1

    def test_refuses_soon_after_a_boot(self, bench, reboots):
        bench.paths.uptime_file.write_text("45.2 10.0\n")
        status = bench.reboot()
        assert status.state == HelperState.REFUSED
        assert "45 s ago" in status.reason
        assert reboots == []

    @pytest.mark.parametrize("seconds_off", [-600, 600])
    def test_refuses_an_order_left_while_it_was_not_watching(self, bench, reboots, seconds_off):
        bench.ask(RequestedAction.REBOOT, "reboot-1")
        request = bench.paths.folder.request_file(RequestedAction.REBOOT)
        left_at = request.stat().st_mtime + seconds_off
        os.utime(request, (left_at, left_at))
        answer_request(bench.paths, RequestedAction.REBOOT, order_reboot)
        status = read_helper_status(bench.paths.folder, RequestedAction.REBOOT)
        assert status.state == HelperState.REFUSED
        assert reboots == []

    def test_refuses_while_packages_are_upgraded(self, bench, monkeypatch):
        ordered = []

        def run(command, **_options):
            if command[:2] == ["systemctl", "show"]:
                return subprocess.CompletedProcess(command, 0, stdout="activating\n")
            ordered.append(command)
            return subprocess.CompletedProcess(command, 0)

        monkeypatch.setattr(helper.subprocess, "run", run)
        assert bench.reboot().state == HelperState.REFUSED
        assert ordered == []

    def test_a_reboot_never_writes_the_boot_file(self, bench, reboots):
        bench.reboot()
        assert bench.read_boot_folder() == {"config.txt": ZERO_W_BOOT_FILE}
