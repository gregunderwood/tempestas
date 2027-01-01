"""Copies the newest signed release into the mirror, checks every file, then serves it."""

import hashlib
import http.client
import json
import os
import shutil
import subprocess
import tempfile
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import BinaryIO

from tempestas_mirror.apt_index import (
    PACKAGES_FILE,
    POOL_FOLDER,
    SIGNED_RELEASE_FILE,
    IndexedPackage,
    IndexProblem,
    hash_file,
    read_indexed_packages,
    read_release_date,
    require_listed_bytes,
)
from tempestas_mirror.releases import (
    RELEASE_TAG_PATTERN,
    PublishedRelease,
    choose_release_to_serve,
    find_release,
    is_final_tag,
    parse_releases,
)

DEFAULT_STATE_FOLDER = "/var/lib/tempestas-mirror"
DEFAULT_KEYRING = "/usr/share/keyrings/tempestas-archive-keyring.gpg"
DEFAULT_RELEASES_URL = "https://api.github.com/repos/gregunderwood/tempestas/releases?per_page=100"
DEFAULT_DOWNLOADS_URL = "https://github.com/gregunderwood/tempestas/releases/download/"
SERVED_FOLDER = "www"
RELEASE_LINK = "release"
STORE_FOLDER = "store"
GENERATIONS_FOLDER = "generations"
INCOMING_FOLDER = "incoming"
RELEASE_NOTES_FILE = "release-notes.json"
RELEASE_NOTES_CHARACTER_LIMIT = 64 * 1024
USER_AGENT = "tempestas-mirror"
DOWNLOAD_TIMEOUT_SECONDS = 120
DOWNLOAD_CHUNK_BYTES = 1024 * 1024
RELEASES_LIST_BYTE_LIMIT = 16 * 1024 * 1024
INDEX_FILE_BYTE_LIMIT = 4 * 1024 * 1024
GENERATION_ID_LENGTH = 12
ENABLED_VALUES = {"yes", "true", "1"}
# A temporary file starts private; what the mirror serves is public.
SERVED_FILE_MODE = 0o644

Download = Callable[[str, Path, int], None]


class MirrorRefusal(Exception):
    """A release the mirror will not serve; it keeps serving the one it had."""


class DownloadFailure(Exception):
    """GitHub could not be reached; the mirror keeps serving what it had and tries again later."""


@dataclass(frozen=True)
class MirrorSettings:
    state_folder: Path
    keyring: Path
    releases_url: str
    downloads_url: str
    should_serve_prereleases: bool


def read_settings(environment: dict[str, str]) -> MirrorSettings:
    return MirrorSettings(
        state_folder=Path(environment.get("TEMPESTAS_MIRROR_STATE", DEFAULT_STATE_FOLDER)),
        keyring=Path(environment.get("TEMPESTAS_MIRROR_KEYRING", DEFAULT_KEYRING)),
        releases_url=environment.get("TEMPESTAS_MIRROR_RELEASES_URL", DEFAULT_RELEASES_URL),
        downloads_url=environment.get("TEMPESTAS_MIRROR_DOWNLOADS_URL", DEFAULT_DOWNLOADS_URL),
        should_serve_prereleases=environment.get("TEMPESTAS_MIRROR_PRERELEASES", "no").lower()
        in ENABLED_VALUES,
    )


def copy_at_most(source: BinaryIO, destination: BinaryIO, byte_limit: int, url: str) -> int:
    copied = 0
    while chunk := source.read(DOWNLOAD_CHUNK_BYTES):
        copied += len(chunk)
        if copied > byte_limit:
            raise MirrorRefusal(f"{url} is larger than the {byte_limit} bytes expected of it.")
        destination.write(chunk)
    return copied


# A connection that drops early ends the body without an error, so the promised length is checked.
def require_whole_body(response: http.client.HTTPResponse, copied: int, url: str) -> None:
    promised = response.headers.get("Content-Length")
    if promised is not None and promised.isdigit() and copied < int(promised):
        raise DownloadFailure(f"Could not download {url}: got {copied} of {promised} bytes.")


def download_over_http(url: str, destination: Path, byte_limit: int) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with (
            urllib.request.urlopen(request, timeout=DOWNLOAD_TIMEOUT_SECONDS) as response,
            destination.open("wb") as stream,
        ):
            copied = copy_at_most(response, stream, byte_limit, url)
            require_whole_body(response, copied, url)
    except (OSError, http.client.HTTPException) as problem:
        raise DownloadFailure(f"Could not download {url}: {problem}") from problem


def require_release_download(settings: MirrorSettings, url: str) -> str:
    if not url.startswith(settings.downloads_url):
        raise MirrorRefusal(f"{url} is not under {settings.downloads_url}, where releases are.")
    return url


