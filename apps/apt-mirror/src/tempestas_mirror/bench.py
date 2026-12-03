"""Branch builds added to the mirror by hand, served apart from the signed releases."""

import os
import shutil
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
from tempestas_mirror.sync import SERVED_FOLDER, MirrorSettings

BENCH_FOLDER = "bench"


def find_bench_folder(settings: MirrorSettings) -> Path:
    return settings.state_folder / SERVED_FOLDER / BENCH_FOLDER


# Run as root by hand, so the files are handed to whoever owns the mirror's state.
def give_to_mirror_owner(settings: MirrorSettings, path: Path) -> None:
    if os.geteuid() != 0:
        return
    owner = settings.state_folder.stat()
    for owned in (path, *path.rglob("*")):
        os.chown(owned, owner.st_uid, owner.st_gid)


def write_bench_index(bench_folder: Path) -> None:
    entries = [
        PoolEntry(package_file=package_file, filename=f"{POOL_FOLDER}/{package_file.name}")
        for package_file in sorted((bench_folder / POOL_FOLDER).glob("*.deb"))
    ]
    packages_index = write_packages_index(entries)
    (bench_folder / PACKAGES_FILE).write_text(packages_index)
    (bench_folder / RELEASE_FILE).write_text(write_release_file(packages_index, datetime.now(UTC)))


def add_bench_builds(settings: MirrorSettings, package_files: list[Path]) -> str:
    bench_folder = find_bench_folder(settings)
    pool = bench_folder / POOL_FOLDER
    pool.mkdir(parents=True, exist_ok=True)
    for package_file in package_files:
        shutil.copyfile(package_file, pool / package_file.name)
    write_bench_index(bench_folder)
    give_to_mirror_owner(settings, bench_folder)
    listed = ", ".join(package_file.name for package_file in package_files)
    return f"Added to the bench builds, unsigned: {listed}."


def clear_bench_builds(settings: MirrorSettings) -> str:
    shutil.rmtree(find_bench_folder(settings), ignore_errors=True)
    return "Removed every bench build."
