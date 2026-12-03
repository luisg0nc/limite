"""The mesh: the ``.geo`` script, gmsh run as a program, and its ``.msh`` 4.1 read."""

import math
import re
import shutil
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .events import EngineError
from .programs import last_line, run

#: gmsh's element types: the 6-node triangle and the 10-node tetrahedron.
TRIANGLE6, TET10 = 9, 11
NODES_OF = {TRIANGLE6: 6, TET10: 10}
#: A 6-node triangle as the four flat ones it holds, which keeps its mid-side nodes' place and value.
QUARTERS = [[0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5]]
VERSION_S = 10

_COLOUR = re.compile(r"\x1b\[[0-9;]*m")


@dataclass
class Mesh:
    """mm. Node numbers are places in `nodes`, and every node is one of a tetrahedron."""

    nodes: np.ndarray
    #: (M, 10), in gmsh's order.
    tets: np.ndarray
    #: By the surface's number in gmsh, its 6-node triangles: three corners, turned outward, then the mid-side nodes of
    #: the sides 0-1, 1-2 and 2-0.
    surfaces: dict[int, np.ndarray]


def gmsh_program() -> str:
    """The `gmsh` script of the environment this engine runs in. It starts with whatever `python` `PATH` finds first, so
    it is run with this environment's own."""
    return str(Path(sys.executable).parent / "gmsh")


def _command(*args: str) -> list[str]:
    return [sys.executable, gmsh_program(), *args]


def last_line_of(output: str) -> str:
    """gmsh's own word for what went wrong: its last error line, else its last line."""
    lines = [_COLOUR.sub("", line).strip() for line in output.splitlines()]
    errors = [line for line in lines if line.startswith("Error")]
    return errors[-1] if errors else last_line("\n".join(lines))


def gmsh_version() -> tuple[str | None, str | None]:
    """The version, or why there is none."""
    if not Path(gmsh_program()).is_file():
        return None, "the gmsh program is not in limite's environment"
    with tempfile.TemporaryDirectory() as folder:
        done = run(_command("--version"), cwd=Path(folder), limit_s=VERSION_S, log=Path(folder, "log"))
    if done.timed_out:
        return None, f"gmsh did not say its version in {VERSION_S} s"
    found = re.search(r"^\s*(\d+\.\d+\.\d+)", done.output, re.MULTILINE)
    if done.code == 0 and found:
        return found.group(1), None
    return None, last_line(done.output) or f"gmsh exited with {done.code}"


def geo_text(step: str, size_mm: float) -> str:
    return "".join(
        f"{line}\n"
        for line in (
            'Geometry.OCCTargetUnit = "MM";',
            f'Merge "{step}";',
            "surfaces() = Surface{:};",
            "For i In {0:#surfaces()-1}",
            "  Physical Surface(surfaces(i)) = {surfaces(i)};",
            "EndFor",
            "volumes() = Volume{:};",
            "Physical Volume(1) = {volumes()};",
            "Mesh.ElementOrder = 2;",
            f"Mesh.MeshSizeMax = {size_mm:g};",
            "Mesh.Binary = 0;",
        )
    )


def _blocks(lines: list[str]) -> dict[str, list[str]]:
    blocks: dict[str, list[str]] = {}
    name = None
    for line in lines:
        if line.startswith("$End"):
            name = None
        elif line.startswith("$"):
            name = line[1:].strip()
            blocks[name] = []
        elif name:
            blocks[name].append(line)
    return blocks


def read_msh(path: Path) -> Mesh:
    """Reads a ``.msh`` 4.1 in ASCII. A mesh of no tetrahedron is empty, not a fault: gmsh writes one and exits 0."""
    blocks = _blocks(Path(path).read_text(errors="replace").splitlines())
    if not blocks.get("MeshFormat", [""])[0].startswith("4.1 0"):
        raise ValueError(f"{path} is not a .msh 4.1 in ASCII")

    tags: list[int] = []
    points: list[str] = []
    lines = iter(blocks.get("Nodes", [])[1:])
    for header in lines:
        *_, count = (int(value) for value in header.split())
        tags.extend(int(next(lines)) for _ in range(count))
        points.extend(next(lines) for _ in range(count))

    tets: list[list[int]] = []
    triangles: dict[int, list[list[int]]] = {}
    lines = iter(blocks.get("Elements", [])[1:])
    for header in lines:
        _, entity, kind, count = (int(value) for value in header.split())
        rows = [[int(value) for value in next(lines).split()][1:] for _ in range(count)]
        if kind == TET10:
            tets.extend(rows)
        elif kind == TRIANGLE6:
            triangles.setdefault(entity, []).extend(rows)

    if not tets:
        return Mesh(np.empty((0, 3)), np.empty((0, 10), dtype=int), {})
    coordinates = np.array([line.split()[:3] for line in points], dtype=float)
    place = np.full(max(tags) + 1, -1, dtype=np.int64)
    place[np.array(tags)] = np.arange(len(tags))
    of_tets = place[np.array(tets)]
    used = np.unique(of_tets)
    renumbered = np.full(len(tags), -1, dtype=np.int64)
    renumbered[used] = np.arange(len(used))
    nodes = coordinates[used]
    of_tets = renumbered[of_tets]
    surfaces = {}
    for entity, rows in sorted(triangles.items()):
        of = renumbered[place[np.array(rows)]]
        # A triangle of no tetrahedron is of a sheet beside the solid: nothing of it is solved.
        of = of[(of >= 0).all(axis=1)]
        if len(of):
            surfaces[entity] = of
    return Mesh(nodes, of_tets, _outward(nodes, of_tets, surfaces))


