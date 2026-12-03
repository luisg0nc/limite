"""Matching each referenced face to one surface of the mesh, by its area, the centre of its area and, of a plane, its
normal.

torno's `centre` is the centre of a face's area only for a plane. For any other face it is a point on it (a full bore's
is a radius from its axis), so the centre of its area is worked out from the mesh torno draws it with. The point is what
is left when that finds no surface, or more than one.
"""

from __future__ import annotations

import math
from typing import TYPE_CHECKING

import numpy as np

from .events import EngineError
from .mesh import Mesh

if TYPE_CHECKING:  # `job` reads `infill`, which measures with what is here.
    from .job import Face, FaceMesh

AREA_SHARE, LEAST_AREA_MM2 = 0.01, 0.01
CENTRE_MM, CENTRE_SHARE = 0.05, 0.001
NORMAL_DEGREES = 2.0

# A rule of six points on a triangle, exact to the fourth degree (Dunavant). The weights add to 1.
_RULE = [
    (weight, point)
    for weight, a, b in (
        (0.223381589678011, 0.445948490915965, 0.108103018168070),
        (0.109951743655322, 0.091576213509771, 0.816847572980459),
    )
    for point in ((a, a, b), (a, b, a), (b, a, a))
]


def _shapes(l1: float, l2: float, l3: float):
    """The 6-node triangle's shape functions at a point, and their slopes along l2 and l3."""
    values = [l1 * (2 * l1 - 1), l2 * (2 * l2 - 1), l3 * (2 * l3 - 1), 4 * l1 * l2, 4 * l2 * l3, 4 * l3 * l1]
    along2 = [1 - 4 * l1, 4 * l2 - 1, 0, 4 * (l1 - l2), 4 * l3, -4 * l3]
    along3 = [1 - 4 * l1, 0, 4 * l3 - 1, -4 * l2, 4 * l2, 4 * (l1 - l3)]
    return np.array(values), np.array(along2), np.array(along3)


def integrals(nodes: np.ndarray, triangles: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Of each curved triangle: its area, its first moment (the integral of the position) and its area vector."""
    at = nodes[triangles]  # (K, 6, 3)
    areas = np.zeros(len(triangles))
    moments = np.zeros((len(triangles), 3))
    vectors = np.zeros((len(triangles), 3))
    for weight, point in _RULE:
        values, along2, along3 = _shapes(*point)
        cross = np.cross(np.einsum("n,knd->kd", along2, at), np.einsum("n,knd->kd", along3, at))
        # Half, for the area of the triangle of reference.
        piece = weight / 2 * np.linalg.norm(cross, axis=1)
        areas += piece
        moments += piece[:, None] * np.einsum("n,knd->kd", values, at)
        vectors += weight / 2 * cross
    return areas, moments, vectors


def surface_geometry(nodes: np.ndarray, triangles: np.ndarray) -> tuple[float, list[float], list[float]]:
    """A surface's area, the centre of that area, and its mean outward normal (zero for one that closes on itself)."""
    areas, moments, vectors = integrals(nodes, triangles)
    area = float(areas.sum())
    total = vectors.sum(axis=0)
    length = float(np.linalg.norm(total))
    normal = total / length if length > 1e-9 * area else np.zeros(3)
    return area, (moments.sum(axis=0) / area).tolist(), normal.tolist()


def mesh_centre(drawn: FaceMesh) -> list[float]:
    """The centre of the area of a mesh of flat triangles."""
    corners = drawn.positions[drawn.triangles]
    areas = np.linalg.norm(np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), axis=1)
    return (areas @ corners.mean(axis=1) / areas.sum()).tolist()


# A curved triangle is measured to as this many flat ones to a side, which follow it closely enough at any mesh size.
_PIECES = 8


def _pieces() -> np.ndarray:
    """(P, 3, 6): what each corner of each small triangle takes of the six nodes."""

    def corner(i: int, j: int) -> np.ndarray:
        return _shapes(1 - (i + j) / _PIECES, i / _PIECES, j / _PIECES)[0]

    found = []
    for i in range(_PIECES):
        for j in range(_PIECES - i):
            found.append([corner(i, j), corner(i + 1, j), corner(i, j + 1)])
            if i + j < _PIECES - 1:
                found.append([corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)])
    return np.array(found)


