import dataclasses
import shutil
import socket
import threading
from datetime import UTC, datetime

import pytest

from conftest import make_release, read_served_packages
from tempestas_mirror.apt_index import PACKAGES_FILE
from tempestas_mirror.sync import (
    DownloadFailure,
    MirrorRefusal,
    download_over_http,
    sync_mirror,
)


def list_served_files(settings):
    release_root = settings.state_folder / "www" / "release"
    return sorted(
        str(path.relative_to(release_root)) for path in release_root.rglob("*") if path.is_file()
    )


def test_serves_the_newest_release_with_every_package_it_lists(
    tmp_path, settings, fake_github, release_key
):
    first = make_release(tmp_path / "built", "v0.1.0", [("tempestas-agent", "1.0.0")], release_key)
    fake_github.publish("v0.1.0", first)
    second = make_release(
        tmp_path / "built", "v0.1.1", [("tempestas-agent", "1.1.0")], release_key, [first]
    )
    fake_github.publish("v0.1.1", second)

    message = sync_mirror(settings, fake_github.download)

    assert message.startswith("Serving v0.1.1: 2 packages")
    assert list_served_files(settings) == [
        "InRelease",
        "Packages",
        "pool/v0.1.0/tempestas-agent_1.0.0_all.deb",
        "pool/v0.1.1/tempestas-agent_1.1.0_all.deb",
    ]
    release_root = settings.state_folder / "www" / "release"
    assert {path.stat().st_mode & 0o777 for path in release_root.rglob("*.deb")} == {0o644}


def test_a_second_sync_downloads_no_package_again(tmp_path, settings, fake_github, release_key):
    fake_github.publish(
        "v0.1.0",
        make_release(tmp_path / "built", "v0.1.0", [("tempestas-agent", "1.0.0")], release_key),
    )
    sync_mirror(settings, fake_github.download)
    fake_github.downloaded_urls.clear()

    assert sync_mirror(settings, fake_github.download) == "Already serving v0.1.0."
    assert not any(url.endswith(".deb") for url in fake_github.downloaded_urls)


def test_drops_a_release_the_index_no_longer_lists(tmp_path, settings, fake_github, release_key):
    first = make_release(tmp_path / "built", "v0.1.0", [("tempestas-agent", "1.0.0")], release_key)
    fake_github.publish("v0.1.0", first)
    sync_mirror(settings, fake_github.download)
    fake_github.publish(
        "v0.1.1",
        make_release(tmp_path / "built", "v0.1.1", [("tempestas-agent", "1.1.0")], release_key),
    )

    sync_mirror(settings, fake_github.download)

    assert list_served_files(settings) == [
        "InRelease",
        "Packages",
        "pool/v0.1.1/tempestas-agent_1.1.0_all.deb",
    ]
    assert not list((settings.state_folder / "store").rglob("*1.0.0*"))
    assert not (settings.state_folder / "store" / "pool" / "v0.1.0").exists()
    assert len(list((settings.state_folder / "generations").iterdir())) == 1


def test_serves_a_pre_release_only_when_told(tmp_path, settings, fake_github, release_key):
    fake_github.publish(
        "v0.1.0-rc.1",
        make_release(
            tmp_path / "built", "v0.1.0-rc.1", [("tempestas-agent", "1.0.0")], release_key
        ),
        is_prerelease=True,
    )

    assert "nothing to serve" in sync_mirror(settings, fake_github.download)
    with_prereleases = dataclasses.replace(settings, should_serve_prereleases=True)
    assert sync_mirror(with_prereleases, fake_github.download).startswith("Serving v0.1.0-rc.1")


def publish_good_then_bad(tmp_path, settings, fake_github, release_key, signing_key):
    fake_github.publish(
        "v0.1.0",
        make_release(tmp_path / "built", "v0.1.0", [("tempestas-agent", "1.0.0")], release_key),
    )
    sync_mirror(settings, fake_github.download)
    bad = make_release(tmp_path / "built", "v0.1.1", [("tempestas-agent", "1.1.0")], signing_key)
    return bad


def flip_last_byte(file):
    original = file.read_bytes()
    changed = original[:-1] + bytes([original[-1] ^ 0xFF])
    assert changed != original
    file.write_bytes(changed)


def assert_still_serving_the_good_release(settings):
    assert "tempestas-agent_1.0.0" in read_served_packages(settings)
    assert "tempestas-agent_1.1.0" not in read_served_packages(settings)


def test_refuses_an_index_signed_by_another_key(
    tmp_path, settings, fake_github, release_key, other_key
):
    bad = publish_good_then_bad(tmp_path, settings, fake_github, release_key, other_key)
    fake_github.publish("v0.1.1", bad)

    with pytest.raises(MirrorRefusal, match="not signed by the release key"):
        sync_mirror(settings, fake_github.download)
    assert_still_serving_the_good_release(settings)


def test_refuses_a_changed_packages_file(tmp_path, settings, fake_github, release_key):
    bad = publish_good_then_bad(tmp_path, settings, fake_github, release_key, release_key)
    packages = bad / PACKAGES_FILE
    packages.write_text(packages.read_text().replace("1.1.0", "1.1.1", 1))
    fake_github.publish("v0.1.1", bad)

    with pytest.raises(MirrorRefusal, match="Packages does not match"):
        sync_mirror(settings, fake_github.download)
    assert_still_serving_the_good_release(settings)


