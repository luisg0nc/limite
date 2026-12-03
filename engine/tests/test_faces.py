import math

import numpy as np
import pytest

from limite_kernel import mesh
from limite_kernel.events import EngineError
from limite_kernel.faces import match, surface_geometry
from limite_kernel.job import Face, FaceMesh

# The plate: 40 x 30 x 5 mm with an 8 mm bore through it at (20, 15). In the fixture the bore is surface 7.
BORE_AREA = 2 * math.pi * 4 * 5
#: Where torno puts the centre of the full bore: not on its axis, but on the surface, at the middle of its parameters.
ON_THE_BORE = (16.0, 15.0, 2.5)


def arc_mesh(turn: float = 2 * math.pi, steps: int = 32, radius: float = 4.0) -> FaceMesh:
    """A face of the bore as torno draws one: flat triangles, a corner every 0.2 rad or so."""
    angles = np.linspace(0, turn, steps + 1)
    ring = np.column_stack([20 + radius * np.cos(angles), 15 + radius * np.sin(angles)])
    positions = [(x, y, z) for z in (0.0, 5.0) for x, y in ring]
    top = steps + 1
    triangles = [corner for i in range(steps) for corner in (i, i + 1, top + i + 1, i, top + i + 1, top + i)]
    return FaceMesh(np.array(positions), np.array(triangles).reshape(-1, 3))


def bore(**changes) -> Face:
    told = {"type": "cylinder", "area": BORE_AREA, "centre": ON_THE_BORE, "mesh": arc_mesh()}
    told.update(changes)
    return Face(**told)


@pytest.fixture
def plate(fixtures):
    return mesh.read_msh(fixtures / "plate.msh")


def test_a_bore_matches_by_the_centre_of_its_area(plate):
    area, centre, _ = surface_geometry(plate.nodes, plate.surfaces[7])
    assert area == pytest.approx(BORE_AREA, rel=0.001)
    # The centre of the bore's area is on its axis, a radius from the point torno calls its centre.
    assert centre == pytest.approx([20, 15, 2.5], abs=0.01)
    assert match({"plate/body/F7": bore()}, plate) == {"plate/body/F7": 7}


def test_the_centre_of_area_comes_from_the_face_mesh_and_not_from_the_point(plate):
    # A point that is nowhere near: the face mesh alone finds it.
    assert match({"plate/body/F7": bore(centre=(0.0, 0.0, 0.0))}, plate) == {"plate/body/F7": 7}


def test_with_no_face_mesh_a_point_on_the_surface_finds_a_curved_face(plate):
    assert match({"plate/body/F7": bore(mesh=None)}, plate) == {"plate/body/F7": 7}


def test_a_face_mesh_whose_centre_matches_nothing_leaves_the_point(plate):
    # Half a turn's mesh has its centre off the axis.
    half = arc_mesh(math.pi, 16)
    assert match({"plate/body/F7": bore(mesh=half)}, plate) == {"plate/body/F7": 7}


@pytest.mark.parametrize("point", [(16.2, 15.0, 2.5), (20.0, 15.0, 8.0), (14.0, 15.0, 2.5)])
def test_a_point_off_the_surface_finds_nothing(plate, point):
    with pytest.raises(EngineError) as error:
        match({"plate/body/F7": bore(centre=point, mesh=None)}, plate)
    assert error.value.message == "plate/body/F7 matches no surface of the mesh"


def test_the_area_rule_holds_whatever_finds_the_face(plate):
    for one in (bore(area=BORE_AREA * 1.02), bore(area=BORE_AREA * 1.02, mesh=None)):
        with pytest.raises(EngineError):
            match({"plate/body/F7": one}, plate)


def test_a_point_on_a_curve_between_mesh_nodes(plate):
    # Between its nodes the surface is curved, and a point of the true cylinder is on it.
    for angle in (0.1, 1.234, 2.9, 5.5):
        point = (20 + 4 * math.cos(angle), 15 + 4 * math.sin(angle), 1.37)
        assert match({"plate/body/F7": bore(centre=point, mesh=None)}, plate) == {"plate/body/F7": 7}


