"""Reading CalculiX's ``.frd``: the displacements and the stresses at the nodes.

Its lines have fixed columns: `` -1``, the node's number in ten, then each value in twelve, where a negative one runs
into the one before it.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .events import EngineError

#: The blocks read, with how many of their values are kept: DISP's D1 to D3, and STRESS's SXX SYY SZZ SXY SYZ SZX.
_WIDE = {"DISP": 3, "STRESS": 6}


@dataclass(frozen=True)
class Results:
    """By node, in the mesh's order: mm, and MPa."""

    displacement: np.ndarray
    stress: np.ndarray


def _blocks(lines: Iterable[str], count: int) -> dict[str, np.ndarray]:
    found: dict[str, np.ndarray] = {}
    values, wide = None, 0
    for line in lines:
        if line.startswith(" -4"):
            name = line.split()[1]
            wide = _WIDE.get(name, 0)
            if wide:
                # The last block of a name is the one kept: a later step's.
                values = found[name] = np.full((count, wide), np.nan)
            else:
                values = None
        elif values is not None and line.startswith(" -1"):
            node = int(line[3:13])
            if 1 <= node <= count:
                values[node - 1] = [float(line[13 + 12 * i : 25 + 12 * i]) for i in range(wide)]
        elif line.startswith(" -3"):
            values = None
    return found


def read_frd(path: Path, count: int) -> Results:
    """The results of nodes 1 to `count`. All of both blocks must be there, as numbers."""

    def refused(why: str) -> EngineError:
        return EngineError("solve", f"CalculiX's results cannot be read: {why}", "read")

    try:
        with open(path, errors="replace") as lines:
            found = _blocks(lines, count)
    except (OSError, ValueError) as error:
        raise refused(str(error)) from None
    for name in _WIDE:
        if name not in found:
            raise refused(f"there is no {name} block")
        if not np.isfinite(found[name]).all():
            raise refused(f"{name} lacks a number for some node")
    return Results(found["DISP"], found["STRESS"])
