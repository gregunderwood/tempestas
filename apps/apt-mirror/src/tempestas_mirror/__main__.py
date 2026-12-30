"""tempestas-mirror: keeps a LAN apt repository of the signed tempestas releases."""

import argparse
import os
import sys
from collections.abc import Callable
from pathlib import Path

from tempestas_mirror.bench import add_bench_builds, clear_bench_builds
from tempestas_mirror.join_command import add_join_command_arguments, write_join_command
from tempestas_mirror.release_index import write_release_index
from tempestas_mirror.releases import (
    choose_earlier_releases,
    find_unpublished_earlier_tags,
    parse_releases,
)
from tempestas_mirror.sync import (
    DownloadFailure,
    MirrorRefusal,
    MirrorSettings,
    read_settings,
)
from tempestas_mirror.sync_record import sync_and_record

KEPT_EARLIER_RELEASES = 2


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="tempestas-mirror", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("sync", help="serve the newest signed release, once every file checks out")
    write_index = commands.add_parser(
        "write-index",
        help="write a release folder's Packages and Release, for the release workflow",
    )
    write_index.add_argument("release_folder", type=Path)
    write_index.add_argument("tag")
    write_index.add_argument(
        "earlier_release_folders",
        type=Path,
        nargs="*",
        help="earlier releases to keep listing, oldest first, each folder named by its tag",
    )
    choose_earlier = commands.add_parser(
        "choose-earlier-releases",
        help="print the earlier releases a new release's index keeps, oldest first",
    )
    choose_earlier.add_argument("tag")
    choose_earlier.add_argument("releases_json", type=Path, help="the GitHub Releases list")
    choose_earlier.add_argument(
        "git_tags", type=Path, help="the release tags in this tag's history, one per line"
    )
    add_bench = commands.add_parser(
        "add-bench-builds", help="serve branch builds, unsigned, to bench machines"
    )
    add_bench.add_argument("package_files", type=Path, nargs="+")
    commands.add_parser("clear-bench-builds", help="stop serving every bench build")
    add_join_command_arguments(
        commands.add_parser(
            "write-join-command", help="serve the command a new machine joins this leader with"
        )
    )
    return parser


def write_index(settings: MirrorSettings, arguments: argparse.Namespace) -> str:
    write_release_index(arguments.release_folder, arguments.tag, arguments.earlier_release_folders)
    return f"Wrote the apt index for {arguments.tag} into {arguments.release_folder}."


def print_earlier_releases(settings: MirrorSettings, arguments: argparse.Namespace) -> str:
    releases = parse_releases(arguments.releases_json.read_text())
    git_tags = arguments.git_tags.read_text().split()
    unpublished = find_unpublished_earlier_tags(
        releases, arguments.tag, git_tags, KEPT_EARLIER_RELEASES
    )
    if unpublished:
        raise MirrorRefusal(
            f"Tagged but not yet a public release with an apt index: {', '.join(unpublished)}. "
            f"{arguments.tag}'s index would leave them out. Run this job again once they are "
            "public, or delete the tag of a release that was withdrawn."
        )
    kept = choose_earlier_releases(releases, arguments.tag, KEPT_EARLIER_RELEASES)
    return "\n".join(release.tag for release in kept)


COMMANDS: dict[str, Callable[[MirrorSettings, argparse.Namespace], str]] = {
    "sync": lambda settings, arguments: sync_and_record(settings),
    "write-index": write_index,
    "choose-earlier-releases": print_earlier_releases,
    "add-bench-builds": lambda settings, arguments: add_bench_builds(
        settings, arguments.package_files
    ),
    "write-join-command": write_join_command,
    "clear-bench-builds": lambda settings, arguments: clear_bench_builds(settings),
}


def run_command(arguments: argparse.Namespace) -> str:
    return COMMANDS[arguments.command](read_settings(dict(os.environ)), arguments)


def main() -> int:
    try:
        print(run_command(build_parser().parse_args()))
    except MirrorRefusal as refusal:
        print(f"REFUSED: {refusal}", file=sys.stderr)
        return 1
    except DownloadFailure as failure:
        print(f"FAILED: {failure}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
