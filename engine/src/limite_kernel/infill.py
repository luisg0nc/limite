"""A part printed with infill, taken as a solid skin and a core that is the same every way but weaker.

The skin is each element whose centre lies nearer the part's surface than the skin is thick: `top_bottom_mm` from the
surface that lies flat on the bed or faces away from it, `walls_mm` from the rest. So the skin follows the mesh: where
elements are much larger than the skin is thick, it is as thick as they make it.
"""

from __future__ import annotations

import math
from dataclasses import replace
from typing import TYPE_CHECKING

import numpy as np
from scipy.spatial import cKDTree

from .events import EngineError
from .faces import distances_to_flat
from .mesh import QUARTERS, Mesh

if TYPE_CHECKING:  # `job` reads the patterns from here.
    from .job import Material, Print, Vec3

#: What each pattern's stiffness and strength are, of a solid's times the share of it that is filled.
PATTERN_FACTOR = {
    "gyroid": 1.0,
    "cubic": 1.0,
    "grid": 0.9,
    "triangles": 0.9,
    "honeycomb": 0.95,
    "lines": 0.6,
    "concentric": 0.6,
    "other": 0.6,
}

#: A surface turned no more than this from flat on the bed is a top or a bottom.
FLAT_DEGREES = 45.0

# What an empty core keeps, of the solid: CalculiX cannot solve an element of no stiffness.
_NOTHING = 1e-4
_AT_ONCE = 2000


def _near(centres: np.ndarray, triangles: np.ndarray, thickness: float) -> np.ndarray:
    """Whether each centre lies nearer than `thickness` to one of these flat triangles, (K, 3, 3).

    A KD tree of the triangles' middles settles most: a middle is on its triangle, so one nearer than `thickness` is
    enough, and no point of a triangle is farther than `spread` from its middle. Only what lies between is measured.
    """
    found = np.zeros(len(centres), dtype=bool)
    if not thickness > 0 or not len(triangles):
        return found
    middles = triangles.mean(axis=1)
    spread = float(np.linalg.norm(triangles - middles[:, None], axis=2).max())
    tree = cKDTree(middles)
    reach = thickness + spread
    nearest, _ = tree.query(centres, distance_upper_bound=reach)
    found[nearest < thickness] = True
    between = np.flatnonzero((nearest >= thickness) & (nearest < reach))
    for start in range(0, len(between), _AT_ONCE):
        some = between[start : start + _AT_ONCE]
        close = tree.query_ball_point(centres[some], reach)
        of_triangle = np.concatenate([np.asarray(one, dtype=np.int64) for one in close])
        of_centre = np.repeat(some, [len(one) for one in close])
        distance = distances_to_flat(triangles[of_triangle], centres[of_centre])
        found[of_centre[distance < thickness]] = True
    return found


def skin_elements(mesh: Mesh, down: Vec3, printed: Print) -> np.ndarray:
    """Of each tetrahedron, whether it is skin. The rest is core."""
    surface = np.vstack(list(mesh.surfaces.values()))
    # Each curved triangle as the four flat ones it holds, which pass through its mid-side nodes.
    flat = mesh.nodes[surface[:, QUARTERS].reshape(-1, 3)]
    normals = np.cross(flat[:, 1] - flat[:, 0], flat[:, 2] - flat[:, 0])
    lies_flat = np.abs(normals @ np.array(down)) > math.cos(math.radians(FLAT_DEGREES)) * np.linalg.norm(normals, axis=1)
    centres = mesh.nodes[mesh.tets[:, :4]].mean(axis=1)
    return _near(centres, flat[lies_flat], printed.top_bottom_mm) | _near(centres, flat[~lies_flat], printed.walls_mm)


def core_nodes(mesh: Mesh, skin: np.ndarray) -> np.ndarray:
    """Of each node, whether every element that has it is core.

    A node the skin shares is of the skin: CalculiX gives a node one stress, the average of its elements', and the
    stiffer ones carry more of it. The core's stiffness and strength are down by the same share, so at the same strain
    the core is as near its limit as the skin and no nearer: held to the core's limit, that average would be far over.
    """
    of_core = np.ones(len(mesh.nodes), dtype=bool)
    of_core[mesh.tets[skin].reshape(-1)] = False
    return of_core


def _share(printed: Print) -> float:
    """What the core's stiffness and strengths are of the solid's."""
    return printed.infill.percent / 100 * PATTERN_FACTOR[printed.infill.pattern]


def core_material(material: Material) -> Material:
    """The core of a part of this material: its stiffness and strengths down by the share filled and the pattern, its
    weight by the share filled."""
    share = max(_share(material.print), _NOTHING)
    layers = material.layers
    return replace(
        material,
        e_mpa=material.e_mpa * share,
        density=material.density * max(material.print.infill.percent / 100, _NOTHING),
        limit_mpa=material.limit_mpa * share,
        layers=replace(layers, e_z_mpa=layers.e_z_mpa * share, pull_z_mpa=layers.pull_z_mpa * share, shear_z_mpa=layers.shear_z_mpa * share),
    )


def core_of(mesh: Mesh, material: Material) -> tuple[np.ndarray, Material] | None:
    """Which elements are skin, and what the core is made of. None for a part solid all through."""
    if material.print is None:
        return None
    skin = skin_elements(mesh, material.down, material.print)
    if not skin.any() and not _share(material.print) > 0:
        raise EngineError("mesh", "The infill is 0% and no element of the mesh lies within the walls: set mesh_mm finer", "mesh")
    return skin, core_material(material)
