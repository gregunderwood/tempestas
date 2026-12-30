"""Writes and reads the flat apt repository a tempestas release carries."""

import email.utils
import hashlib
import re
import subprocess
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

PACKAGES_FILE = "Packages"
RELEASE_FILE = "Release"
SIGNED_RELEASE_FILE = "InRelease"
POOL_FOLDER = "pool"
REPOSITORY_LABEL = "tempestas"
HASH_CHUNK_BYTES = 1024 * 1024
POOL_FILENAME_PATTERN = re.compile(
    r"pool/(?:[A-Za-z0-9][A-Za-z0-9.+~_-]*/)?[A-Za-z0-9][A-Za-z0-9.+~_-]*\.deb"
)


class IndexProblem(Exception):
    """A Packages or Release file that does not say what a mirror or machine needs it to."""


@dataclass(frozen=True)
class PoolEntry:
    package_file: Path
    filename: str


@dataclass(frozen=True)
class IndexedPackage:
    name: str
    version: str
    architecture: str
    filename: str
    size: int
    sha256: str


def hash_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(HASH_CHUNK_BYTES):
            digest.update(chunk)
    return digest.hexdigest()


def read_control_fields(package_file: Path) -> str:
    completed = subprocess.run(
        ["dpkg-deb", "--field", str(package_file)], check=True, capture_output=True, text=True
    )
    return completed.stdout.rstrip("\n")


def parse_stanzas(text: str) -> list[dict[str, str]]:
    stanzas = []
    for block in re.split(r"\n\s*\n", text.strip()):
        stanza: dict[str, str] = {}
        field_name = None
        for line in block.splitlines():
            if line.startswith((" ", "\t")) and field_name:
                stanza[field_name] += "\n" + line.strip()
                continue
            field_name, _, value = line.partition(":")
            stanza[field_name] = value.strip()
        if stanza:
            stanzas.append(stanza)
    return stanzas


def identify_package(stanza: dict[str, str]) -> tuple[str, str, str]:
    return stanza["Package"], stanza["Version"], stanza["Architecture"]


def identify_package_file(package_file: Path) -> tuple[str, str, str]:
    return identify_package(parse_stanzas(read_control_fields(package_file))[0])


# The first entry for a package version wins, so a machine keeps the bytes it already installed.
def keep_first_of_each_version(entries: list[PoolEntry]) -> list[PoolEntry]:
    seen = set()
    kept = []
    for entry in entries:
        identity = identify_package_file(entry.package_file)
        if identity in seen:
            continue
        seen.add(identity)
        kept.append(entry)
    return kept


def describe_pool_entry(entry: PoolEntry) -> str:
    return (
        f"{read_control_fields(entry.package_file)}\n"
        f"Filename: {entry.filename}\n"
        f"Size: {entry.package_file.stat().st_size}\n"
        f"SHA256: {hash_file(entry.package_file)}\n"
    )


def compose_packages_index(entries: list[PoolEntry]) -> str:
    return "\n".join(describe_pool_entry(entry) for entry in keep_first_of_each_version(entries))


def compose_release_file(packages_index: str, generated_at: datetime) -> str:
    architectures = sorted({stanza["Architecture"] for stanza in parse_stanzas(packages_index)})
    encoded_index = packages_index.encode()
    return (
        f"Origin: {REPOSITORY_LABEL}\n"
        f"Label: {REPOSITORY_LABEL}\n"
        f"Date: {email.utils.format_datetime(generated_at, usegmt=True)}\n"
        f"Architectures: {' '.join(architectures)}\n"
        "SHA256:\n"
        f" {hashlib.sha256(encoded_index).hexdigest()} {len(encoded_index)} {PACKAGES_FILE}\n"
    )


def read_release_date(release_text: str) -> datetime:
    [stanza] = parse_stanzas(release_text)
    try:
        return email.utils.parsedate_to_datetime(stanza["Date"])
    except (KeyError, TypeError, ValueError) as problem:
        raise IndexProblem("the signed Release gives no date it was made.") from problem


def find_listed_hash(release_text: str, listed_name: str) -> tuple[str, int]:
    for stanza in parse_stanzas(release_text):
        for line in stanza.get("SHA256", "").splitlines():
            parts = line.split()
            if len(parts) == 3 and parts[2] == listed_name:
                return parts[0], int(parts[1])
    raise IndexProblem(f"the signed Release does not list {listed_name}.")


def require_listed_bytes(release_text: str, listed_name: str, content: bytes) -> None:
    expected_hash, expected_size = find_listed_hash(release_text, listed_name)
    if len(content) != expected_size or hashlib.sha256(content).hexdigest() != expected_hash:
        raise IndexProblem(
            f"{listed_name} does not match the hash the signed Release gives for it."
        )


def read_indexed_packages(packages_index: str) -> list[IndexedPackage]:
    packages = []
    for stanza in parse_stanzas(packages_index):
        filename = stanza.get("Filename", "")
        if not POOL_FILENAME_PATTERN.fullmatch(filename):
            raise IndexProblem(f"Packages names a file outside the pool: {filename!r}.")
        name, version, architecture = identify_package(stanza)
        packages.append(
            IndexedPackage(
                name=name,
                version=version,
                architecture=architecture,
                filename=filename,
                size=int(stanza["Size"]),
                sha256=stanza["SHA256"],
            )
        )
    return packages
