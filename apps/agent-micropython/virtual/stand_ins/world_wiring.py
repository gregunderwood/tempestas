"""What a virtual board is wired to in place of pins and radio: the world's HTTP API, and a reset."""

import json
import socket

import ffi

WIRING_FILE = "/wiring/wiring.json"
# The supervisor powers the board on again only after this code, as a board restarts only after a reset.
RESET_EXIT_CODE = 75
C_LIBRARY = "libc.so.6"
WORLD_TIMEOUT_SECONDS = 2
RECEIVE_BYTES = 1024
HEADER_END = b"\r\n\r\n"
HTTP_OK = 200
STATUS_CODE_INDEX = 1

# Bound at power-on, so a reset from a timer or the watchdog allocates nothing.
exit_immediately = ffi.open(C_LIBRARY).func("v", "_exit", "i")
loaded_wiring = []


class WorldUnreachable(OSError):
    pass


def read_wiring():
    if not loaded_wiring:
        with open(WIRING_FILE) as file:
            loaded_wiring.append(json.load(file))
    return loaded_wiring[0]


def end_process_as_a_reset():
    # _exit, not sys.exit: it works from a timer or watchdog thread, and sends no MQTT DISCONNECT.
    exit_immediately(RESET_EXIT_CODE)


def get_from_world(path):
    return exchange_with_world("GET", path, None)


def post_to_world(path, body):
    return exchange_with_world("POST", path, json.dumps(body))


def exchange_with_world(method, path, body_text):
    host, port = split_world_url(read_wiring()["worldUrl"])
    connection = socket.socket()
    try:
        connection.settimeout(WORLD_TIMEOUT_SECONDS)
        connection.connect(socket.getaddrinfo(host, port)[0][-1])
        connection.write(build_request(method, host, path, body_text))
        response = read_until_closed(connection)
    except OSError as error:
        raise WorldUnreachable("%s %s failed: %r" % (method, path, error)) from error
    finally:
        connection.close()
    return parse_response(method, path, response)


def split_world_url(url):
    authority = url.split("://", 1)[1].split("/", 1)[0]
    host, port_text = authority.split(":")
    return host, int(port_text)


def build_request(method, host, path, body_text):
    body = (body_text or "").encode()
    head = "%s %s HTTP/1.0\r\nHost: %s\r\nContent-Type: application/json\r\nContent-Length: %d\r\n\r\n" % (
        method,
        path,
        host,
        len(body),
    )
    return head.encode() + body


def read_until_closed(connection):
    chunks = []
    while True:
        chunk = connection.read(RECEIVE_BYTES)
        if not chunk:
            return b"".join(chunks)
        chunks.append(chunk)


def parse_response(method, path, response):
    head, header_end, body = response.partition(HEADER_END)
    status_line = head.split(b"\r\n", 1)[0].split()
    if len(status_line) <= STATUS_CODE_INDEX or int(status_line[STATUS_CODE_INDEX]) != HTTP_OK:
        raise WorldUnreachable("%s %s answered %r: %r" % (method, path, head[:40], body[:200]))
    return json.loads(body)