def read_signed_release(signed_release: Path, keyring: Path) -> str:
    completed = subprocess.run(
        ["gpgv", "--keyring", str(keyring.resolve()), "--output", "-", str(signed_release)],
        capture_output=True,
    )
    if completed.returncode != 0:
        raise MirrorRefusal(
            f"{SIGNED_RELEASE_FILE} is not signed by the release key in {keyring}:\n"
            f"{completed.stderr.decode(errors='replace').strip()}"
        )
    return completed.stdout.decode()


def read_pool_tag(package: IndexedPackage) -> str:
    path_parts = package.filename.split("/")
    if len(path_parts) != 3 or not RELEASE_TAG_PATTERN.fullmatch(path_parts[1]):
        raise MirrorRefusal(f"{package.filename} does not name the release it comes from.")
    return path_parts[1]


def find_asset_url(
    settings: MirrorSettings, releases: list[PublishedRelease], package: IndexedPackage
) -> str:
    tag = read_pool_tag(package)
    file_name = package.filename.rsplit("/", 1)[1]
    release = find_release(releases, tag)
    if release is None or file_name not in release.asset_urls:
        raise MirrorRefusal(f"{package.filename} is listed, but release {tag} has no such file.")
    return require_release_download(settings, release.asset_urls[file_name])


def matches_index(path: Path, package: IndexedPackage) -> bool:
    return (
        path.is_file() and path.stat().st_size == package.size and hash_file(path) == package.sha256
    )


def store_package(
    settings: MirrorSettings,
    releases: list[PublishedRelease],
    package: IndexedPackage,
    download: Download,
) -> Path:
    stored = settings.state_folder / STORE_FOLDER / package.filename
    if matches_index(stored, package):
        return stored
    stored.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=stored.parent, delete=False) as incoming:
        incoming_path = Path(incoming.name)
    try:
        download(find_asset_url(settings, releases, package), incoming_path, package.size)
        if not matches_index(incoming_path, package):
            raise MirrorRefusal(
                f"{package.filename} does not match the hash Packages gives for it."
            )
        incoming_path.chmod(SERVED_FILE_MODE)
        os.replace(incoming_path, stored)
    finally:
        incoming_path.unlink(missing_ok=True)
    return stored


def name_generation(signed_release_bytes: bytes) -> str:
    return hashlib.sha256(signed_release_bytes).hexdigest()[:GENERATION_ID_LENGTH]


def build_generation(
    settings: MirrorSettings,
    generation_id: str,
    incoming: Path,
    stored_packages: dict[str, Path],
) -> Path:
    generation = settings.state_folder / GENERATIONS_FOLDER / generation_id
    shutil.rmtree(generation, ignore_errors=True)
    generation.mkdir(parents=True)
    for index_file in (SIGNED_RELEASE_FILE, PACKAGES_FILE):
        shutil.copy2(incoming / index_file, generation / index_file)
    for filename, stored in stored_packages.items():
        served = generation / filename
        served.parent.mkdir(parents=True, exist_ok=True)
        os.link(stored, served)
    return generation


# A new link renamed over the old one, so apt never sees half a release.
def serve_generation(settings: MirrorSettings, generation: Path) -> None:
    served_folder = settings.state_folder / SERVED_FOLDER
    served_folder.mkdir(parents=True, exist_ok=True)
    next_link = served_folder / f".{RELEASE_LINK}.next"
    next_link.unlink(missing_ok=True)
    next_link.symlink_to(os.path.relpath(generation, served_folder))
    os.replace(next_link, served_folder / RELEASE_LINK)


# Renamed into place, so a reader never sees half a file.
def write_served_file(settings: MirrorSettings, file_name: str, content: bytes) -> None:
    served_folder = settings.state_folder / SERVED_FOLDER
    served_folder.mkdir(parents=True, exist_ok=True)
    partial_file = served_folder / f".{file_name}.next"
    partial_file.write_bytes(content)
    partial_file.chmod(SERVED_FILE_MODE)
    os.replace(partial_file, served_folder / file_name)


def to_json_file(content: dict) -> bytes:
    return (json.dumps(content, indent=2) + "\n").encode()


# Unsigned, as GitHub gave them: the machine shows them as text and installs nothing on their word.
def write_release_notes(settings: MirrorSettings, release: PublishedRelease) -> None:
    release_notes = {
        "tag": release.tag,
        "notes": release.notes[:RELEASE_NOTES_CHARACTER_LIMIT],
        "publishedAt": release.published_at,
    }
    write_served_file(settings, RELEASE_NOTES_FILE, to_json_file(release_notes))


def find_served_generation(settings: MirrorSettings) -> Path | None:
    link = settings.state_folder / SERVED_FOLDER / RELEASE_LINK
    return link.resolve() if link.is_symlink() else None


def remove_empty_folders(root: Path) -> None:
    for folder in sorted(root.rglob("*"), reverse=True):
        if folder.is_dir() and not any(folder.iterdir()):
            folder.rmdir()


