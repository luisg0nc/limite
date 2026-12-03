"""A pressure and the part's own weight: the job, what the deck says of them, and a beam solved under each."""

import numpy as np
import pytest

from conftest import a_job
from limite_kernel import __main__ as engine
from limite_kernel import mesh
from limite_kernel.deck import deck_text, pressure_shares
from limite_kernel.events import EngineError
from limite_kernel.faces import surface_geometry
from limite_kernel.job import Material, read_job
from limite_kernel.mesh import Mesh
from test_cantilever import solve_beam

STEEL = Material(name="steel", e_mpa=210000.0, poisson=0.3, density=7.85e-9, limit_mpa=235.0, limit_is="yield")
AIR = {"name": "air", "pressure_mpa": 1.0, "faces": ["cube/body/F6"]}
WEIGHT = {"name": "own weight", "gravity": True}


def after(text: str, keyword: str) -> list[str]:
    """The lines under a keyword line, up to the next one."""
    lines = text.splitlines()
    start = lines.index(keyword) + 1
    end = next((i for i in range(start, len(lines)) if lines[i].startswith("*")), len(lines))
    return lines[start:end]


def test_a_pressure_reads(write_job):
    job = read_job(write_job(a_job(loads=[AIR])))
    (load,) = job.loads
    assert (load.name, load.pressure_mpa, load.force_n, load.gravity, load.faces) == ("air", 1.0, None, False, ("cube/body/F6",))
    assert job.down_g is None


def test_gravity_reads_with_the_way_down(write_job):
    job = read_job(write_job(a_job(loads=[WEIGHT], down_g=[0, 0.6, -0.8001])))
    (load,) = job.loads
    assert (load.name, load.gravity, load.force_n, load.pressure_mpa, load.faces) == ("own weight", True, None, None, ())
    assert np.linalg.norm(job.down_g) == pytest.approx(1, abs=1e-12)


HOOK = {"name": "hook", "force_n": [0, 0, -1], "faces": ["cube/body/F6"]}


@pytest.mark.parametrize(
    ("changes", "words"),
    [
        ({"loads": [{**AIR, "pressure_mpa": 0}]}, "the load air needs pressure_mpa as a number that is not 0, in MPa"),
        ({"loads": [{**AIR, "pressure_mpa": float("inf")}]}, "the load air needs pressure_mpa"),
        ({"loads": [{**AIR, "pressure_mpa": "1"}]}, "the load air needs pressure_mpa"),
        ({"loads": [{**AIR, "faces": []}]}, "the load air names no face"),
        ({"loads": [{**AIR, "faces": ["cube/body/F9"]}]}, "the load air names cube/body/F9, which faces does not list"),
        ({"loads": [{**AIR, "force_n": [0, 0, 1]}]}, "the load air must have one of force_n, pressure_mpa and gravity"),
        ({"loads": [{"name": "none", "faces": ["cube/body/F6"]}]}, "the load none must have one of force_n, pressure_mpa and gravity"),
        ({"loads": [{**WEIGHT, "force_n": [0, 0, 1]}], "down_g": [0, 0, -1]}, "the load own weight must have one of"),
        ({"loads": [{**WEIGHT, "gravity": False}], "down_g": [0, 0, -1]}, "the load own weight: gravity must be true"),
        ({"loads": [{**WEIGHT, "faces": ["cube/body/F6"]}], "down_g": [0, 0, -1]}, "the load own weight is of gravity, which is on the whole part and names no face"),
        ({"loads": [WEIGHT]}, "down_g must be three finite numbers, a unit vector"),
        ({"loads": [WEIGHT], "down_g": [0, 0, -9810]}, "down_g must be three finite numbers, a unit vector"),
        ({"loads": [HOOK], "down_g": [0, 0, 0]}, "down_g must be three finite numbers, a unit vector"),
        ({"loads": [WEIGHT, {**WEIGHT, "name": "again"}], "down_g": [0, 0, -1]}, "gravity is given twice"),
    ],
)
def test_what_a_load_may_not_say(write_job, changes, words):
    with pytest.raises(EngineError) as error:
        read_job(write_job(a_job(**changes)))
    assert error.value.code == "job"
    assert words in error.value.message


def square() -> tuple[np.ndarray, np.ndarray]:
    """A 10 mm square at z = 0, facing +z, in two 6-node triangles: corners 0 to 3, mid-side nodes 4 to 8."""
    nodes = np.array(
        [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [5, 0, 0], [10, 5, 0], [5, 5, 0], [5, 10, 0], [0, 5, 0]], dtype=float
    )
    return nodes, np.array([[0, 1, 2, 4, 5, 6], [0, 2, 3, 6, 7, 8]])


def test_a_pressure_of_1_mpa_on_100_square_mm_is_100_n_into_the_part():
    nodes, triangles = square()
    shares = pressure_shares(nodes, triangles, 1.0)
    # Spread as a force is: on the mid-side nodes alone, a third of each triangle's to each.
    assert sorted(shares) == [4, 5, 6, 7, 8]
    np.testing.assert_allclose(sum(shares.values()), [0, 0, -100], atol=1e-9)
    np.testing.assert_allclose(shares[6], [0, 0, -100 / 3], atol=1e-9)
    np.testing.assert_allclose(shares[4], [0, 0, -50 / 3], atol=1e-9)


def test_a_pressure_under_0_pulls():
    nodes, triangles = square()
    np.testing.assert_allclose(sum(pressure_shares(nodes, triangles, -0.5).values()), [0, 0, 50], atol=1e-9)