def test_of_two_surfaces_with_one_centre_and_area_the_point_tells(plate):
    # A second tube on the same axis: half the radius and twice as long, so the same area about the same centre.
    inner = (plate.nodes - [20, 15, 2.5]) * [0.5, 0.5, 2] + [20, 15, 2.5]
    plate.surfaces[8] = plate.surfaces[7] + len(plate.nodes)
    plate.nodes = np.vstack([plate.nodes, inner])
    assert match({"plate/body/F7": bore()}, plate) == {"plate/body/F7": 7}
    assert match({"plate/body/F8": bore(centre=(18.0, 15.0, 2.5), mesh=arc_mesh(radius=2.0))}, plate) == {"plate/body/F8": 8}
    # With a point on neither, there is nothing to tell them by.
    with pytest.raises(EngineError) as error:
        match({"plate/body/F7": bore(centre=(20.0, 15.0, 2.5))}, plate)
    assert error.value.message == "plate/body/F7 matches 2 surfaces"


def test_a_plane_is_not_found_by_a_point_on_it(plate):
    # The top face's centre is the centre of its area, exact: another point of it is some other face's centre.
    area, centre, _ = surface_geometry(plate.nodes, plate.surfaces[3])
    with pytest.raises(EngineError):
        match({"plate/body/F3": Face("plane", area, (centre[0] + 3, centre[1] + 8, centre[2]), (0.0, 0.0, 1.0))}, plate)


@pytest.mark.gmsh
def test_the_bore_of_a_plate_meshed_at_2_mm(tmp_path, fixtures):
    made = mesh.make_mesh(fixtures / "plate.step", tmp_path, 2.0, 180, tmp_path / "run.log")
    found = match({"plate/body/F7": bore()}, made)["plate/body/F7"]
    assert surface_geometry(made.nodes, made.surfaces[found])[1] == pytest.approx([20, 15, 2.5], abs=0.01)
    assert match({"plate/body/F7": bore(mesh=None)}, made) == {"plate/body/F7": found}


def top(**changes) -> Face:
    told = {"type": "plane", "area": 100.0, "centre": (5.0, 5.0, 10.0), "normal": (0.0, 0.0, 1.0)}
    told.update(changes)
    return Face(**told)


def test_the_geometry_of_a_surface(cube):
    area, centre, normal = surface_geometry(cube.nodes, cube.surfaces[6])
    assert area == pytest.approx(100.0)
    assert centre == pytest.approx([5, 5, 10])
    assert normal == pytest.approx([0, 0, 1])


def test_the_top_face_is_surface_6(cube):
    assert match({"cube/body/F6": top()}, cube) == {"cube/body/F6": 6}


@pytest.mark.parametrize(
    "off",
    [{"centre": (6.0, 5.0, 10.0)}, {"area": 102.0}, {"normal": (0.0, 0.05, 1.0)}, {"normal": (0.0, 0.0, -1.0)}],
)
def test_a_face_that_is_off_matches_none(cube, off):
    with pytest.raises(EngineError) as error:
        match({"bracket/body/F7": top(**off)}, cube)
    assert (error.value.code, error.value.stage) == ("face", "mesh")
    assert error.value.message == "bracket/body/F7 matches no surface of the mesh"


def test_within_the_tolerances(cube):
    near = top(area=100.9, centre=(5.04, 5.0, 10.0), normal=(0.0, 0.03, 1.0))
    assert match({"cube/body/F6": near}, cube) == {"cube/body/F6": 6}


def test_a_face_that_is_no_plane_is_not_held_to_a_normal(cube):
    assert match({"cube/body/F6": top(type="other", normal=None)}, cube) == {"cube/body/F6": 6}


def test_two_equal_surfaces_within_tolerance(cube):
    cube.surfaces[7] = cube.surfaces[6].copy()
    with pytest.raises(EngineError) as error:
        match({"bracket/body/F7": top()}, cube)
    assert error.value.message == "bracket/body/F7 matches 2 surfaces"
