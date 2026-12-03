"""What the app's scene draws of a solve: ``study.glb``, its ref map, and ``probe.bin``.

The ``.glb`` has two nodes, both the mesh's outer triangles coloured by von Mises: ``stress``, as the part is, and
``bent``, see-through and moved by the displacements times the drawn scale. Millimetres, Z up, in the part's frame. The
colours are values, so both materials are unlit: a shade would read as a lower stress.
"""

import json
import struct
from pathlib import Path
from typing import Any

import numpy as np

from .mesh import QUARTERS, Mesh
from .results import colours

_FLOAT, _UINT = 5126, 5125
_VERTICES, _INDICES = 34962, 34963
BENT_ALPHA = 0.4
NODES = ("stress", "bent")


def _material(alpha: float) -> dict[str, Any]:
    material: dict[str, Any] = {
        "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, alpha], "metallicFactor": 0, "roughnessFactor": 1},
        "extensions": {"KHR_materials_unlit": {}},
        "doubleSided": True,
    }
    if alpha < 1:
        material["alphaMode"] = "BLEND"
    return material


def _chunk(kind: bytes, data: bytes, fill: bytes) -> bytes:
    data += fill * (-len(data) % 4)
    return struct.pack("<I4s", len(data), kind) + data


def _glb(surfaces: dict[str, np.ndarray], colour: np.ndarray, indices: np.ndarray) -> bytes:
    binary = bytearray()
    views: list[dict[str, Any]] = []
    accessors: list[dict[str, Any]] = []

    def add(values: np.ndarray, target: int, bounds: bool = False) -> int:
        data = values.tobytes()
        views.append({"buffer": 0, "byteOffset": len(binary), "byteLength": len(data), "target": target})
        binary.extend(data)
        accessor: dict[str, Any] = {"bufferView": len(views) - 1, "count": len(values)}
        accessor["componentType"] = _FLOAT if values.dtype.kind == "f" else _UINT
        accessor["type"] = "VEC3" if values.ndim == 2 else "SCALAR"
        if bounds:
            accessor["min"], accessor["max"] = values.min(axis=0).tolist(), values.max(axis=0).tolist()
        accessors.append(accessor)
        return len(accessors) - 1

    painted = add(colour.astype("<f4"), _VERTICES)
    drawn = add(indices.astype("<u4"), _INDICES)
    meshes = [
        {"primitives": [{"attributes": {"POSITION": add(at.astype("<f4"), _VERTICES, bounds=True), "COLOR_0": painted}, "indices": drawn, "material": i}]}
        for i, at in enumerate(surfaces.values())
    ]
    document = {
        "asset": {"version": "2.0", "generator": "limite"},
        "extensionsUsed": ["KHR_materials_unlit"],
        "scene": 0,
        "scenes": [{"nodes": list(range(len(surfaces)))}],
        "nodes": [{"name": name, "mesh": i} for i, name in enumerate(surfaces)],
        "meshes": meshes,
        "materials": [_material(1), _material(BENT_ALPHA)],
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{"byteLength": len(binary)}],
    }
    chunks = _chunk(b"JSON", json.dumps(document, separators=(",", ":"), allow_nan=False).encode(), b" ")
    chunks += _chunk(b"BIN\0", bytes(binary), b"\0")
    return struct.pack("<4sII", b"glTF", 2, 12 + len(chunks)) + chunks


def draw(out: Path, mesh: Mesh, mises: np.ndarray, displacement: np.ndarray, scale: float) -> None:
    """Writes the three files into `out`. `mises` and `displacement` are of each node of the mesh."""
    triangles = np.vstack(list(mesh.surfaces.values()))
    surface = np.unique(triangles)
    place = np.zeros(len(mesh.nodes), dtype=np.int64)
    place[surface] = np.arange(len(surface))
    indices = place[triangles][:, QUARTERS].reshape(-1)

    still = mesh.nodes[surface]
    moved = displacement[surface]
    values = mises[surface]
    srgb = colours(values, float(mises.max()))
    # A glTF vertex colour is linear light, and the screen turns it back: so what is seen is the legend's colour.
    linear = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)

    (out / "study.glb").write_bytes(_glb(dict(zip(NODES, (still, still + scale * moved))), linear, indices))
    (out / "study.refs.json").write_text(json.dumps({"format": 1, "nodes": {name: name for name in NODES}, "ranges": []}))
    probe = np.column_stack([still, values, np.linalg.norm(moved, axis=1)])
    (out / "probe.bin").write_bytes(probe.astype("<f4").tobytes())
