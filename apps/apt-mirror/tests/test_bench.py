import os

import pytest

from conftest import build_package
from tempestas_mirror.apt_index import parse_stanzas, require_listed_bytes
from tempestas_mirror.bench import add_bench_builds, clear_bench_builds
from tempestas_mirror.sync import MirrorRefusal


def test_serves_bench_builds_with_their_own_unsigned_index(tmp_path, settings):
    package_file = build_package(tmp_path, "tempestas-agent", "1.5.9~dev+abc1234")

    add_bench_builds(settings, [package_file])

    bench_folder = settings.state_folder / "www" / "bench"
    packages_bytes = (bench_folder / "Packages").read_bytes()
    [stanza] = parse_stanzas(packages_bytes.decode())
    assert stanza["Filename"] == "pool/tempestas-agent_1.5.9~dev+abc1234_all.deb"
    assert (bench_folder / stanza["Filename"]).is_file()
    require_listed_bytes((bench_folder / "Release").read_text(), "Packages", packages_bytes)
    assert not (bench_folder / "InRelease").exists()


def test_clearing_removes_every_bench_build(tmp_path, settings):
    add_bench_builds(settings, [build_package(tmp_path, "tempestas-agent", "1.5.9~dev")])

    clear_bench_builds(settings)

    assert not (settings.state_folder / "www" / "bench").exists()


def test_refuses_to_run_as_root(tmp_path, settings, monkeypatch):
    monkeypatch.setattr(os, "geteuid", lambda: 0)

    with pytest.raises(MirrorRefusal, match="as the mirror's own user"):
        add_bench_builds(settings, [build_package(tmp_path, "tempestas-agent", "1.5.9~dev")])
    with pytest.raises(MirrorRefusal, match="as the mirror's own user"):
        clear_bench_builds(settings)
    assert not (settings.state_folder / "www" / "bench").exists()
