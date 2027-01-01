"""Composes the join command: the script a new machine runs to join this leader's system."""

import argparse
import hashlib
import re
from pathlib import Path

from tempestas_mirror.sync import MirrorRefusal, MirrorSettings, write_served_file

JOIN_COMMAND_FILE = "join"
SERVED_KEYRING_FILE = "tempestas-archive-keyring.gpg"
JOIN_SCRIPT = Path(__file__).with_name("join-command.sh")
# Both go into a script that root runs, so they hold nothing a shell would act on.
LAN_ADDRESS_PATTERN = re.compile(r"http://[A-Za-z0-9.-]+:[0-9]{1,5}", re.ASCII)


def add_join_command_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("leader_url", help="the leader's web address, as the LAN reaches it")
    parser.add_argument("mirror_url", help="this mirror's address, as the LAN reaches it")
    parser.add_argument("apt_source_script", type=Path, help="the installed apt-source.sh")


def write_join_command(settings: MirrorSettings, arguments: argparse.Namespace) -> str:
    keyring = read_keyring(settings.keyring)
    script = compose_join_command(
        leader_url=require_lan_address(arguments.leader_url),
        mirror_url=require_lan_address(arguments.mirror_url),
        archive_key_sha256=hashlib.sha256(keyring).hexdigest(),
        apt_source_script=arguments.apt_source_script.read_text(),
    )
    write_served_file(settings, SERVED_KEYRING_FILE, keyring)
    write_served_file(settings, JOIN_COMMAND_FILE, script.encode())
    return f"Serving the join command for {arguments.leader_url}."


def read_keyring(keyring: Path) -> bytes:
    try:
        return keyring.read_bytes()
    except OSError as problem:
        raise MirrorRefusal(f"The release key cannot be read from {keyring}: {problem}") from None


def require_lan_address(address: str) -> str:
    if not LAN_ADDRESS_PATTERN.fullmatch(address):
        raise MirrorRefusal(f"{address!r} is not an http address with a plain name and a port.")
    return address


# A shell reads a brace group to its end before running it, so a cut-short download runs nothing.
def compose_join_command(
    leader_url: str, mirror_url: str, archive_key_sha256: str, apt_source_script: str
) -> str:
    return f"""#!/bin/sh
# Joins this machine to the tempestas system led by {leader_url}.
{{
LEADER_URL={leader_url}
MIRROR_URL={mirror_url}
ARCHIVE_KEY_URL={mirror_url}/{SERVED_KEYRING_FILE}
ARCHIVE_KEY_SHA256={archive_key_sha256}

{apt_source_script}
{JOIN_SCRIPT.read_text()}
join_this_machine "$@"
exit 0
}}
"""
