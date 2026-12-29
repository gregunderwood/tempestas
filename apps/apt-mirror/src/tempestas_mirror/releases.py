"""Reads the GitHub Releases list and chooses the release the mirror serves."""

import json
import re
from dataclasses import dataclass

from tempestas_mirror.apt_index import PACKAGES_FILE, SIGNED_RELEASE_FILE

RELEASE_TAG_PATTERN = re.compile(r"v(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?")
FINAL_RANK = 1
PRERELEASE_RANK = 0


@dataclass(frozen=True)
class PublishedRelease:
    tag: str
    is_prerelease: bool
    asset_urls: dict[str, str]
    notes: str = ""
    published_at: str | None = None


def parse_releases(releases_json: str) -> list[PublishedRelease]:
    return [
        PublishedRelease(
            tag=release["tag_name"],
            is_prerelease=bool(release["prerelease"]),
            asset_urls={
                asset["name"]: asset["browser_download_url"] for asset in release["assets"]
            },
            notes=release.get("body") or "",
            published_at=release.get("published_at"),
        )
        for release in json.loads(releases_json)
        if not release["draft"] and RELEASE_TAG_PATTERN.fullmatch(release["tag_name"])
    ]


def has_apt_index(release: PublishedRelease) -> bool:
    return PACKAGES_FILE in release.asset_urls and SIGNED_RELEASE_FILE in release.asset_urls


def rank_prerelease_part(part: str) -> tuple[int, int, str]:
    return (0, int(part), "") if part.isdigit() else (1, 0, part)


# Semantic version order: 1.2.0-rc.2 < 1.2.0-rc.10 < 1.2.0.
def make_version_sort_key(tag: str) -> tuple:
    match = RELEASE_TAG_PATTERN.fullmatch(tag)
    if not match:
        raise ValueError(f"{tag} is not a release tag.")
    major, minor, patch, prerelease = match.groups()
    numbers = (int(major), int(minor), int(patch))
    if prerelease is None:
        return (*numbers, FINAL_RANK, ())
    parts = tuple(rank_prerelease_part(part) for part in prerelease.split("."))
    return (*numbers, PRERELEASE_RANK, parts)


def choose_release_to_serve(
    releases: list[PublishedRelease], should_serve_prereleases: bool
) -> PublishedRelease | None:
    candidates = [
        release
        for release in releases
        if has_apt_index(release) and (should_serve_prereleases or not release.is_prerelease)
    ]
    return max(candidates, key=lambda release: make_version_sort_key(release.tag), default=None)


def find_release(releases: list[PublishedRelease], tag: str) -> PublishedRelease | None:
    return next((release for release in releases if release.tag == tag), None)


def is_final_tag(tag: str) -> bool:
    return make_version_sort_key(tag)[3] == FINAL_RANK


# A final release keeps only final ones, so a release candidate never outlives its release.
def is_kept_by(earlier_tag: str, tag: str) -> bool:
    return make_version_sort_key(earlier_tag) < make_version_sort_key(tag) and (
        is_final_tag(earlier_tag) or not is_final_tag(tag)
    )


def choose_earlier_tags(tags: list[str], tag: str, count: int) -> list[str]:
    earlier = sorted(
        {
            earlier_tag
            for earlier_tag in tags
            if RELEASE_TAG_PATTERN.fullmatch(earlier_tag) and is_kept_by(earlier_tag, tag)
        },
        key=make_version_sort_key,
    )
    return earlier[len(earlier) - count :] if count else []


def choose_earlier_releases(
    releases: list[PublishedRelease], tag: str, count: int
) -> list[PublishedRelease]:
    indexed_releases = {release.tag: release for release in releases if has_apt_index(release)}
    kept_tags = choose_earlier_tags(list(indexed_releases), tag, count)
    return [indexed_releases[kept_tag] for kept_tag in kept_tags]


# A tag still in its gate is not public yet, and an index written now would leave it out for good.
def find_unpublished_earlier_tags(
    releases: list[PublishedRelease], tag: str, git_tags: list[str], count: int
) -> list[str]:
    indexed_tags = {release.tag for release in releases if has_apt_index(release)}
    kept_tags = choose_earlier_tags([*indexed_tags, *git_tags], tag, count)
    return [kept_tag for kept_tag in kept_tags if kept_tag not in indexed_tags]
