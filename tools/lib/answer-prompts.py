"""answer-prompts.py [--ctrl-c-once <shell condition>] <prompt> <answer> [<prompt> <answer>...] -- <command>...

Runs a command on a terminal of its own and types each answer once its prompt shows, for a check of a tool that asks.
Exits as the command does; a prompt that never shows leaves its answer untyped.
Presses Ctrl-C once the condition, tried over and over, succeeds.
"""

import os
import pty
import subprocess
import sys
import threading
import time

READ_BYTES = 4096
CTRL_C = b"\x03"
CTRL_C_OPTION = "--ctrl-c-once"
CONDITION_RETRY_SECONDS = 0.1


def main() -> int:
    separator = sys.argv.index("--")
    words, command = sys.argv[1:separator], sys.argv[separator + 1 :]
    ctrl_c_condition = None
    if words[0] == CTRL_C_OPTION:
        ctrl_c_condition, words = words[1], words[2:]
    answers = list(zip(words[::2], words[1::2], strict=True))
    process_id, terminal = pty.fork()
    if process_id == 0:
        os.execvp(command[0], command)
    if ctrl_c_condition:
        threading.Thread(target=press_ctrl_c_once, args=(ctrl_c_condition, terminal), daemon=True).start()
    unanswered_output = ""
    while output := read_output(terminal):
        sys.stdout.buffer.write(output)
        sys.stdout.flush()
        unanswered_output += output.decode(errors="replace")
        if answers and answers[0][0] in unanswered_output:
            os.write(terminal, f"{answers.pop(0)[1]}\n".encode())
            unanswered_output = ""
    return os.waitstatus_to_exitcode(os.waitpid(process_id, 0)[1])


def press_ctrl_c_once(condition: str, terminal: int) -> None:
    while subprocess.run(condition, shell=True, stdin=subprocess.DEVNULL, capture_output=True).returncode != 0:
        time.sleep(CONDITION_RETRY_SECONDS)
    os.write(terminal, CTRL_C)


def read_output(terminal: int) -> bytes:
    try:
        return os.read(terminal, READ_BYTES)
    except OSError:
        return b""


if __name__ == "__main__":
    sys.exit(main())
