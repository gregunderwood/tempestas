"""Writes a release's Packages and Release, over its packages and those of earlier releases."""

import shutil
from datetime import UTC, datetime
from pathlib import Path

from tempestas_mirror.apt_index import (
    PACKAGES_FILE,
    POOL_FOLDER,
    RELEASE_FILE,
    PoolEntry,
    compose_packages_index,
    compose_release_file,
    identify_package_file,
)


def list_pool_entries(release_folder: Path, tag: str) -> list[PoolEntry]:
    return [
        PoolEntry(package_file=package_file, filename=f"{POOL_FOLDER}/{tag}/{package_file.name}")
        for package_file in sorted(release_folder.glob("*.deb"))
    ]


# Builds are not reproducible, so a version an earlier release carries keeps that release's bytes.
def adopt_earlier_bytes(release_folder: Path, earlier_release_folders: list[Path]) -> None:
    earlier_packages = {}
    for earlier_folder in earlier_release_folders:
        for package_file in sorted(earlier_folder.glob("*.deb")):
            earlier_packages.setdefault(identify_package_file(package_file), package_file)
    for package_file in sorted(release_folder.glob("*.deb")):
        earlier_package = earlier_packages.get(identify_package_file(package_file))
        if earlier_package is not None:
            shutil.copyfile(earlier_package, package_file)


# Earlier releases come first, oldest first, so a version they already carry keeps their entry.
def write_release_index(
    release_folder: Path, tag: str, earlier_release_folders: list[Path]
) -> None:
    adopt_earlier_bytes(release_folder, earlier_release_folders)
    entries = []
    for earlier_folder in earlier_release_folders:
        entries.extend(list_pool_entries(earlier_folder, earlier_folder.name))
    entries.extend(list_pool_entries(release_folder, tag))
    packages_index = compose_packages_index(entries)
    (release_folder / PACKAGES_FILE).write_text(packages_index)
    (release_folder / RELEASE_FILE).write_text(
        compose_release_file(packages_index, datetime.now(UTC))
    )
