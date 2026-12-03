import json
import struct

import numpy as np
import pytest

from limite_kernel.glb import draw


def chunks(data: bytes):
    magic, version, length = struct.unpack_from("<4sII", data)
    assert (magic, version, length) == (b"glTF", 2, len(data))
    found, at = {}, 12
    while at < len(data):
        size, kind = struct.unpack_from("<I4s", data, at)
        assert size % 4 == 0
        found[kind] = data[at + 8 : at + 8 + size]
        at += 8 + size
    return json.loads(found[b"JSON"]), found[b"BIN\0"]


def read(document, binary, accessor: int) -> np.ndarray:
    told = document["accessors"][accessor]
    view = document["bufferViews"][told["bufferView"]]
    dtype = {5126: "<f4", 5125: "<u4"}[told["componentType"]]
    wide = {"SCALAR": 1, "VEC3": 3}[told["type"]]
    values = np.frombuffer(binary, dtype, told["count"] * wide, view["byteOffset"])
    return values.reshape(-1, wide) if wide > 1 else values


@pytest.fixture
def drawn(tmp_path, cube):
    count = len(cube.nodes)
    mises = cube.nodes[:, 2].copy()  # 0 at the bottom, 10 at the top
    displacement = np.zeros((count, 3))
    displacement[:, 0] = cube.nodes[:, 2] / 100  # the top goes 0.1 mm in x
    draw(tmp_path, cube, mises, displacement, 8.0)
    return tmp_path


def outer(cube) -> np.ndarray:
    return np.unique(np.vstack(list(cube.surfaces.values())))


def test_two_nodes_both_the_outer_triangles(drawn, cube):
    document, binary = chunks((drawn / "study.glb").read_bytes())
    assert [node["name"] for node in document["nodes"]] == ["stress", "bent"]
    surface = outer(cube)
    triangles = sum(len(each) for each in cube.surfaces.values())
    for node in document["nodes"]:
        (primitive,) = document["meshes"][node["mesh"]]["primitives"]
        assert set(primitive["attributes"]) == {"POSITION", "COLOR_0"}
        assert len(read(document, binary, primitive["attributes"]["POSITION"])) == len(surface)
        # Each 6-node triangle is drawn as the four it holds.
        indices = read(document, binary, primitive["indices"])
        assert len(indices) == triangles * 4 * 3 and indices.max() == len(surface) - 1
    still, bent = (read(document, binary, document["meshes"][i]["primitives"][0]["attributes"]["POSITION"]) for i in (0, 1))
    np.testing.assert_allclose(still, cube.nodes[surface], atol=1e-5)
    # Moved by the displacement times the drawn scale.
    np.testing.assert_allclose(bent[:, 0], still[:, 0] + 8 * still[:, 2] / 100, atol=1e-5)
    position = document["accessors"][document["meshes"][0]["primitives"][0]["attributes"]["POSITION"]]
    assert position["min"] == [0, 0, 0] and position["max"] == [10, 10, 10]


def test_the_triangles_of_a_node_are_turned_outward(drawn):
    document, binary = chunks((drawn / "study.glb").read_bytes())
    primitive = document["meshes"][0]["primitives"][0]
    at = read(document, binary, primitive["attributes"]["POSITION"]).astype(float)
    a, b, c = np.moveaxis(at[read(document, binary, primitive["indices"]).reshape(-1, 3)], 1, 0)
    cross = np.cross(b - a, c - a)
    assert (np.einsum("ij,ij->i", cross, (a + b + c) / 3 - 5) > 0).all()
    assert np.linalg.norm(cross, axis=1).sum() / 2 == pytest.approx(600, rel=1e-5)


def test_the_colours_are_the_ramp_s_and_the_materials_flat(drawn, cube):
    from limite_kernel.results import RAMP

    document, binary = chunks((drawn / "study.glb").read_bytes())
    primitive = document["meshes"][0]["primitives"][0]
    colour = read(document, binary, primitive["attributes"]["COLOR_0"])
    at = read(document, binary, primitive["attributes"]["POSITION"])

    def linear(hex_colour):
        parts = np.array([int(hex_colour[i : i + 2], 16) / 255 for i in (1, 3, 5)])
        return np.where(parts <= 0.04045, parts / 12.92, ((parts + 0.055) / 1.055) ** 2.4)

    # A glTF vertex colour is linear: the screen then shows the legend's own colour.
    np.testing.assert_allclose(colour[at[:, 2] == 0], np.tile(linear(RAMP[0]["colour"]), ((at[:, 2] == 0).sum(), 1)), atol=1e-6)
    np.testing.assert_allclose(colour[at[:, 2] == 10], np.tile(linear(RAMP[-1]["colour"]), ((at[:, 2] == 10).sum(), 1)), atol=1e-6)

    stress, bent = (document["materials"][document["meshes"][i]["primitives"][0]["material"]] for i in (0, 1))
    assert "alphaMode" not in stress and stress["pbrMetallicRoughness"]["baseColorFactor"] == [1, 1, 1, 1]
    assert bent["alphaMode"] == "BLEND" and bent["pbrMetallicRoughness"]["baseColorFactor"] == [1, 1, 1, 0.4]
    # No light changes a colour that means a value.
    assert document["extensionsUsed"] == ["KHR_materials_unlit"]
    assert all("KHR_materials_unlit" in one["extensions"] for one in document["materials"])


def test_the_ref_map(drawn):
    assert json.loads((drawn / "study.refs.json").read_text()) == {"format": 1, "nodes": {"stress": "stress", "bent": "bent"}, "ranges": []}


def test_the_probe_s_five_numbers_a_surface_node(drawn, cube):
    surface = outer(cube)
    values = np.fromfile(drawn / "probe.bin", "<f4")
    assert len(values) == 5 * len(surface)
    rows = values.reshape(-1, 5)
    np.testing.assert_allclose(rows[:, :3], cube.nodes[surface], atol=1e-5)
    np.testing.assert_allclose(rows[:, 3], cube.nodes[surface, 2], atol=1e-5)
    np.testing.assert_allclose(rows[:, 4], cube.nodes[surface, 2] / 100, atol=1e-6)