def test_a_pressure_in_a_bore_pushes_away_from_its_axis(fixtures):
    """The plate's 8 mm bore: each node's push is along its own normal, and all round they cancel."""
    made = mesh.read_msh(fixtures / "plate.msh")
    height = np.ptp(made.nodes[:, 2])

    def axis_of(triangles) -> np.ndarray:
        # The centre of a whole bore's area is on its axis.
        return np.array(surface_geometry(made.nodes, triangles)[1][:2])

    def bore(triangles) -> bool:
        return np.allclose(np.linalg.norm(made.nodes[triangles.reshape(-1)][:, :2] - axis_of(triangles), axis=1), 4, atol=1e-2)

    (triangles,) = [one for one in made.surfaces.values() if bore(one)]
    axis = axis_of(triangles)
    shares = pressure_shares(made.nodes, triangles, 2.0)
    for node, force in shares.items():
        away = made.nodes[node][:2] - axis
        assert force[:2] @ away / (np.linalg.norm(force) * np.linalg.norm(away)) > 0.95
    np.testing.assert_allclose(sum(shares.values()), [0, 0, 0], atol=0.05)
    pushed = sum(np.linalg.norm(force) for force in shares.values())
    assert pushed == pytest.approx(2.0 * 2 * np.pi * 4 * height, rel=0.05)


def test_forces_and_pressures_on_one_face_are_added(cube, write_job):
    job = read_job(write_job(a_job(loads=[{"name": "hook", "force_n": [0, 0, -200], "faces": ["cube/body/F6"]}, AIR, WEIGHT], down_g=[0, 0, -1])))
    on = engine._loads(job, cube, {"cube/body/F5": 5, "cube/body/F6": 6})
    np.testing.assert_allclose(sum(on.values()), [0, 0, -300], atol=1e-6)


def one_tet() -> Mesh:
    return Mesh(nodes=np.arange(30, dtype=float).reshape(10, 3), tets=np.arange(10).reshape(1, 10), surfaces={})


def test_gravity_is_a_load_on_every_element():
    text = deck_text(one_tet(), fixed=np.array([0]), loads={}, material=STEEL, gravity=(0.0, 0.6, -0.8))
    assert after(text, "*DLOAD") == ["EALL, GRAV, 9810, 0, 0.6, -0.8"]
    # No force on a node: no card with nothing under it.
    assert "*CLOAD" not in text
    assert text.index("*STATIC") < text.index("*DLOAD") < text.index("*NODE FILE")


def test_no_gravity_no_dload():
    text = deck_text(one_tet(), fixed=np.array([0]), loads={1: np.array([1.0, 0, 0])}, material=STEEL)
    assert "*DLOAD" not in text and "*CLOAD" in text


BEAM_STEEL = {"name": "steel", "kind": "even", "e_mpa": 210000, "poisson": 0.3, "density": 7.85e-9, "limit_mpa": 235, "limit_is": "yield"}


@pytest.mark.gmsh
@pytest.mark.ccx
def test_the_cantilever_under_its_own_weight(tmp_path, write_job):
    out, lines = solve_beam(tmp_path, write_job, material=BEAM_STEEL, loads=[WEIGHT], down_g=[0, 0, -1])
    result = lines[-1]["result"]
    # w, the weight in N a mm: 7.85e-9 t/mm³ x 100 mm² x 9810 mm/s². w L⁴ / (8 E I), with I = 10⁴ / 12.
    w = 7.85e-9 * 100 * 9810
    assert result["deflection"]["max_mm"] == pytest.approx(w * 100**4 / (8 * 210000 * 10**4 / 12), rel=0.10)
    assert result["deflection"]["at"][0] == pytest.approx(100, abs=0.5)
    assert result["faces"] == {"beam/body/F1": {"surface": 1}, "beam/body/F2": {"surface": 2}}


@pytest.mark.gmsh
@pytest.mark.ccx
def test_the_cantilever_with_a_pressure_on_its_end_is_pressed_shorter(tmp_path, write_job):
    out, lines = solve_beam(tmp_path, write_job, material=BEAM_STEEL, loads=[{"name": "end", "pressure_mpa": 10, "faces": ["beam/body/F2"]}])
    # P L / (A E) is p L / E.
    assert lines[-1]["result"]["deflection"]["max_mm"] == pytest.approx(10 * 100 / 210000, rel=0.03)
    rows = np.fromfile(out / "probe.bin", "<f4").reshape(-1, 5)
    assert rows[np.abs(rows[:, 0] - 50) < 2][:, 3] == pytest.approx(10, rel=0.02)


@pytest.mark.gmsh
@pytest.mark.ccx
def test_the_weight_of_a_printed_part_is_that_of_its_skin_and_infill(tmp_path, write_job):
    """A sagging beam with a core of 20 %: lighter by what the infill leaves out, in both of its materials."""
    from test_cantilever import printed_petg

    def solved(name, infill):
        material = {**printed_petg([0, 0, -1]), "print": {"walls_mm": 1.2, "top_bottom_mm": 0.8, "infill": {"percent": infill, "pattern": "gyroid"}}}
        return solve_beam(tmp_path, write_job, material=material, loads=[WEIGHT], down_g=[0, 0, -1], name=name)[1][-1]["result"]

    full, fifth = solved("full", 100), solved("fifth", 20)
    # The core gives less to the stiffness, far from the neutral axis as the skin is, than it takes from the weight.
    assert fifth["deflection"]["max_mm"] < full["deflection"]["max_mm"]
