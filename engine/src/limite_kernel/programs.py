"""Running gmsh and CalculiX: as programs, at nice 10, within a limit.

Each runs in the engine's own process group, which is the host's: at a quit, or a cancelled build, the host ends the
group and what the engine runs goes with it, even when the engine has no time to do anything about it. So a program past
its limit is ended by walking what it started, and never by signalling a group.
"""

import os
import signal
import subprocess
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

NICE = 10
#: A Mac's own, by its path.
PS = "/bin/ps"
PS_S = 10


@dataclass(frozen=True)
class Done:
    #: None for one that was ended at its limit.
    code: int | None
    #: What it wrote to stdout and stderr, as it came.
    output: str

    @property
    def timed_out(self) -> bool:
        return self.code is None


def _in_proc() -> dict[int, list[int]]:
    """Each process's children, as `/proc` has them."""
    children: dict[int, list[int]] = {}
    for entry in os.scandir("/proc"):
        if not entry.name.isdigit():
            continue
        try:
            told = Path(entry.path, "stat").read_text()
        except OSError:
            continue
        parent = int(told.rsplit(")", 1)[1].split()[1])
        children.setdefault(parent, []).append(int(entry.name))
    return children


def _of_ps() -> dict[int, list[int]]:
    """Each process's children, as `ps` says them: a line that is not two integers is passed over. An empty dict where it
    cannot be run or takes too long: what is past its limit is ended all the same."""
    try:
        told = subprocess.run(
            [PS, "-A", "-o", "pid=,ppid="], capture_output=True, text=True, errors="replace", timeout=PS_S
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return {}
    children: dict[int, list[int]] = {}
    for line in told.splitlines():
        try:
            pid, parent = map(int, line.split())
        except ValueError:
            continue
        children.setdefault(parent, []).append(pid)
    return children


def _descendants(root: int) -> list[int]:
    """What `root` started, and what those started, as `/proc` has it, or on a Mac, which has none, as `ps` does."""
    children = _of_ps() if sys.platform == "darwin" else _in_proc()
    found = [root]
    for pid in found:
        found.extend(children.get(pid, []))
    return found[1:]


def _end(child: subprocess.Popen) -> None:
    # Listed before any goes: a child whose parent has gone is no longer found under it.
    for pid in [child.pid, *_descendants(child.pid)]:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    child.wait()


def run(command: Sequence[str], *, cwd: Path, limit_s: float, log: Path, env: Mapping[str, str] | None = None) -> Done:
    """Runs `command`, its output added to `log`. It goes to a file, so nothing it leaves behind can hold the engine."""
    # The engine is run from its source through PYTHONPATH, which is the engine's alone: no program is handed it.
    given = dict(os.environ if env is None else env)
    given.pop("PYTHONPATH", None)
    with open(log, "ab") as out:
        start = out.tell()
        child = subprocess.Popen(
            list(command),
            cwd=cwd,
            env=given,
            stdin=subprocess.DEVNULL,
            stdout=out,
            stderr=subprocess.STDOUT,
            preexec_fn=lambda: os.nice(NICE),
        )
        try:
            code: int | None = child.wait(timeout=limit_s)
        except subprocess.TimeoutExpired:
            _end(child)
            code = None
        except BaseException:
            _end(child)
            raise
    with open(log, "rb") as told:
        told.seek(start)
        return Done(code, told.read().decode(errors="replace"))


def last_line(output: str) -> str:
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    return lines[-1] if lines else ""
