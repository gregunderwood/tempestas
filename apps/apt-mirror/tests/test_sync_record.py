import json
from datetime import UTC, datetime

import pytest

from conftest import make_release
from tempestas_mirror.sync import DownloadFailure, MirrorRefusal
from tempestas_mirror.sync_record import sync_and_record

FIRST_SYNC = datetime(2026, 12, 22, 16, 0, tzinfo=UTC)
LATER_SYNC = datetime(2026, 12, 22, 20, 0, tzinfo=UTC)


def read_served_json(settings, file_name):
    return json.loads((settings.state_folder / "www" / file_name).read_text())


def publish_first_release(tmp_path, fake_github, release_key):
    fake_github.publish(
        "v0.1.0",
        make_release(tmp_path / "built", "v0.1.0", [("tempestas-agent", "1.0.0")], release_key),
    )
    fake_github.releases[0]["body"] = "Heaters now say why they are on."
    fake_github.releases[0]["published_at"] = "2026-12-22T15:00:00Z"


def fail_every_download(url, destination, byte_limit):
    raise DownloadFailure(f"Could not download {url}: no route to host")


def test_records_a_sync_that_served_the_release(tmp_path, settings, fake_github, release_key):
    publish_first_release(tmp_path, fake_github, release_key)

    sync_and_record(settings, fake_github.download, lambda: FIRST_SYNC)

    assert read_served_json(settings, "sync-status.json") == {
        "outcome": "synced",
        "message": "Serving v0.1.0: 1 packages, each checked against its signed index.",
        "attemptedAt": "2026-12-22T16:00:00Z",
        "lastSyncedAt": "2026-12-22T16:00:00Z",
    }


def test_serves_the_release_notes_beside_the_release(tmp_path, settings, fake_github, release_key):
    publish_first_release(tmp_path, fake_github, release_key)

    sync_and_record(settings, fake_github.download, lambda: FIRST_SYNC)

    assert read_served_json(settings, "release-notes.json") == {
        "tag": "v0.1.0",
        "notes": "Heaters now say why they are on.",
        "publishedAt": "2026-12-22T15:00:00Z",
    }


def test_writes_the_notes_of_a_release_it_already_served(
    tmp_path, settings, fake_github, release_key
):
    publish_first_release(tmp_path, fake_github, release_key)
    sync_and_record(settings, fake_github.download, lambda: FIRST_SYNC)
    (settings.state_folder / "www" / "release-notes.json").unlink()

    sync_and_record(settings, fake_github.download, lambda: LATER_SYNC)

    assert read_served_json(settings, "release-notes.json")["tag"] == "v0.1.0"
    assert read_served_json(settings, "sync-status.json")["lastSyncedAt"] == "2026-12-22T20:00:00Z"


def test_a_failed_sync_keeps_when_the_mirror_last_synced(
    tmp_path, settings, fake_github, release_key
):
    publish_first_release(tmp_path, fake_github, release_key)
    sync_and_record(settings, fake_github.download, lambda: FIRST_SYNC)

    with pytest.raises(DownloadFailure):
        sync_and_record(settings, fail_every_download, lambda: LATER_SYNC)

    assert read_served_json(settings, "sync-status.json") == {
        "outcome": "failed",
        "message": "Could not download https://releases.invalid/list: no route to host",
        "attemptedAt": "2026-12-22T20:00:00Z",
        "lastSyncedAt": "2026-12-22T16:00:00Z",
    }


def test_records_a_refused_release_and_keeps_serving_the_last_one(
    tmp_path, settings, fake_github, release_key, other_key
):
    publish_first_release(tmp_path, fake_github, release_key)
    sync_and_record(settings, fake_github.download, lambda: FIRST_SYNC)
    first = tmp_path / "built" / "v0.1.0"
    forged = make_release(
        tmp_path / "forged", "v0.1.1", [("tempestas-agent", "1.1.0")], other_key, [first]
    )
    fake_github.publish("v0.1.1", forged)

    with pytest.raises(MirrorRefusal):
        sync_and_record(settings, fake_github.download, lambda: LATER_SYNC)

    sync_record = read_served_json(settings, "sync-status.json")
    assert sync_record["outcome"] == "refused"
    assert "not signed by the release key" in sync_record["message"]
    assert sync_record["lastSyncedAt"] == "2026-12-22T16:00:00Z"
    assert read_served_json(settings, "release-notes.json")["tag"] == "v0.1.0"


def test_a_first_sync_that_fails_has_never_synced(settings):
    with pytest.raises(DownloadFailure):
        sync_and_record(settings, fail_every_download, lambda: FIRST_SYNC)

    sync_record = read_served_json(settings, "sync-status.json")
    assert sync_record["outcome"] == "failed"
    assert sync_record["lastSyncedAt"] is None


def test_records_a_sync_that_stopped_for_any_other_reason(settings):
    def break_the_disk(url, destination, byte_limit):
        raise PermissionError("read-only file system")

    with pytest.raises(PermissionError):
        sync_and_record(settings, break_the_disk, lambda: FIRST_SYNC)

    sync_record = read_served_json(settings, "sync-status.json")
    assert sync_record["outcome"] == "failed"
    assert sync_record["message"] == "The sync stopped: read-only file system"