def distances_to_flat(triangles: np.ndarray, point: np.ndarray) -> np.ndarray:
    """The distance from a point to each of these flat triangles, (K, 3, 3): one point, or one for each triangle."""
    a, b, c = np.moveaxis(triangles, 1, 0)
    normal = np.cross(b - a, c - a)
    length = np.linalg.norm(normal, axis=1)
    flat = length > 0
    normal[flat] /= length[flat, None]
    height = np.einsum("ij,ij->i", point - a, normal)
    foot = point - height[:, None] * normal
    inside = flat.copy()
    nearest = np.full(len(triangles), np.inf)
    for start, end in ((a, b), (b, c), (c, a)):
        side = end - start
        inside &= np.einsum("ij,ij->i", np.cross(side, foot - start), normal) >= 0
        along = np.clip(np.einsum("ij,ij->i", point - start, side) / np.maximum(np.einsum("ij,ij->i", side, side), 1e-30), 0, 1)
        nearest = np.minimum(nearest, np.linalg.norm(point - start - along[:, None] * side, axis=1))
    nearest[inside] = np.abs(height[inside])
    return nearest


def _distance_to_flat(triangles: np.ndarray, point: np.ndarray) -> float:
    """The distance from a point to the nearest of these flat triangles."""
    return float(distances_to_flat(triangles, point).min())


def holds(nodes: np.ndarray, triangles: np.ndarray, point: tuple[float, float, float], reach: float) -> bool:
    """Whether a point is on a surface of curved triangles, within `reach`."""
    at = nodes[triangles]  # (K, 6, 3)
    where = np.array(point)
    # Only the triangles whose box comes near: a curved one stays within half its own size of its nodes' box.
    low, high = at.min(axis=1), at.max(axis=1)
    spare = reach + (high - low).max(axis=1, keepdims=True) / 2
    near = ((where >= low - spare) & (where <= high + spare)).all(axis=1)
    if not near.any():
        return False
    small = np.einsum("pcn,knd->kpcd", _pieces(), at[near]).reshape(-1, 3, 3)
    return _distance_to_flat(small, where) <= reach


def match(faces: dict[str, Face], mesh: Mesh) -> dict[str, int]:
    """The surface each face is. One that is none, or two, fails the solve: a load never goes to a guess."""
    diagonal = float(np.linalg.norm(mesh.nodes.max(axis=0) - mesh.nodes.min(axis=0)))
    reach = max(CENTRE_MM, CENTRE_SHARE * diagonal)
    surfaces = {number: surface_geometry(mesh.nodes, triangles) for number, triangles in mesh.surfaces.items()}
    least_cosine = math.cos(math.radians(NORMAL_DEGREES))

    def centred(numbers: list[int], centre) -> list[int]:
        return [number for number in numbers if math.dist(surfaces[number][1], centre) <= reach]

    def candidates(face: Face) -> list[int]:
        sized = [n for n, (area, _, _) in surfaces.items() if abs(area - face.area) <= max(AREA_SHARE * face.area, LEAST_AREA_MM2)]
        if face.type == "plane":
            # Its centre is that of its area, exact, so nothing else is asked: its mesh and a point on it add nothing.
            turned = [n for n in sized if float(np.dot(surfaces[n][2], face.normal)) / math.hypot(*face.normal) >= least_cosine]
            return centred(turned, face.centre)
        like = [] if face.mesh is None else centred(sized, mesh_centre(face.mesh))
        if len(like) == 1:
            return like
        # The point on the face: it finds one that no centre did, or tells apart surfaces that share one.
        on = [n for n in (like or sized) if holds(mesh.nodes, mesh.surfaces[n], face.centre, reach)]
        return on if len(on) == 1 or not like else like

    found = {}
    for ref, face in faces.items():
        like = candidates(face)
        if len(like) != 1:
            how_many = "no surface of the mesh" if not like else f"{len(like)} surfaces"
            raise EngineError("face", f"{ref} matches {how_many}", "mesh")
        found[ref] = like[0]
    return found
