"""Powers on a virtual board: its flash directory becomes "/", and main.py runs as the firmware runs it.

The stand-ins go on the module path ahead of the flash, as the firmware's own modules are ahead of /lib.
"""

import gc
import os
import sys

FLASH_DIRECTORY = "/flash"
STAND_IN_DIRECTORY = "/stand_ins"
WIRING_DIRECTORY = "/wiring"
BOARD_MODULE_PATH = ["", ".frozen", "/lib"]
MAIN_SCRIPT = "main.py"


class FlashDirectory:
    """A host directory as the board's flash, mounted at "/"."""

    def __init__(self, host_directory):
        self.host_directory = host_directory
        self.rooted = os.VfsPosix(host_directory)
        self.unrooted = os.VfsPosix()

    def mount(self, is_read_only, should_make_filesystem):
        return self.rooted.mount(is_read_only, should_make_filesystem)

    def umount(self):
        return self.rooted.umount()

    def open(self, path, mode):
        return self.rooted.open(path, mode)

    def ilistdir(self, path):
        return self.rooted.ilistdir(path)

    def chdir(self, path):
        return self.rooted.chdir(path)

    def getcwd(self):
        return self.rooted.getcwd()

    def mkdir(self, path):
        return self.rooted.mkdir(path)

    def remove(self, path):
        return self.rooted.remove(path)

    def rmdir(self, path):
        return self.rooted.rmdir(path)

    def stat(self, path):
        return self.rooted.stat(path)

    def statvfs(self, path):
        return self.rooted.statvfs(path)

    def rename(self, old_path, new_path):
        # 1.21's VfsPosix builds both rooted paths in one buffer, so its rename moves new_path onto itself.
        self.unrooted.rename(self.locate_on_host(old_path), self.locate_on_host(new_path))

    def locate_on_host(self, path):
        return self.host_directory + "/" + path.lstrip("/")


def mount_the_flash_as_root():
    os.umount("/")
    os.mount(FlashDirectory(FLASH_DIRECTORY), "/")
    os.mount(os.VfsPosix(STAND_IN_DIRECTORY), STAND_IN_DIRECTORY)
    os.mount(os.VfsPosix(WIRING_DIRECTORY), WIRING_DIRECTORY)
    os.chdir("/")


def run_main_script():
    with open(MAIN_SCRIPT) as file:
        source = file.read()
    exec(source, {"__name__": "__main__"})


def power_on():
    mount_the_flash_as_root()
    sys.path[:] = [STAND_IN_DIRECTORY] + BOARD_MODULE_PATH
    gc.collect()
    firmware_version = sys.version.split("v")[-1]
    print("virtual board: MicroPython %s, %d bytes of heap free" % (firmware_version, gc.mem_free()))
    run_main_script()


if __name__ == "__main__":
    power_on()
