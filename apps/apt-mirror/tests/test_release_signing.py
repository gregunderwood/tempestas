import os
import subprocess
from pathlib import Path

from conftest import SigningKey, build_package
from tempestas_mirror.release_index import write_release_index

REPOSITORY_ROOT = Path(__file__).resolve().parents[3]


def export_key(signing_key: SigningKey, export_option: str) -> str:
    return subprocess.run(
        ["gpg", "--batch", "--armor", export_option],
        check=True,
        capture_output=True,
        text=True,
        env={**os.environ, "GNUPGHOME": str(signing_key.gnupg_home)},
    ).stdout


def run_release_tool(*arguments: str, environment: dict[str, str] | None = None):
    return subprocess.run(
        ["bash", *arguments],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        text=True,
        env={**os.environ, **(environment or {})},
    )


def test_a_release_that_rebuilds_an_earlier_version_signs_and_verifies(tmp_path, release_key):
    earlier = tmp_path / "v0.1.0"
    earlier.mkdir()
    build_package(earlier, "tempestas-agent", "1.5.8", build_note="first build")
    release = tmp_path / "v0.1.1"
    release.mkdir()
    build_package(release, "tempestas-agent", "1.5.8", build_note="rebuilt")
    build_package(release, "tempestas-server", "0.1.1")
    public_key = tmp_path / "release-key.asc"
    public_key.write_text(export_key(release_key, "--export"))

    write_release_index(release, "v0.1.1", [earlier])
    written_sums = run_release_tool(
        "-c", 'source tools/lib/release-files.sh && write_release_sums "$1"', "-", str(release)
    )
    signed = run_release_tool(
        "tools/sign-release.sh",
        str(release),
        str(public_key),
        environment={"RELEASE_SIGNING_KEY": export_key(release_key, "--export-secret-keys")},
    )

    assert written_sums.returncode == 0, written_sums.stderr
    assert signed.returncode == 0, signed.stdout + signed.stderr
    assert "Every package is in Packages." in signed.stdout