def test_refuses_a_changed_package(tmp_path, settings, fake_github, release_key):
    bad = publish_good_then_bad(tmp_path, settings, fake_github, release_key, release_key)
    package = bad / "tempestas-agent_1.1.0_all.deb"
    flip_last_byte(package)
    fake_github.publish("v0.1.1", bad)

    with pytest.raises(MirrorRefusal, match="does not match the hash Packages gives"):
        sync_mirror(settings, fake_github.download)
    assert_still_serving_the_good_release(settings)
    assert not list((settings.state_folder / "store").rglob("*1.1.0*"))


def test_refuses_a_package_its_release_does_not_carry(tmp_path, settings, fake_github, release_key):
    bad = publish_good_then_bad(tmp_path, settings, fake_github, release_key, release_key)
    fake_github.publish("v0.1.1", bad)
    fake_github.releases[0]["assets"] = [
        asset for asset in fake_github.releases[0]["assets"] if not asset["name"].endswith(".deb")
    ]

    with pytest.raises(MirrorRefusal, match="has no such file"):
        sync_mirror(settings, fake_github.download)
    assert_still_serving_the_good_release(settings)


def test_refuses_a_signed_index_published_as_another_release(
    tmp_path, settings, fake_github, release_key
):
    newer = publish_good_then_bad(tmp_path, settings, fake_github, release_key, release_key)
    fake_github.publish("v0.1.1", newer)
    sync_mirror(settings, fake_github.download)
    relabelled = tmp_path / "relabelled"
    shutil.copytree(fake_github.root / "v0.1.0", relabelled)
    fake_github.publish("v9.9.9", relabelled)

    with pytest.raises(MirrorRefusal, match="lists nothing from v9.9.9"):
        sync_mirror(settings, fake_github.download)
    assert "tempestas-agent_1.1.0" in read_served_packages(settings)


def test_refuses_a_pre_release_listed_as_final(tmp_path, settings, fake_github, release_key):
    candidate = make_release(
        tmp_path / "built", "v0.2.0-rc.1", [("tempestas-agent", "2.0.0")], release_key
    )
    fake_github.publish("v0.2.0-rc.1", candidate, is_prerelease=False)

    with pytest.raises(MirrorRefusal, match="comes from a pre-release"):
        sync_mirror(settings, fake_github.download)


def test_refuses_to_go_back_to_an_index_signed_before_the_served_one(
    tmp_path, settings, fake_github, release_key
):
    first = make_release(
        tmp_path / "built",
        "v0.1.0",
        [("tempestas-agent", "1.0.0")],
        release_key,
        signed_on=datetime(2026, 12, 1, tzinfo=UTC),
    )
    fake_github.publish("v0.1.0", first)
    second = make_release(
        tmp_path / "built",
        "v0.1.1",
        [("tempestas-agent", "1.1.0")],
        release_key,
        signed_on=datetime(2026, 12, 2, tzinfo=UTC),
    )
    fake_github.publish("v0.1.1", second)
    sync_mirror(settings, fake_github.download)
    fake_github.withdraw("v0.1.1")

    with pytest.raises(MirrorRefusal, match="signed before the one served now"):
        sync_mirror(settings, fake_github.download)
    assert "tempestas-agent_1.1.0" in read_served_packages(settings)

    (settings.state_folder / "www" / "release").unlink()
    assert sync_mirror(settings, fake_github.download).startswith("Serving v0.1.0")


def test_refuses_to_download_from_outside_the_releases(
    tmp_path, settings, fake_github, release_key
):
    bad = publish_good_then_bad(tmp_path, settings, fake_github, release_key, release_key)
    fake_github.publish("v0.1.1", bad)
    for asset in fake_github.releases[0]["assets"]:
        if asset["name"].endswith(".deb"):
            asset["browser_download_url"] = "file:///etc/passwd"

    with pytest.raises(MirrorRefusal, match="file:///etc/passwd is not under"):
        sync_mirror(settings, fake_github.download)
    assert not any(url.startswith("file:") for url in fake_github.downloaded_urls)


def test_stops_a_package_download_at_its_signed_size(tmp_path, settings, fake_github, release_key):
    bad = publish_good_then_bad(tmp_path, settings, fake_github, release_key, release_key)
    fake_github.publish("v0.1.1", bad)
    published_package = fake_github.root / "v0.1.1" / "tempestas-agent_1.1.0_all.deb"
    with published_package.open("ab") as stream:
        stream.write(b"\0" * 4096)

    with pytest.raises(MirrorRefusal, match="larger than the .* bytes expected of it"):
        sync_mirror(settings, fake_github.download)
    assert_still_serving_the_good_release(settings)


def find_closed_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def test_names_the_url_it_could_not_reach(tmp_path):
    unreachable_url = f"http://127.0.0.1:{find_closed_port()}/releases"

    with pytest.raises(DownloadFailure, match=f"Could not download {unreachable_url}"):
        download_over_http(unreachable_url, tmp_path / "releases.json", 1024)


def serve_a_body_cut_short(listener):
    connection, _ = listener.accept()
    with connection:
        connection.recv(4096)
        connection.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n" + b"x" * 10)


def test_names_a_download_cut_short(tmp_path):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        threading.Thread(target=serve_a_body_cut_short, args=(listener,), daemon=True).start()
        url = f"http://127.0.0.1:{listener.getsockname()[1]}/releases"

        with pytest.raises(DownloadFailure, match="got 10 of 1000 bytes"):
            download_over_http(url, tmp_path / "releases.json", 2000)
