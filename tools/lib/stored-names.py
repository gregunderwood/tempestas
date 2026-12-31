"""stored-names.py <audit|fingerprints|lines-that-say-box>

Run as root on an installed machine. audit prints what is searched for a stored name that says box, and each one found.
fingerprints prints every stored setting's name with a digest of its value, so two runs can be compared.
lines-that-say-box prints the lines of its input that say it. Names are printed, never values.
"""

import hashlib
import json
import os
import re
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

OTHER_WORDS_WITH_BOX = re.compile(r"(?:sand|check|busy)box", re.IGNORECASE)
SETTING_LINE = re.compile(r"^\s*([A-Za-z_][\w.-]*)\s*=(.*)$")
SETTINGS_FOLDER = Path("/etc/tempestas")
MIRROR_SETTINGS = Path("/etc/default/tempestas-mirror")
OTHER_SETTINGS_FILES = (
    "/etc/mosquitto/conf.d/tempestas.conf",
    "/etc/apt/sources.list.d/tempestas.sources",
    "/var/lib/mosquitto/dynamic-security.json",
    "/var/lib/tempestas/agent/node-config.json",
)
SEARCHED_FOLDERS = ("/etc", "/var/lib", "/var/log", "/var/backups", "/opt", "/usr/lib/tempestas", "/home", "/root")
# What npm's packages call their own files is not tempestas's to name.
FOLDERS_NOT_OURS = {"node_modules"}
OUR_UNITS = ("tempestas*", "mosquitto*")


def main() -> int:
    modes = {
        "audit": print_audit,
        "fingerprints": print_fingerprints,
        "lines-that-say-box": print_lines_that_say_box,
    }
    modes[sys.argv[1]]()
    return 0


def says_box(name: str) -> bool:
    return "box" in OTHER_WORDS_WITH_BOX.sub("", name).lower()


def print_lines_that_say_box() -> None:
    sys.stdout.writelines(line for line in sys.stdin if says_box(line))


def print_audit() -> None:
    searches = {
        "settings keys": [name for name, _ in read_settings_lines()],
        "files and folders": list(list_our_paths()),
        "units": list_our_units(),
        "package questions": [name for name, _ in read_package_answers()],
        "keys in state files": sorted(set(list_state_document_keys())),
    }
    for kind, names in searches.items():
        found = [name for name in names if says_box(name)]
        print(f"searched  {kind}: {len(names)} looked at, {len(found) or 'none'} found")
        for name in found:
            print(f"found  {name}")


def print_fingerprints() -> None:
    for name, value in [*read_settings_lines(), *read_settings_files(), *read_package_answers()]:
        print(f"{hashlib.sha256(value.encode()).hexdigest()}  {name}")


def list_environment_files() -> list[Path]:
    return [*sorted(SETTINGS_FOLDER.iterdir()), *(file for file in [MIRROR_SETTINGS] if file.exists())]


def read_settings_lines() -> Iterator[tuple[str, str]]:
    for file in list_environment_files():
        for line in file.read_text().splitlines():
            if setting := SETTING_LINE.match(line):
                yield f"{setting[1]} in {file}", setting[2]


def read_settings_files() -> Iterator[tuple[str, str]]:
    for file in [*list_environment_files(), *map(Path, OTHER_SETTINGS_FILES)]:
        if file.exists():
            status = file.stat()
            yield f"the whole of {file}", f"{status.st_mode} {status.st_uid} {status.st_gid} {file.read_text()}"


def read_package_answers() -> Iterator[tuple[str, str]]:
    owners = read_command("debconf-show", "--listowners").split()
    for owner in sorted(owner for owner in owners if owner.startswith("tempestas")):
        # debconf lists them in an order that changes, each with a * once it was asked.
        for line in sorted(read_command("debconf-show", owner).splitlines()):
            question, _, answer = line.lstrip("* ").partition(":")
            yield f"the answer to {question}", f"{line.startswith('*')} {answer}"


def list_our_paths() -> Iterator[str]:
    for searched_folder in SEARCHED_FOLDERS:
        for folder, folder_names, file_names in os.walk(searched_folder):
            folder_names[:] = [name for name in folder_names if name not in FOLDERS_NOT_OURS]
            for name in [*folder_names, *file_names]:
                path = f"{folder}/{name}"
                if "tempestas" in path:
                    yield path


def list_our_units() -> list[str]:
    listed = read_command("systemctl", "list-unit-files", "--no-legend", "--no-pager", *OUR_UNITS)
    return [line.split()[0] for line in listed.splitlines()]


def list_state_document_keys() -> Iterator[str]:
    for folder in Path("/var/lib").glob("tempestas*"):
        for file in folder.rglob("*.json"):
            for key in list_keys(json.loads(file.read_text())):
                yield f'"{key}" in {file}'


def list_keys(document: object) -> Iterator[str]:
    if isinstance(document, dict):
        yield from document
        document = list(document.values())
    if isinstance(document, list):
        for part in document:
            yield from list_keys(part)


def read_command(*command: str) -> str:
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout


if __name__ == "__main__":
    sys.exit(main())
