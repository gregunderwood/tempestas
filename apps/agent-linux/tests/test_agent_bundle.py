"""A bundle built by the deploy installs against a venv the hand deploy built from the same lock."""

from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path

from release_fixtures import NEW_RELEASE, make_layout, record_venv_requirements
from tempestas_agent.release_installer import ReleaseInstaller

APP_DIRECTORY = Path(__file__).resolve().parents[1]
REPOSITORY = APP_DIRECTORY.parents[1]
MANIFEST_URL = f"http://localhost/api/agent-releases/agent-linux/{NEW_RELEASE}/manifest.json"
DEV_ONLY_DEPENDENCIES = ("ruff", "pytest")


def build_bundle(bundle_directory: Path) -> None:
    script = """
        source "$1/apps/agent-linux/agent-files.sh"
        source "$1/tools/lib/agent-bundle.sh"
        mkdir -p "$2/files"
        copy_agent_files "$1" agent-linux "$2/files" "$3"
        write_bundle_manifest "$2" agent-linux "$3"
    """
    subprocess.run(
        ["bash", "-c", script, "bash", str(REPOSITORY), str(bundle_directory), NEW_RELEASE],
        check=True,
    )


def record_requirements_as_the_hand_deploy_does() -> bytes:
    script = """
        source "$1/apps/agent-linux/agent-files.sh"
        REQUIREMENTS="$(print_linux_agent_requirements "$1/apps/agent-linux")"
        printf '%s\\n' "$REQUIREMENTS"
    """
    return subprocess.run(
        ["bash", "-c", script, "bash", str(REPOSITORY)], check=True, capture_output=True
    ).stdout


def serve_bundle_from(bundle_directory: Path):
    bundle_url = MANIFEST_URL.removesuffix("manifest.json")

    def fetch(url: str) -> bytes:
        return (bundle_directory / url.removeprefix(bundle_url)).read_bytes()

    return fetch


def test_the_bundle_ships_the_runtime_requirements_the_hand_deploy_builds_the_venv_from(tmp_path):
    build_bundle(tmp_path)

    bundled_requirements = (tmp_path / "files" / "requirements.txt").read_text()

    assert bundled_requirements.encode() == record_requirements_as_the_hand_deploy_does()
    assert "paho-mqtt==" in bundled_requirements
    for dependency in DEV_ONLY_DEPENDENCIES:
        assert f"{dependency}==" not in bundled_requirements


def test_a_bundle_from_the_deploy_installs_beside_a_venv_built_from_the_same_lock(tmp_path):
    bundle_directory = tmp_path / "bundle"
    build_bundle(bundle_directory)
    home = tmp_path / "home"
    layout = make_layout(home, venv_requirements=None)
    record_venv_requirements(home, record_requirements_as_the_hand_deploy_does())
    manifest = (bundle_directory / "manifest.json").read_bytes()
    command = {
        "id": "update-1",
        "version": NEW_RELEASE,
        "manifestUrl": MANIFEST_URL,
        "manifestSha256": hashlib.sha256(manifest).hexdigest(),
    }

    ReleaseInstaller(layout, fetch=serve_bundle_from(bundle_directory)).install(
        command, lambda state: None
    )

    assert layout.read_current_release() == NEW_RELEASE
