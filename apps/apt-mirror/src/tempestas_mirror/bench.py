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
    compose_packages_index,
    compose_release_file,
)
from tempestas_mirror.sync import SERVED_FOLDER, MirrorRefusal, MirrorSettings

BENCH_FOLDER = "bench"
ROOT_USER_ID = 0


def find_bench_folder(settings: MirrorSettings) -> Path:
    return settings.state_folder / SERVED_FOLDER / BENCH_FOLDER


# The served folder belongs to the user the HTTP server runs as, so root never writes there.
def refuse_root() -> None:
    if os.geteuid() == ROOT_USER_ID:
        raise MirrorRefusal(
            "run it as the mirror's own user: sudo -u tempestas-mirror tempestas-mirror ..."
        )


def write_bench_index(bench_folder: Path) -> None:
    entries = [
        PoolEntry(package_file=package_file, filename=f"{POOL_FOLDER}/{package_file.name}")
        for package_file in sorted((bench_folder / POOL_FOLDER).glob("*.deb"))
    ]
    packages_index = compose_packages_index(entries)
    (bench_folder / PACKAGES_FILE).write_text(packages_index)
    (bench_folder / RELEASE_FILE).write_text(
        compose_release_file(packages_index, datetime.now(UTC))
    )


def add_bench_builds(settings: MirrorSettings, package_files: list[Path]) -> str:
    refuse_root()
    bench_folder = find_bench_folder(settings)
    pool = bench_folder / POOL_FOLDER
    pool.mkdir(parents=True, exist_ok=True)
    for package_file in package_files:
        shutil.copyfile(package_file, pool / package_file.name)
    write_bench_index(bench_folder)
    listed = ", ".join(package_file.name for package_file in package_files)
    return f"Added to the bench builds, unsigned: {listed}."


def clear_bench_builds(settings: MirrorSettings) -> str:
    refuse_root()
    shutil.rmtree(find_bench_folder(settings), ignore_errors=True)
    return "Removed every bench build."