def remove_unserved_files(settings: MirrorSettings, stored_packages: dict[str, Path]) -> None:
    served_generation = find_served_generation(settings)
    for generation in (settings.state_folder / GENERATIONS_FOLDER).iterdir():
        if generation.resolve() != served_generation:
            shutil.rmtree(generation)
    kept = {stored.resolve() for stored in stored_packages.values()}
    store = settings.state_folder / STORE_FOLDER
    for stored in store.rglob("*.deb"):
        if stored.resolve() not in kept:
            stored.unlink()
    remove_empty_folders(store)


def fetch_index(
    settings: MirrorSettings, release: PublishedRelease, incoming: Path, download: Download
) -> None:
    shutil.rmtree(incoming, ignore_errors=True)
    incoming.mkdir(parents=True)
    for index_file in (SIGNED_RELEASE_FILE, PACKAGES_FILE):
        url = require_release_download(settings, release.asset_urls[index_file])
        download(url, incoming / index_file, INDEX_FILE_BYTE_LIMIT)


def check_index(incoming: Path, keyring: Path) -> tuple[str, list[IndexedPackage]]:
    verified_release = read_signed_release(incoming / SIGNED_RELEASE_FILE, keyring)
    packages_bytes = (incoming / PACKAGES_FILE).read_bytes()
    try:
        require_listed_bytes(verified_release, PACKAGES_FILE, packages_bytes)
        return verified_release, read_indexed_packages(packages_bytes.decode())
    except IndexProblem as problem:
        raise MirrorRefusal(str(problem)) from problem


# The Releases list is not signed, so the signed index must name the release it was chosen as.
def require_index_of_release(packages: list[IndexedPackage], tag: str) -> None:
    if not any(package.filename.startswith(f"{POOL_FOLDER}/{tag}/") for package in packages):
        raise MirrorRefusal(
            f"the signed Packages lists nothing from {tag}, so it is not its index."
        )


def require_final_releases_only(settings: MirrorSettings, packages: list[IndexedPackage]) -> None:
    if settings.should_serve_prereleases:
        return
    for package in packages:
        if not is_final_tag(read_pool_tag(package)):
            raise MirrorRefusal(
                f"{package.filename} comes from a pre-release, which this mirror does not serve."
            )


def read_served_release_date(settings: MirrorSettings) -> datetime | None:
    served_generation = find_served_generation(settings)
    if served_generation is None:
        return None
    try:
        served_release = read_signed_release(
            served_generation / SIGNED_RELEASE_FILE, settings.keyring
        )
        return read_release_date(served_release)
    except (MirrorRefusal, IndexProblem, FileNotFoundError):
        return None


def require_no_older_than_served(settings: MirrorSettings, verified_release: str, tag: str) -> None:
    served_date = read_served_release_date(settings)
    try:
        signed_date = read_release_date(verified_release)
    except IndexProblem as problem:
        raise MirrorRefusal(str(problem)) from problem
    if served_date is not None and signed_date < served_date:
        served_link = settings.state_folder / SERVED_FOLDER / RELEASE_LINK
        raise MirrorRefusal(
            f"{tag}'s index was signed before the one served now, so it would take the mirror "
            f"back. To go back on purpose, remove {served_link} and sync again."
        )


def sync_mirror(settings: MirrorSettings, download: Download = download_over_http) -> str:
    releases_list = settings.state_folder / INCOMING_FOLDER / "releases.json"
    releases_list.parent.mkdir(parents=True, exist_ok=True)
    download(settings.releases_url, releases_list, RELEASES_LIST_BYTE_LIMIT)
    releases = parse_releases(releases_list.read_text())
    release = choose_release_to_serve(releases, settings.should_serve_prereleases)
    if release is None:
        return "No published release carries an apt index yet, so there is nothing to serve."

    incoming = settings.state_folder / INCOMING_FOLDER / release.tag
    fetch_index(settings, release, incoming, download)
    generation_id = name_generation((incoming / SIGNED_RELEASE_FILE).read_bytes())
    if (
        find_served_generation(settings)
        == (settings.state_folder / GENERATIONS_FOLDER / generation_id).resolve()
    ):
        write_release_notes(settings, release)
        return f"Already serving {release.tag}."

    verified_release, packages = check_index(incoming, settings.keyring)
    require_index_of_release(packages, release.tag)
    require_final_releases_only(settings, packages)
    require_no_older_than_served(settings, verified_release, release.tag)
    stored_packages = {
        package.filename: store_package(settings, releases, package, download)
        for package in packages
    }
    generation = build_generation(settings, generation_id, incoming, stored_packages)
    serve_generation(settings, generation)
    write_release_notes(settings, release)
    remove_unserved_files(settings, stored_packages)
    shutil.rmtree(incoming)
    return (
        f"Serving {release.tag}: {len(packages)} packages, each checked against its signed index."
    )
