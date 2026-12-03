import json

import pytest

from tempestas_mirror.releases import (
    PublishedRelease,
    choose_earlier_releases,
    choose_release_to_serve,
    find_unpublished_earlier_tags,
    make_version_sort_key,
    parse_releases,
)

APT_INDEX_ASSETS = {"Packages": "https://x/Packages", "InRelease": "https://x/InRelease"}


def describe_release(tag: str, is_prerelease: bool = False, has_index: bool = True):
    return PublishedRelease(
        tag=tag, is_prerelease=is_prerelease, asset_urls=dict(APT_INDEX_ASSETS) if has_index else {}
    )


def test_orders_release_candidates_below_their_release_and_by_number():
    tags = ["v1.2.0", "v1.2.0-rc.10", "v1.10.0", "v1.2.0-rc.2", "v1.1.9"]
    assert sorted(tags, key=make_version_sort_key) == [
        "v1.1.9",
        "v1.2.0-rc.2",
        "v1.2.0-rc.10",
        "v1.2.0",
        "v1.10.0",
    ]


@pytest.mark.parametrize("tag", ["nightly", "v1.2.0\n", "v1.2.0-rc.1/../x"])
def test_refuses_to_order_a_tag_that_is_not_a_release(tag):
    with pytest.raises(ValueError):
        make_version_sort_key(tag)


def test_serves_the_newest_final_release_and_skips_pre_releases_unless_told():
    releases = [
        describe_release("v0.2.0-rc.1", is_prerelease=True),
        describe_release("v0.1.1"),
        describe_release("v0.1.0"),
    ]
    assert choose_release_to_serve(releases, should_serve_prereleases=False).tag == "v0.1.1"
    assert choose_release_to_serve(releases, should_serve_prereleases=True).tag == "v0.2.0-rc.1"


def test_skips_a_release_without_an_apt_index():
    releases = [describe_release("v0.2.0", has_index=False), describe_release("v0.1.0")]
    assert choose_release_to_serve(releases, should_serve_prereleases=False).tag == "v0.1.0"


def test_serves_nothing_when_no_release_carries_an_index():
    assert choose_release_to_serve([describe_release("v0.1.0", has_index=False)], False) is None


def test_reads_the_github_list_without_drafts_or_other_tags():
    listed = [
        {"tag_name": "v0.2.0", "draft": True, "prerelease": False, "assets": []},
        {"tag_name": "nightly", "draft": False, "prerelease": False, "assets": []},
        {
            "tag_name": "v0.1.0",
            "draft": False,
            "prerelease": False,
            "assets": [{"name": "Packages", "browser_download_url": "https://x/Packages"}],
        },
    ]
    assert parse_releases(json.dumps(listed)) == [
        PublishedRelease(
            tag="v0.1.0", is_prerelease=False, asset_urls={"Packages": "https://x/Packages"}
        )
    ]


def test_a_final_release_keeps_the_newest_earlier_final_releases_oldest_first():
    releases = [
        describe_release("v0.3.0-rc.1", is_prerelease=True),
        describe_release("v0.2.0"),
        describe_release("v0.2.0-rc.1", is_prerelease=True),
        describe_release("v0.1.1"),
        describe_release("v0.1.0"),
        describe_release("v0.0.9", has_index=False),
    ]
    kept = choose_earlier_releases(releases, "v0.3.0", count=2)
    assert [release.tag for release in kept] == ["v0.1.1", "v0.2.0"]


def test_a_pre_release_keeps_earlier_pre_releases_too():
    releases = [
        describe_release("v0.2.0-rc.2", is_prerelease=True),
        describe_release("v0.2.0-rc.1", is_prerelease=True),
        describe_release("v0.1.0"),
    ]
    kept = choose_earlier_releases(releases, "v0.2.0-rc.3", count=2)
    assert [release.tag for release in kept] == ["v0.2.0-rc.1", "v0.2.0-rc.2"]


def test_finds_an_earlier_tag_not_yet_public():
    releases = [describe_release("v0.1.0")]
    git_tags = ["v0.1.0", "v0.1.1", "v0.1.2"]
    assert find_unpublished_earlier_tags(releases, "v0.1.2", git_tags, count=2) == ["v0.1.1"]


def test_finds_no_unpublished_tag_once_each_kept_one_is_public():
    releases = [describe_release("v0.1.0"), describe_release("v0.1.1")]
    git_tags = ["v0.0.1", "v0.1.0", "v0.1.1", "v0.1.2", "v0.2.0-rc.1"]
    assert find_unpublished_earlier_tags(releases, "v0.1.2", git_tags, count=2) == []


def test_a_final_release_does_not_wait_for_a_release_candidate():
    releases = [describe_release("v0.1.0")]
    git_tags = ["v0.1.0", "v0.2.0-rc.1"]
    assert find_unpublished_earlier_tags(releases, "v0.2.0", git_tags, count=2) == []
