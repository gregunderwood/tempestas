"""tempestas-mirror: keeps a LAN apt repository of the signed tempestas releases."""

import argparse
import os
import sys
from pathlib import Path

from tempestas_mirror.bench import add_bench_builds, clear_bench_builds
from tempestas_mirror.release_index import write_release_index
from tempestas_mirror.releases import choose_earlier_releases, parse_releases
from tempestas_mirror.sync import MirrorRefusal, read_settings, sync_mirror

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
    add_bench = commands.add_parser(
        "add-bench-builds", help="serve branch builds, unsigned, to bench boxes"
    )
    add_bench.add_argument("package_files", type=Path, nargs="+")
    commands.add_parser("clear-bench-builds", help="stop serving every bench build")
    return parser


def run_command(arguments: argparse.Namespace) -> str:
    settings = read_settings(dict(os.environ))
    if arguments.command == "sync":
        return sync_mirror(settings)
    if arguments.command == "write-index":
        write_release_index(
            arguments.release_folder, arguments.tag, arguments.earlier_release_folders
        )
        return f"Wrote the apt index for {arguments.tag} into {arguments.release_folder}."
    if arguments.command == "choose-earlier-releases":
        releases = parse_releases(arguments.releases_json.read_text())
        kept = choose_earlier_releases(releases, arguments.tag, KEPT_EARLIER_RELEASES)
        return "\n".join(release.tag for release in kept)
    if arguments.command == "add-bench-builds":
        return add_bench_builds(settings, arguments.package_files)
    return clear_bench_builds(settings)


def main() -> int:
    try:
        print(run_command(build_parser().parse_args()))
    except MirrorRefusal as refusal:
        print(f"REFUSED: {refusal}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
