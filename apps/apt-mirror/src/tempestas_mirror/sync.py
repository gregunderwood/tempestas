"""Copies the newest signed release into the mirror, checks every file, then serves it."""

import hashlib
import os
import shutil
import subprocess
import tempfile
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from tempestas_mirror.apt_index import (
    PACKAGES_FILE,
    SIGNED_RELEASE_FILE,
    IndexedPackage,
    IndexProblem,
    hash_file,
    read_indexed_packages,
    require_listed_bytes,
)
from tempestas_mirror.releases import (
    PublishedRelease,
    choose_release_to_serve,
    find_release,
    parse_releases,
)

DEFAULT_STATE_FOLDER = "/var/lib/tempestas-mirror"
DEFAULT_KEYRING = "/usr/share/keyrings/tempestas-archive-keyring.gpg"
DEFAULT_RELEASES_URL = "https://api.github.com/repos/gregunderwood/tempestas/releases?per_page=100"
SERVED_FOLDER = "www"
RELEASE_LINK = "release"
STORE_FOLDER = "store"
GENERATIONS_FOLDER = "generations"
INCOMING_FOLDER = "incoming"
USER_AGENT = "tempestas-mirror"
DOWNLOAD_TIMEOUT_SECONDS = 120
DOWNLOAD_CHUNK_BYTES = 1024 * 1024
GENERATION_ID_LENGTH = 12
ENABLED_VALUES = {"yes", "true", "1"}
# A temporary file starts private; what the mirror serves is public.
SERVED_FILE_MODE = 0o644

Download = Callable[[str, Path], None]


class MirrorRefusal(Exception):
    """A release the mirror will not serve; it keeps serving the one it had."""


@dataclass(frozen=True)
class MirrorSettings:
    state_folder: Path
    keyring: Path
    releases_url: str
    include_prereleases: bool


def read_settings(environment: dict[str, str]) -> MirrorSettings:
    return MirrorSettings(
        state_folder=Path(environment.get("TEMPESTAS_MIRROR_STATE", DEFAULT_STATE_FOLDER)),
        keyring=Path(environment.get("TEMPESTAS_MIRROR_KEYRING", DEFAULT_KEYRING)),
        releases_url=environment.get("TEMPESTAS_MIRROR_RELEASES_URL", DEFAULT_RELEASES_URL),
        include_prereleases=environment.get("TEMPESTAS_MIRROR_PRERELEASES", "no").lower()
        in ENABLED_VALUES,
    )


def download_over_http(url: str, destination: Path) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with (
        urllib.request.urlopen(request, timeout=DOWNLOAD_TIMEOUT_SECONDS) as response,
        destination.open("wb") as stream,
    ):
        shutil.copyfileobj(response, stream, DOWNLOAD_CHUNK_BYTES)


def read_signed_release(signed_release: Path, keyring: Path) -> str:
    verified = signed_release.with_suffix(".verified")
    completed = subprocess.run(
        [
            "gpgv",
            "--keyring",
            str(keyring.resolve()),
            "--output",
            str(verified),
            str(signed_release),
        ],
        capture_output=True,
        text=True,
    )
    if completed.returncode != 0:
        raise MirrorRefusal(
            f"{SIGNED_RELEASE_FILE} is not signed by the release key in {keyring}:\n"
            f"{completed.stderr.strip()}"
        )
    return verified.read_text()


def find_asset_url(releases: list[PublishedRelease], package: IndexedPackage) -> str:
    path_parts = package.filename.split("/")
    if len(path_parts) != 3:
        raise MirrorRefusal(f"{package.filename} does not name the release it comes from.")
    _, tag, file_name = path_parts
    release = find_release(releases, tag)
    if release is None or file_name not in release.asset_urls:
        raise MirrorRefusal(f"{package.filename} is listed, but release {tag} has no such file.")
    return release.asset_urls[file_name]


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
        download(find_asset_url(releases, package), incoming_path)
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


def find_served_generation(settings: MirrorSettings) -> Path | None:
    link = settings.state_folder / SERVED_FOLDER / RELEASE_LINK
    return link.resolve() if link.is_symlink() else None


def remove_unserved_files(settings: MirrorSettings, stored_packages: dict[str, Path]) -> None:
    served_generation = find_served_generation(settings)
    for generation in (settings.state_folder / GENERATIONS_FOLDER).iterdir():
        if generation.resolve() != served_generation:
            shutil.rmtree(generation)
    kept = {stored.resolve() for stored in stored_packages.values()}
    for stored in (settings.state_folder / STORE_FOLDER).rglob("*.deb"):
        if stored.resolve() not in kept:
            stored.unlink()


def fetch_index(release: PublishedRelease, incoming: Path, download: Download) -> None:
    shutil.rmtree(incoming, ignore_errors=True)
    incoming.mkdir(parents=True)
    for index_file in (SIGNED_RELEASE_FILE, PACKAGES_FILE):
        download(release.asset_urls[index_file], incoming / index_file)


def check_index(incoming: Path, keyring: Path) -> list[IndexedPackage]:
    verified_release = read_signed_release(incoming / SIGNED_RELEASE_FILE, keyring)
    packages_bytes = (incoming / PACKAGES_FILE).read_bytes()
    try:
        require_listed_bytes(verified_release, PACKAGES_FILE, packages_bytes)
        return read_indexed_packages(packages_bytes.decode())
    except IndexProblem as problem:
        raise MirrorRefusal(str(problem)) from problem


def sync_mirror(settings: MirrorSettings, download: Download = download_over_http) -> str:
    releases_list = settings.state_folder / INCOMING_FOLDER / "releases.json"
    releases_list.parent.mkdir(parents=True, exist_ok=True)
    download(settings.releases_url, releases_list)
    releases = parse_releases(releases_list.read_text())
    release = choose_release_to_serve(releases, settings.include_prereleases)
    if release is None:
        return "No published release carries an apt index yet, so there is nothing to serve."

    incoming = settings.state_folder / INCOMING_FOLDER / release.tag
    fetch_index(release, incoming, download)
    generation_id = name_generation((incoming / SIGNED_RELEASE_FILE).read_bytes())
    if (
        find_served_generation(settings)
        == (settings.state_folder / GENERATIONS_FOLDER / generation_id).resolve()
    ):
        return f"Already serving {release.tag}."

    packages = check_index(incoming, settings.keyring)
    stored_packages = {
        package.filename: store_package(settings, releases, package, download)
        for package in packages
    }
    generation = build_generation(settings, generation_id, incoming, stored_packages)
    serve_generation(settings, generation)
    remove_unserved_files(settings, stored_packages)
    shutil.rmtree(incoming)
    return (
        f"Serving {release.tag}: {len(packages)} packages, each checked against its signed index."
    )
