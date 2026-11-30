"""Reading the model files, where every constant is a {value, source, note} with provenance."""

from __future__ import annotations


def read_measured_value(section: dict, *path: str) -> float:
    for key in path:
        section = section[key]
    return float(section["value"])


def is_comment_key(name: str) -> bool:
    return name.startswith("$")


def list_named_sections(section: dict) -> dict[str, dict]:
    return {name: entry for name, entry in section.items() if not is_comment_key(name)}
