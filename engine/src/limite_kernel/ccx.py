"""Finding and running CalculiX, the one solver. Nothing else in the engine knows it is the one."""

import os
import re
import tempfile
from pathlib import Path

from .events import EngineError
from .programs import last_line, run

LEAST = (2, 20)
VERSION_S = 10
_VERSIONED = re.compile(r"ccx_2\.(\d+)(\D.*)?")
_NOT_FOUND = "CalculiX was not found on this computer (no ccx or ccx_2.* on PATH)"


def find_ccx(path: str | None = None) -> str | None:
    """`ccx` on `PATH`, else the newest `ccx_2.*` there."""
    folders = [Path(one) for one in (os.environ.get("PATH", "") if path is None else path).split(os.pathsep) if one]

    def runs(one: Path) -> bool:
        return one.is_file() and os.access(one, os.X_OK)

    for folder in folders:
        if runs(folder / "ccx"):
            return str(folder / "ccx")
    versioned = [
        (int(found.group(1)), str(one))
        for folder in folders
        for one in folder.glob("ccx_2.*")
        if (found := _VERSIONED.fullmatch(one.name)) and runs(one)
    ]
    return max(versioned, key=lambda each: each[0])[1] if versioned else None


def version_of(program: str, folder: Path) -> tuple[str | None, str | None]:
    """The version of this ccx when limite takes it, or why not. `ccx -v` exits 201, so its words are what tell.

    It is asked in `folder`, which is left as it was."""
    log = folder / "ccx-version.log"
    try:
        done = run([program, "-v"], cwd=folder, limit_s=VERSION_S, log=log)
    except OSError as error:
        return None, f"{Path(program).name} did not start: {error.strerror}"
    finally:
        log.unlink(missing_ok=True)
    if done.timed_out:
        return None, f"CalculiX did not say its version in {VERSION_S} s"
    found = re.search(r"Version\s+(\d+)\.(\d+)", done.output)
    if not found:
        return None, last_line(done.output) or f"CalculiX exited with {done.code}"
    version = f"{found.group(1)}.{found.group(2)}"
    if (int(found.group(1)), int(found.group(2))) < LEAST:
        return None, f"CalculiX {version} was found; limite needs {LEAST[0]}.{LEAST[1]} or later"
    return version, None


def ccx_version(path: str | None = None) -> tuple[str | None, str | None]:
    program = find_ccx(path)
    if program is None:
        return None, _NOT_FOUND
    with tempfile.TemporaryDirectory() as folder:
        return version_of(program, Path(folder))


def usable_ccx(out: Path) -> str:
    """The ccx a solve into `out` runs; why there is none ends the solve."""
    program = find_ccx()
    version, problem = (None, _NOT_FOUND) if program is None else version_of(program, out)
    if version is None:
        raise EngineError("solve", problem, "solve")
    return program


def error_line(output: str) -> str | None:
    """CalculiX's first `*ERROR`, with the lines that carry it on."""
    lines = output.splitlines()
    for i, line in enumerate(lines):
        if line.strip().startswith("*ERROR"):
            said = [line.strip()]
            for more in lines[i + 1 :]:
                if not more.strip() or more.strip().startswith("*"):
                    break
                said.append(more.strip())
            return " ".join(" ".join(said).split())[:400]
    return None


def _took(seconds: float) -> str:
    minutes = round(seconds / 60)
    if minutes < 1:
        return f"{seconds:.0f} seconds"
    return "1 minute" if minutes == 1 else f"{minutes} minutes"


def run_ccx(program: str, cwd: Path, name: str, threads: int, limit_s: float, run_s: float, log: Path) -> None:
    """Solves `<cwd>/<name>.inp`. `limit_s` is what is left of the run's `run_s`, which is what the words say."""
    late = EngineError("timeout", f"CalculiX did not finish in {_took(run_s)}: set mesh_mm coarser", "solve")
    if limit_s <= 0:
        raise late
    results = cwd / f"{name}.frd"
    done = run([program, "-i", name], cwd=cwd, limit_s=limit_s, log=log, env={**os.environ, "OMP_NUM_THREADS": str(threads)})
    if done.timed_out:
        raise late
    # It has exited 0 with an error said, so both are asked.
    said = error_line(done.output)
    if said or done.code != 0:
        raise EngineError("solve", said or f"CalculiX stopped: {last_line(done.output) or f'exit {done.code}'}", "solve")
    if not results.is_file():
        raise EngineError("solve", f"CalculiX wrote no results: {last_line(done.output)}", "solve")
