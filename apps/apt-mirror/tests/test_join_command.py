import argparse
import dataclasses
import hashlib
import os
import subprocess
from pathlib import Path

import pytest

from tempestas_mirror.join_command import write_join_command
from tempestas_mirror.sync import MirrorRefusal

APT_SOURCE_SCRIPT = Path(__file__).parents[3] / "packaging" / "apt-source" / "apt-source.sh"
LEADER_URL = "http://leader.local:7000"
MIRROR_URL = "http://leader.local:8642"
CODE = "7K3M-9QWX-2PRT"


def serve_join_command(settings, leader_url=LEADER_URL, mirror_url=MIRROR_URL) -> Path:
    write_join_command(
        settings,
        argparse.Namespace(
            leader_url=leader_url, mirror_url=mirror_url, apt_source_script=APT_SOURCE_SCRIPT
        ),
    )
    return settings.state_folder / "www"


def run_script(script: str, *arguments: str, identity: str = "0") -> subprocess.CompletedProcess:
    """Runs it as the box would, except that `id` says who runs it and nothing may be fetched."""
    preamble = f"id() {{ echo {identity}; }}\ncurl() {{ return 7; }}\n"
    return subprocess.run(
        ["dash", "-s", "--", *arguments],
        input=preamble + script,
        capture_output=True,
        text=True,
        env={"PATH": os.environ["PATH"]},
    )


def test_names_the_leader_and_the_key_this_mirror_trusts(settings):
    served_folder = serve_join_command(settings)

    script = (served_folder / "join").read_text()
    keyring = settings.keyring.read_bytes()
    assert f"\nLEADER_URL={LEADER_URL}\n" in script
    assert f"\nMIRROR_URL={MIRROR_URL}\n" in script
    assert f"\nARCHIVE_KEY_SHA256={hashlib.sha256(keyring).hexdigest()}\n" in script
    assert (served_folder / "tempestas-archive-keyring.gpg").read_bytes() == keyring
    assert {path.stat().st_mode & 0o777 for path in served_folder.iterdir()} == {0o644}


def test_follows_the_leader_to_a_new_name(settings):
    serve_join_command(settings)
    served_folder = serve_join_command(settings, leader_url="http://attic.local:7000")

    assert "LEADER_URL=http://attic.local:7000\n" in (served_folder / "join").read_text()


@pytest.mark.parametrize(
    "address",
    ["http://leader.local:7000;reboot", "http://$(reboot):7000", "http://leader.local", "", "a\nb"],
)
def test_refuses_an_address_a_shell_would_act_on(settings, address):
    with pytest.raises(MirrorRefusal):
        serve_join_command(settings, leader_url=address)
    with pytest.raises(MirrorRefusal):
        serve_join_command(settings, mirror_url=address)

    assert not (settings.state_folder / "www" / "join").exists()


def test_a_missing_key_is_a_refusal(settings):
    without_key = dataclasses.replace(settings, keyring=settings.state_folder / "gone.gpg")

    with pytest.raises(MirrorRefusal, match="release key cannot be read"):
        serve_join_command(without_key)


def test_a_download_cut_short_anywhere_runs_nothing(settings):
    script = (serve_join_command(settings) / "join").read_text()
    lines = script.splitlines(keepends=True)
    first_line_of_body = lines.index("{\n") + 1

    for line_count in range(first_line_of_body, len(lines) - 1, 5):
        completed = run_script("".join(lines[:line_count]), CODE)
        assert completed.returncode != 0
        assert "NOT JOINED" not in completed.stderr
        assert completed.stdout == ""


def test_a_person_who_is_not_root_is_told_so(settings):
    script = (serve_join_command(settings) / "join").read_text()

    completed = run_script(script, CODE, identity="1000")

    assert completed.returncode == 1
    assert "must run as root" in completed.stderr


@pytest.mark.parametrize(
    "arguments",
    [[], [""], ["7K3M-9QWX"], ["7K3M-9QWX-2PRU"], ["7K3M-9QWX-2PRT-0"], [CODE, CODE], ["$(id)"]],
)
def test_a_mistyped_code_changes_nothing(settings, arguments):
    script = (serve_join_command(settings) / "join").read_text()

    completed = run_script(script, *arguments)

    assert completed.returncode == 1
    assert "Nothing was changed." in completed.stderr
    assert "release key" not in completed.stdout


@pytest.mark.parametrize("code", [CODE, "7k3m9qwx2prt", "7K3M 9QWX 2PRT"])
def test_a_code_typed_any_way_is_taken_and_a_silent_mirror_keeps_it(settings, code):
    script = (serve_join_command(settings) / "join").read_text()

    completed = run_script(script, code)

    assert completed.returncode == 1
    assert "did not hand over its release key" in completed.stderr
    assert "The code was not used." in completed.stderr
    assert code not in completed.stderr + completed.stdout
