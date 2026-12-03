import hashlib
from datetime import UTC, datetime

import pytest

from conftest import build_package
from tempestas_mirror.apt_index import (
    IndexProblem,
    compose_release_file,
    hash_file,
    parse_stanzas,
    read_indexed_packages,
    require_listed_bytes,
)
from tempestas_mirror.release_index import write_release_index


def test_lists_each_package_under_its_release_in_the_pool(tmp_path):
    release_folder = tmp_path / "v0.1.0"
    release_folder.mkdir()
    package_file = build_package(release_folder, "tempestas-agent", "1.5.8")

    write_release_index(release_folder, "v0.1.0", [])

    [stanza] = parse_stanzas((release_folder / "Packages").read_text())
    assert stanza["Package"] == "tempestas-agent"
    assert stanza["Version"] == "1.5.8"
    assert stanza["Filename"] == "pool/v0.1.0/tempestas-agent_1.5.8_all.deb"
    assert stanza["SHA256"] == hash_file(package_file)
    assert stanza["Size"] == str(package_file.stat().st_size)
    assert stanza["Description"].startswith("a test package\nthat only")


def test_keeps_earlier_releases_and_the_bytes_they_already_carry(tmp_path):
    earlier_folder = tmp_path / "v0.1.0"
    earlier_folder.mkdir()
    build_package(earlier_folder, "tempestas-agent", "1.5.8")
    build_package(earlier_folder, "tempestas-server", "0.1.0")
    release_folder = tmp_path / "v0.1.1"
    release_folder.mkdir()
    build_package(release_folder, "tempestas-agent", "1.5.8")
    build_package(release_folder, "tempestas-server", "0.1.1")

    write_release_index(release_folder, "v0.1.1", [earlier_folder])

    filenames = [
        stanza["Filename"] for stanza in parse_stanzas((release_folder / "Packages").read_text())
    ]
    assert filenames == [
        "pool/v0.1.0/tempestas-agent_1.5.8_all.deb",
        "pool/v0.1.0/tempestas-server_0.1.0_all.deb",
        "pool/v0.1.1/tempestas-server_0.1.1_all.deb",
    ]


def test_release_file_lists_the_index_hash_and_architectures(tmp_path):
    index = (
        "Package: a\nVersion: 1\nArchitecture: all\n\nPackage: b\nVersion: 1\nArchitecture: arm64\n"
    )
    release_text = compose_release_file(index, datetime(2026, 12, 3, tzinfo=UTC))

    assert "Date: Thu, 03 Dec 2026 00:00:00 GMT" in release_text
    assert "Architectures: all arm64" in release_text
    require_listed_bytes(release_text, "Packages", index.encode())


def test_refuses_an_index_that_does_not_match_its_release(tmp_path):
    release_text = compose_release_file(
        "Package: a\nVersion: 1\nArchitecture: all\n", datetime.now(UTC)
    )
    with pytest.raises(IndexProblem, match="does not match"):
        require_listed_bytes(release_text, "Packages", b"Package: a\nVersion: 2\n")


def test_refuses_a_release_that_does_not_list_the_index():
    with pytest.raises(IndexProblem, match="does not list"):
        require_listed_bytes("Origin: tempestas\n", "Packages", b"")


@pytest.mark.parametrize(
    "filename",
    [
        "../../etc/passwd",
        "pool/../x.deb",
        "pool/v0.1.0/../../x.deb",
        "/pool/a.deb",
        "pool/v0.1.0/a.txt",
    ],
)
def test_refuses_an_index_naming_a_file_outside_the_pool(filename):
    digest = hashlib.sha256(b"").hexdigest()
    index = (
        "Package: a\nVersion: 1\nArchitecture: all\n"
        f"Filename: {filename}\nSize: 0\nSHA256: {digest}\n"
    )
    with pytest.raises(IndexProblem, match="outside the pool"):
        read_indexed_packages(index)


def make_release_folder(root, tag, packages, earlier_release_folders):
    release_folder = root / tag
    release_folder.mkdir()
    for name, version in packages:
        build_package(release_folder, name, version, build_note=tag)
    write_release_index(release_folder, tag, earlier_release_folders)
    return release_folder


def list_indexed_hashes(release_folder):
    return {
        stanza["Filename"]: stanza["SHA256"]
        for stanza in parse_stanzas((release_folder / "Packages").read_text())
    }


def test_a_rebuilt_version_takes_the_earlier_release_bytes_so_the_index_lists_every_file(
    tmp_path,
):
    earlier = make_release_folder(tmp_path, "v0.1.0", [("tempestas-agent", "1.5.8")], [])
    release = make_release_folder(
        tmp_path,
        "v0.1.1",
        [("tempestas-agent", "1.5.8"), ("tempestas-server", "0.1.1")],
        [earlier],
    )

    earlier_agent = earlier / "tempestas-agent_1.5.8_all.deb"
    assert (release / earlier_agent.name).read_bytes() == earlier_agent.read_bytes()
    indexed_hashes = set(list_indexed_hashes(release).values())
    assert {hash_file(package_file) for package_file in release.glob("*.deb")} <= indexed_hashes


def test_a_version_keeps_one_hash_as_the_kept_releases_move_on(tmp_path):
    first = make_release_folder(tmp_path, "v0.1.0", [("tempestas-agent", "1.5.8")], [])
    second = make_release_folder(
        tmp_path, "v0.1.1", [("tempestas-agent", "1.5.8"), ("tempestas-server", "0.1.1")], [first]
    )
    third = make_release_folder(
        tmp_path,
        "v0.1.2",
        [("tempestas-agent", "1.5.9"), ("tempestas-server", "0.1.2")],
        [first, second],
    )
    fourth = make_release_folder(
        tmp_path, "v0.1.3", [("tempestas-server", "0.1.3")], [second, third]
    )

    first_agent_hash = hash_file(first / "tempestas-agent_1.5.8_all.deb")
    assert list_indexed_hashes(fourth)["pool/v0.1.1/tempestas-agent_1.5.8_all.deb"] == (
        first_agent_hash
    )
