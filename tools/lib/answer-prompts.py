"""answer-prompts.py <prompt> <answer> [<prompt> <answer>...] -- <command>...

Runs a command on a terminal of its own and types each answer once its prompt shows, for a check of a tool that asks.
Exits as the command does; a prompt that never shows leaves its answer untyped.
"""

import os
import pty
import sys

READ_BYTES = 4096


def main() -> int:
    separator = sys.argv.index("--")
    words, command = sys.argv[1:separator], sys.argv[separator + 1 :]
    answers = list(zip(words[::2], words[1::2], strict=True))
    process_id, terminal = pty.fork()
    if process_id == 0:
        os.execvp(command[0], command)
    unanswered_output = ""
    while output := read_output(terminal):
        sys.stdout.buffer.write(output)
        sys.stdout.flush()
        unanswered_output += output.decode(errors="replace")
        if answers and answers[0][0] in unanswered_output:
            os.write(terminal, f"{answers.pop(0)[1]}\n".encode())
            unanswered_output = ""
    return os.waitstatus_to_exitcode(os.waitpid(process_id, 0)[1])


def read_output(terminal: int) -> bytes:
    try:
        return os.read(terminal, READ_BYTES)
    except OSError:
        return b""


if __name__ == "__main__":
    sys.exit(main())
