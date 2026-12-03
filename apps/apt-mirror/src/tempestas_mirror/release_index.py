"""Writes a release's Packages and Release, over its packages and those of earlier releases."""

from datetime import UTC, datetime
from pathlib import Path

from tempestas_mirror.apt_index import (
    PACKAGES_FILE,
    POOL_FOLDER,
    RELEASE_FILE,
    PoolEntry,
    write_packages_index,
    write_release_file,
)


def list_pool_entries(release_folder: Path, tag: str) -> list[PoolEntry]:
    return [
        PoolEntry(package_file=package_file, filename=f"{POOL_FOLDER}/{tag}/{package_file.name}")
        for package_file in sorted(release_folder.glob("*.deb"))
    ]


# Earlier releases come first, oldest first, so a version they already carry keeps their bytes.
def write_release_index(
    release_folder: Path, tag: str, earlier_release_folders: list[Path]
) -> None:
    entries = []
    for earlier_folder in earlier_release_folders:
        entries.extend(list_pool_entries(earlier_folder, earlier_folder.name))
    entries.extend(list_pool_entries(release_folder, tag))
    packages_index = write_packages_index(entries)
    (release_folder / PACKAGES_FILE).write_text(packages_index)
    (release_folder / RELEASE_FILE).write_text(
        write_release_file(packages_index, datetime.now(UTC))
    )
