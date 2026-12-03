import email.utils
import json
import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import pytest

from tempestas_mirror.apt_index import PACKAGES_FILE, RELEASE_FILE, SIGNED_RELEASE_FILE
from tempestas_mirror.release_index import write_release_index
from tempestas_mirror.sync import MirrorSettings, copy_at_most

FAKE_RELEASES_URL = "https://releases.invalid/list"
FAKE_DOWNLOAD_ROOT = "https://releases.invalid/download"
RELEASE_DATE_PATTERN = re.compile(r"^Date: .*$", re.MULTILINE)


def build_package(output_folder: Path, name: str, version: str, build_note: str = "") -> Path:
    package_root = output_folder / f"{name}-{version}-root"
    (package_root / "DEBIAN").mkdir(parents=True)
    (package_root / "usr" / "share" / name).mkdir(parents=True)
    (package_root / "usr" / "share" / name / "build-note").write_text(build_note)
    (package_root / "DEBIAN" / "control").write_text(
        f"Package: {name}\nVersion: {version}\nArchitecture: all\n"
        "Maintainer: tests <tests@tempestas.invalid>\nDescription: a test package\n"
        " that only the mirror's tests build.\n"
    )
    package_file = output_folder / f"{name}_{version}_all.deb"
    subprocess.run(
        ["dpkg-deb", "--root-owner-group", "--build", str(package_root), str(package_file)],
        check=True,
        capture_output=True,
    )
    shutil.rmtree(package_root)
    return package_file


@dataclass
class SigningKey:
    gnupg_home: Path
    keyring: Path

    def clearsign(self, release_folder: Path) -> None:
        subprocess.run(
            [
                "gpg",
                "--batch",
                "--yes",
                "--clearsign",
                "--output",
                str(release_folder / SIGNED_RELEASE_FILE),
                str(release_folder / RELEASE_FILE),
            ],
            check=True,
            capture_output=True,
            env={**os.environ, "GNUPGHOME": str(self.gnupg_home)},
        )


def make_signing_key(folder: Path, user_id: str) -> SigningKey:
    gnupg_home = folder / "gnupg"
    gnupg_home.mkdir(mode=0o700, parents=True)
    environment = {**os.environ, "GNUPGHOME": str(gnupg_home)}
    subprocess.run(
        [
            "gpg",
            "--batch",
            "--passphrase",
            "",
            "--quick-gen-key",
            user_id,
            "ed25519",
            "sign",
            "never",
        ],
        check=True,
        capture_output=True,
        env=environment,
    )
    keyring = folder / "keyring.gpg"
    subprocess.run(
        ["gpg", "--batch", "--yes", "--output", str(keyring), "--export"],
        check=True,
        capture_output=True,
        env=environment,
    )
    return SigningKey(gnupg_home=gnupg_home, keyring=keyring)


@pytest.fixture(scope="session")
def release_key(tmp_path_factory: pytest.TempPathFactory) -> SigningKey:
    return make_signing_key(tmp_path_factory.mktemp("release-key"), "release <r@tempestas.invalid>")


@pytest.fixture(scope="session")
def other_key(tmp_path_factory: pytest.TempPathFactory) -> SigningKey:
    return make_signing_key(tmp_path_factory.mktemp("other-key"), "other <o@tempestas.invalid>")


class FakeGitHub:
    """Serves releases the way the GitHub Releases API lists them, from folders on disk."""

    def __init__(self, root: Path):
        self.root = root
        self.releases: list[dict] = []
        self.downloaded_urls: list[str] = []

    def publish(self, tag: str, release_folder: Path, is_prerelease: bool = False) -> None:
        published = self.root / tag
        shutil.copytree(release_folder, published, dirs_exist_ok=True)
        self.releases.insert(
            0,
            {
                "tag_name": tag,
                "draft": False,
                "prerelease": is_prerelease,
                "assets": [
                    {
                        "name": asset.name,
                        "browser_download_url": f"{FAKE_DOWNLOAD_ROOT}/{tag}/{asset.name}",
                    }
                    for asset in sorted(published.iterdir())
                ],
            },
        )

    def withdraw(self, tag: str) -> None:
        self.releases = [release for release in self.releases if release["tag_name"] != tag]

    def download(self, url: str, destination: Path, byte_limit: int) -> None:
        self.downloaded_urls.append(url)
        if url == FAKE_RELEASES_URL:
            destination.write_text(json.dumps(self.releases))
            return
        published = self.root / url.removeprefix(f"{FAKE_DOWNLOAD_ROOT}/")
        with published.open("rb") as source, destination.open("wb") as stream:
            copy_at_most(source, stream, byte_limit, url)


@pytest.fixture
def fake_github(tmp_path: Path) -> FakeGitHub:
    return FakeGitHub(tmp_path / "github")


@pytest.fixture
def settings(tmp_path: Path, release_key: SigningKey) -> MirrorSettings:
    return MirrorSettings(
        state_folder=tmp_path / "mirror",
        keyring=release_key.keyring,
        releases_url=FAKE_RELEASES_URL,
        downloads_url=f"{FAKE_DOWNLOAD_ROOT}/",
        should_serve_prereleases=False,
    )


def make_release(
    folder: Path,
    tag: str,
    packages: list[tuple[str, str]],
    signing_key: SigningKey,
    earlier_release_folders: list[Path] | None = None,
    signed_on: datetime | None = None,
) -> Path:
    release_folder = folder / tag
    release_folder.mkdir(parents=True)
    for name, version in packages:
        build_package(release_folder, name, version, build_note=tag)
    write_release_index(release_folder, tag, earlier_release_folders or [])
    if signed_on is not None:
        set_release_date(release_folder, signed_on)
    signing_key.clearsign(release_folder)
    (release_folder / RELEASE_FILE).unlink()
    return release_folder


def set_release_date(release_folder: Path, signed_on: datetime) -> None:
    release_file = release_folder / RELEASE_FILE
    stated_date = f"Date: {email.utils.format_datetime(signed_on, usegmt=True)}"
    release_file.write_text(RELEASE_DATE_PATTERN.sub(stated_date, release_file.read_text()))


def read_served_packages(settings: MirrorSettings) -> str:
    return (settings.state_folder / "www" / "release" / PACKAGES_FILE).read_text()