def _outward(nodes: np.ndarray, tets: np.ndarray, surfaces: dict[int, np.ndarray]) -> dict[int, np.ndarray]:
    """Turns each surface triangle so that its normal leads away from the tetrahedron it is a side of."""
    # Each side of each tetrahedron, by its corners in order, with the corner across from it.
    sides = {}
    for a, b, c, d in tets[:, :4].tolist():
        for side, across in (((a, b, c), d), ((a, b, d), c), ((a, c, d), b), ((b, c, d), a)):
            sides[tuple(sorted(side))] = across
    turned = {}
    for entity, triangles in surfaces.items():
        across = np.array([sides.get(tuple(sorted(corners)), -1) for corners in triangles[:, :3].tolist()])
        triangles = triangles[across >= 0]
        across = across[across >= 0]
        a, b, c = (nodes[triangles[:, i]] for i in range(3))
        inward = np.einsum("ij,ij->i", np.cross(b - a, c - a), nodes[across] - a) > 0
        triangles = triangles.copy()
        triangles[inward] = triangles[inward][:, [0, 2, 1, 5, 4, 3]]
        if len(triangles):
            turned[entity] = triangles
    return turned


def pieces(tets: np.ndarray, count: int) -> int:
    """How many pieces that share no node the tetrahedra make."""
    parent = list(range(count))

    def root(node: int) -> int:
        while parent[node] != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node

    for corners in tets[:, :4].tolist():
        first = root(corners[0])
        for other in corners[1:]:
            parent[root(other)] = first
    return len({root(node) for node in np.unique(tets[:, :4]).tolist()})


def _spaced(number: int) -> str:
    return f"{number:,}".replace(",", " ")


def hold_to(elements: int, most: int, size_mm: float) -> None:
    """Refuses a mesh too big to solve, with the size that would fit.

    The elements of a solid block go as the cube of one over the size, and of a thin wall nearly as the square. The
    square is taken, so that the size said fits a thin wall too, and is coarser than a block needs.
    """
    if elements <= most:
        return
    # Rounded first, so that a size that comes out whole is not rounded past by the last bit of a float.
    fits = math.ceil(round(size_mm * math.sqrt(elements / most) * 10, 6)) / 10
    raise EngineError(
        "too_big",
        f"The mesh has {_spaced(elements)} elements, past the {_spaced(most)} a study may solve: set mesh_mm to {fits:.1f} or more",
        "mesh",
    )


def _next_step(size_mm: float) -> str:
    return f"Try mesh_mm {size_mm / 2:.1f}, or check the part with torno's checks"


def make_mesh(step: Path, out: Path, size_mm: float, limit_s: float, log: Path) -> Mesh:
    """Meshes the STEP in `out`, where it leaves nothing but what it adds to `log`."""
    # Names of gmsh's own, so that none is the file the job names.
    work = [out / "gmsh.step", out / "gmsh.geo", out / "gmsh.msh"]
    copy, geo, msh = work

    def refused(why: str) -> EngineError:
        return EngineError("mesh", f"{why}. {_next_step(size_mm)}", "mesh")

    try:
        # A copy beside the script, so that no path has to be quoted in it.
        try:
            shutil.copyfile(step, copy)
        except OSError as error:
            raise EngineError("mesh", f"the part's STEP file cannot be read: {error.strerror}", "mesh") from None
        geo.write_text(geo_text(copy.name, size_mm))
        done = run(_command(geo.name, "-3", "-nopopup", "-format", "msh41", "-o", msh.name), cwd=out, limit_s=limit_s, log=log)
        if done.timed_out:
            raise EngineError("timeout", f"gmsh did not finish in {limit_s:.0f} s. Set mesh_mm coarser, or check the part with torno's checks", "mesh")
        said = last_line_of(done.output)
        if done.code != 0 or not msh.is_file():
            raise refused(f"gmsh could not mesh the part: {said or f'it exited with {done.code}'}")
        # gmsh exits 0 over a file it could not read, and over a part that is no solid: what it wrote tells.
        made = read_msh(msh)
        if not len(made.tets):
            errored = said.startswith("Error")
            raise refused(f"gmsh made no tetrahedron: {said}" if errored else "gmsh made no tetrahedron: the part is not a closed solid")
        found = pieces(made.tets, len(made.nodes))
        if found > 1:
            raise EngineError(
                "mesh", f"The part meshes into {found} pieces that do not touch, and a study solves one solid. Check the part with torno's checks", "mesh"
            )
        return made
    finally:
        for path in work:
            path.unlink(missing_ok=True)
