"""The CalculiX input. Units are mm, N, MPa and tonne/mm³, which CalculiX takes as they are given."""

import numpy as np

from .faces import integrals
from .job import Material, Vec3
from .mesh import Mesh

# gmsh and CalculiX number the tetrahedron's mid-side nodes the same but for the last two.
_ORDER = [0, 1, 2, 3, 4, 5, 6, 7, 9, 8]
_ON_A_LINE = 12


def force_shares(nodes: np.ndarray, triangles: np.ndarray, force: Vec3) -> dict[int, np.ndarray]:
    """A force spread over these triangles by area, as what each node takes, in N.

    Of an even pull on a 6-node triangle, each mid-side node takes a third and the corners nothing.
    """
    areas, _, _ = integrals(nodes, triangles)
    return _to_mid_sides(triangles, (areas / areas.sum())[:, None] * np.array(force))


def pressure_shares(nodes: np.ndarray, triangles: np.ndarray, pressure_mpa: float) -> dict[int, np.ndarray]:
    """A pressure on these triangles, which face outward, as what each node takes, in N: into the part along each
    triangle's normal when over 0, and spread within a triangle as a force is."""
    _, _, vectors = integrals(nodes, triangles)
    return _to_mid_sides(triangles, -pressure_mpa * vectors)


def _to_mid_sides(triangles: np.ndarray, forces: np.ndarray) -> dict[int, np.ndarray]:
    """Of each triangle's force, a third to each of its mid-side nodes."""
    shares: dict[int, np.ndarray] = {}
    for triangle, third in zip(triangles.tolist(), forces / 3):
        for node in triangle[3:]:
            shares[node] = shares.get(node, 0) + third
    return shares


def _numbers(values: list[int]) -> list[str]:
    return [", ".join(str(one) for one in values[i : i + _ON_A_LINE]) for i in range(0, len(values), _ON_A_LINE)]


def orientation(down: Vec3) -> tuple[Vec3, Vec3]:
    """The two points of a rectangular `*ORIENTATION` whose local z is the way the print grew, `-down`: a on local x,
    and b, with a × b along local z. The material is the same every way within a layer, so which a is taken is free."""
    grew = -np.array(down, dtype=float)
    grew /= np.linalg.norm(grew)
    helper = np.array([1.0, 0, 0]) if abs(grew[0]) < 0.9 else np.array([0, 1.0, 0])
    along = helper - (helper @ grew) * grew
    along /= np.linalg.norm(along)
    # `+ 0.0` so that no -0 is written.
    return tuple((along + 0.0).tolist()), tuple((np.cross(grew, along) + 0.0).tolist())


def engineering_constants(material: Material) -> tuple[float, ...]:
    """E1 E2 E3, ν12 ν13 ν23, G12 G13 G23 of a printed material, 3 across the layers. Within a layer the numbers are the
    material's own. Across them the stiffness is `e_z`, and ν and the shear modulus are the layer's scaled by
    `e_z / e`: no datasheet gives them, and layers as stiff as the rest are then an even material."""
    e, nu, e_z = material.e_mpa, material.poisson, material.layers.e_z_mpa
    shear = e / (2 * (1 + nu))
    scale = e_z / e
    return (e, e, e_z, nu, nu * scale, nu * scale, shear, shear * scale, shear * scale)


def _elastic(material: Material) -> list[str]:
    if material.layers is None:
        return ["*ELASTIC", f"{material.e_mpa:.10g}, {material.poisson:.10g}"]
    constants = [f"{one:.10g}" for one in engineering_constants(material)]
    return ["*ELASTIC, TYPE=ENGINEERING CONSTANTS", ", ".join(constants[:8]), constants[8]]


def _materials(sets: list[tuple[str, str, Material]], material: Material) -> list[str]:
    """Each set of elements with a material of its own name, and the one orientation of a printed part's."""
    lines = []
    for _, name, of in sets:
        lines += [f"*MATERIAL, NAME={name}", *_elastic(of), "*DENSITY", f"{of.density:.10g}"]
    turned = ""
    if material.layers is not None:
        along, within = orientation(material.down)
        lines += ["*ORIENTATION, NAME=LAYERS, SYSTEM=RECTANGULAR", ", ".join(f"{one:.10g}" for one in (*along, *within))]
        turned = ", ORIENTATION=LAYERS"
    return lines + [f"*SOLID SECTION, ELSET={elements}, MATERIAL={name}{turned}" for elements, name, _ in sets]


def _sets(material: Material, core: tuple[np.ndarray, Material] | None) -> tuple[list[str], list[tuple[str, str, Material]]]:
    """The lines that name the elements of the skin and of the core, and which material each set is of. A part that is
    all one of them has no set of its own: CalculiX takes no empty one."""
    if core is not None:
        skin, of_core = core
        if skin.any() and not skin.all():
            lines = []
            for name, elements in (("SKIN", skin), ("CORE", ~skin)):
                lines += [f"*ELSET, ELSET={name}", *_numbers((np.flatnonzero(elements) + 1).tolist())]
            return lines, [("SKIN", "SKIN", material), ("CORE", "CORE", of_core)]
        if not skin.any():
            material = of_core
    return [], [("EALL", "PART", material)]


#: mm/s².
GRAVITY = 9810


def deck_text(
    mesh: Mesh,
    *,
    fixed: np.ndarray,
    loads: dict[int, np.ndarray],
    material: Material,
    core: tuple[np.ndarray, Material] | None = None,
    gravity: Vec3 | None = None,
) -> str:
    """`fixed`: the nodes held in x, y and z. `loads`: the force on each loaded node, all loads added up, since
    CalculiX is told of each node once. `core`: of a part with infill, which elements are skin and what the rest are
    of. `gravity`: the way it pulls, when the part's own weight is a load. Nodes and elements are numbered from 1."""
    lines = ["*NODE, NSET=NALL"]
    lines += [f"{i}, {x:.10g}, {y:.10g}, {z:.10g}" for i, (x, y, z) in enumerate(mesh.nodes.tolist(), start=1)]
    lines.append("*ELEMENT, TYPE=C3D10, ELSET=EALL")
    lines += [
        ", ".join(str(one) for one in [i, *(tet[place] + 1 for place in _ORDER)])
        for i, tet in enumerate(mesh.tets.tolist(), start=1)
    ]
    of_sets, sets = _sets(material, core)
    lines += [
        *of_sets,
        *_materials(sets, material),
        "*NSET, NSET=FIXED",
        *_numbers([int(node) + 1 for node in fixed]),
        "*BOUNDARY",
        "FIXED, 1, 3",
        "*STEP",
        "*STATIC",
    ]
    on_nodes = [
        f"{node + 1}, {axis}, {value:.10g}"
        for node in sorted(loads)
        for axis, value in enumerate(loads[node].tolist(), start=1)
        if value != 0
    ]
    if on_nodes:
        lines += ["*CLOAD", *on_nodes]
    if gravity is not None:
        lines += ["*DLOAD", f"EALL, GRAV, {GRAVITY}, {', '.join(f'{one + 0.0:.10g}' for one in gravity)}"]
    lines += ["*NODE FILE", "U", "*EL FILE", "S", "*END STEP"]
    return "".join(f"{line}\n" for line in lines)
