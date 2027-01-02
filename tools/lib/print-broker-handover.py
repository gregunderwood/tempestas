"""Reads the broker's log and prints when a node's connections were let in and closed, naming each machine by its address."""

import datetime
import re
import sys

node, old_address, new_address = sys.argv[1:]
MACHINE_NAMES = {old_address: "the old machine", new_address: "the new machine"}
LET_IN = re.compile(rf"(\d+): New client connected from ([\d.]+):\d+ as tempestas-{node} ")
CLOSED = re.compile(rf"(\d+): Client tempestas-{node} .*(?:disconnected|closed)")


def describe_event(line: str) -> tuple[int, str] | None:
    if let_in := LET_IN.match(line):
        return int(let_in[1]), f"let in {MACHINE_NAMES.get(let_in[2], let_in[2])}"
    if closed := CLOSED.match(line):
        return int(closed[1]), f"closed a connection of {node}"
    return None


for event in filter(None, map(describe_event, sys.stdin)):
    moment = datetime.datetime.fromtimestamp(event[0], datetime.UTC)
    print(moment.strftime("%H:%M:%S"), event[1])
